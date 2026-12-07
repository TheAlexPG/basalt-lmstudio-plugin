import { type Chat, type GeneratorController } from "@lmstudio/sdk";
import {
  DEFAULT_BASE_URL,
  globalConfigSchematics,
  lenientModelSchematics,
  makeConfigSchematics,
} from "./config";

type ConfigSchematics = ReturnType<typeof makeConfigSchematics>;

type BasaltDelta = {
  content?: string | null;
  reasoning_content?: string | null;
  reasoning?: string | null;
};

type BasaltMessage = { role: "system" | "user" | "assistant"; content: string };

/** Flatten the LM Studio chat history to plain OpenAI-style messages. */
function toMessages(history: Chat): BasaltMessage[] {
  const messages: BasaltMessage[] = [];
  for (const message of history) {
    const role = message.getRole();
    if (role === "system" || role === "user" || role === "assistant") {
      const text = message.getText();
      if (text) messages.push({ role, content: text });
    }
    // tool / tool-result messages are not forwarded: v1 sends no tool
    // definitions to Basalt, so they should not appear here.
  }
  return messages;
}

/**
 * Stream one chat completion from Basalt's OpenAI-compatible endpoint
 * into LM Studio as generated fragments (text + reasoning).
 * `cfgSchematics` must be the very object registered via withConfigSchematics.
 */
export async function generate(
  ctl: GeneratorController,
  history: Chat,
  cfgSchematics: ConfigSchematics,
) {
  const gcfg = ctl.getGlobalPluginConfig(globalConfigSchematics);

  let cfg: { get(key: "model" | "customModel"): string };
  try {
    cfg = ctl.getPluginConfig(cfgSchematics);
  } catch {
    // The saved model id is no longer in the discovered options list
    // (e.g. Basalt was unreachable when the plugin started, or its model
    // list changed). Re-parse leniently: the stale id is sent as-is and
    // Basalt decides (unknown ids fall back to its loaded model).
    cfg = ctl.getPluginConfig(lenientModelSchematics);
  }

  const rawUrl = (gcfg.get("baseUrl") || "").trim() || DEFAULT_BASE_URL;
  let baseUrl = rawUrl.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(baseUrl)) baseUrl = "http://" + baseUrl;
  const apiKey = (gcfg.get("apiKey") || "").trim();

  let model: string | undefined = cfg.get("model");
  if (model === "custom") model = (cfg.get("customModel") || "").trim() || undefined;
  if (model === "auto") model = undefined;

  const messages = toMessages(history);
  if (messages.length === 0) {
    throw new Error(
      "Nothing to send to Basalt: the chat contains no text. basalt-connect v1 " +
        "is text-only — LM Studio does not pass image attachments to generator " +
        "plugins (lmstudio-ai/lmstudio-bug-tracker#1949).",
    );
  }

  const abort = new AbortController();
  ctl.onAborted(() => abort.abort());

  const body = JSON.stringify({
    ...(model ? { model } : {}),
    messages,
    stream: true,
  });

  let resp: Response;
  try {
    resp = await fetch(baseUrl + "/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}),
      },
      body,
      signal: abort.signal,
    });
  } catch (e: any) {
    if (abort.signal.aborted) return; // user cancelled — not an error
    throw new Error(
      `Cannot reach the Basalt server at ${baseUrl} (${e?.cause?.code ?? e?.message}). ` +
        `Is Basalt running? ` +
        `(Start it with Basalt Monitor or start_basalt.bat; check server.host/server.port in basalt_config.json.)`,
    );
  }

  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    if (abort.signal.aborted) return; // cancelled while reading the error body
    const hint = resp.status === 404 ? " — does the server URL include the /v1 suffix?" : "";
    throw new Error(
      `Basalt returned HTTP ${resp.status}${hint}: ${text.slice(0, 300) || "(empty body)"}`,
    );
  }
  if (!resp.body) throw new Error("Basalt returned an empty response body");

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let sawDone = false;
  let sawFinish = false;

  const handleLine = (line: string) => {
    // SSE comments (": keep-alive") and other non-data lines
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") {
      sawDone = true;
      return;
    }

    let chunk: any;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return; // partial/garbage line — skip
    }
    if (!chunk || typeof chunk !== "object") return;

    // Mid-stream errors in the OpenAI-compatible reporting style.
    if (chunk.error) {
      throw new Error("Basalt error: " + (chunk.error?.message ?? JSON.stringify(chunk.error)));
    }

    const choice = chunk.choices?.[0];
    if (!choice) return; // e.g. trailing usage-only chunk with empty choices
    if (choice.finish_reason) sawFinish = true;

    const delta: BasaltDelta | undefined = choice.delta;
    if (!delta) return;

    const reasoning = delta.reasoning_content || delta.reasoning;
    if (reasoning) {
      ctl.fragmentGenerated(reasoning, { reasoningType: "reasoning" });
    }
    if (delta.content) {
      ctl.fragmentGenerated(delta.content);
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        handleLine(line);
        if (sawDone) break;
      }
      if (sawDone) break;
    }

    // Flush the decoder and process a final line without a trailing newline.
    buf += decoder.decode();
    if (buf.trim() && !sawDone) handleLine(buf.trim());

    // A well-formed OpenAI-compatible stream ends with [DONE] or a
    // finish_reason. Neither means the server died mid-stream — surface it
    // instead of silently reporting a truncated response as successful.
    if (!sawDone && !sawFinish) {
      throw new Error(
        "Basalt closed the stream unexpectedly — the response may be truncated.",
      );
    }
  } catch (e: any) {
    if (abort.signal.aborted) return; // user cancelled — not an error
    if (e?.message === "terminated") {
      throw new Error("Connection to Basalt lost mid-stream.");
    }
    throw e;
  } finally {
    // Cancel the upstream request no matter how we exit (normal [DONE],
    // early error, fragmentGenerated throw): otherwise Basalt keeps
    // generating and holds a max-running slot. Harmless after completion.
    abort.abort();
  }
}
