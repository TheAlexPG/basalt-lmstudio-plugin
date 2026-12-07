import { createConfigSchematics } from "@lmstudio/sdk";

export const DEFAULT_BASE_URL = "http://127.0.0.1:8080/v1";

export type ModelOption = { value: string; displayName: string };

/** Reserved <select> values — a model id equal to these would collide. */
const RESERVED_IDS = ["auto", "custom"];

/**
 * Build the model <select> options from Basalt's GET /v1/models.
 * Returns [] on any failure or timeout (2.5 s).
 */
export async function fetchModelOptions(baseUrl: string): Promise<ModelOption[]> {
  try {
    const url = baseUrl.replace(/\/+$/, "") + "/models";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    let json: any;
    try {
      const resp = await fetch(url, { signal: ctrl.signal });
      if (!resp.ok) return [];
      json = await resp.json();
    } finally {
      clearTimeout(timer);
    }
    const list: any[] = Array.isArray(json?.data) ? json.data : [];
    const seen = new Set(RESERVED_IDS);
    const options: ModelOption[] = [];
    for (const m of list) {
      const id = m?.id;
      // Skip entries that would break <select> schema validation:
      // empty or duplicate ids, or ids colliding with reserved values.
      if (typeof id !== "string" || id.trim() === "" || seen.has(id)) continue;
      seen.add(id);
      const parts: string[] = [id];
      const ctx = m?.meta?.n_ctx;
      if (typeof ctx === "number" && ctx > 0) {
        parts.push(ctx >= 1048576 ? Math.round(ctx / 1048576) + "M ctx" : Math.round(ctx / 1024) + "K ctx");
      }
      const mods: string[] = Array.isArray(m?.architecture?.input_modalities) ? m.architecture.input_modalities : [];
      if (mods.length) parts.push(mods.join("+"));
      if (m?.status?.value && m.status.value !== "loaded") parts.push("(" + m.status.value + ")");
      options.push({ value: id, displayName: parts.join(" · ") });
    }
    return options;
  } catch {
    return [];
  }
}

/**
 * Per-chat configuration: which Basalt model to talk to.
 * Options are built dynamically in main() from GET /v1/models.
 */
export function makeConfigSchematics(modelOptions: ModelOption[]) {
  const options: ModelOption[] = [
    { value: "auto", displayName: "auto (whatever Basalt has loaded)" },
    ...modelOptions,
    { value: "custom", displayName: "custom… (type the model id below)" },
  ];
  return createConfigSchematics()
    .field(
      "model",
      "select",
      {
        displayName: "Basalt model",
        subtitle: "Models are discovered from the Basalt server (GET /v1/models) at plugin start.",
        options,
      },
      "auto",
    )
    .field(
      "customModel",
      "string",
      {
        displayName: "Custom model id",
        subtitle: "Only used when 'custom' is selected above.",
        placeholder: "e.g. Qwen3.6-35B-A3B",
      },
      "",
    )
    .build();
}

/**
 * Lenient re-parse fallback for per-chat config.
 * A `select` field rejects stored values that are no longer in its options
 * list (e.g. the model vanished from /v1/models between sessions). Parsing
 * is done by key, so a second schematics accepting any string can re-read
 * the same stored config; the stale id is then sent to Basalt as-is.
 */
export const lenientModelSchematics = createConfigSchematics()
  .field("model", "string", { displayName: "Basalt model" }, "auto")
  .field("customModel", "string", { displayName: "Custom model id" }, "")
  .build();

/** Global configuration: where the Basalt server lives. */
export const globalConfigSchematics = createConfigSchematics()
  .field(
    "baseUrl",
    "string",
    {
      displayName: "Basalt server URL",
      subtitle:
        "OpenAI-compatible endpoint of your Basalt server. Basalt Monitor shows ready URLs (LAN / Tailscale chips in the footer).",
      placeholder: "http://127.0.0.1:8080/v1",
    },
    DEFAULT_BASE_URL,
  )
  .field(
    "apiKey",
    "string",
    {
      displayName: "API key (optional)",
      subtitle: "Only needed if your Basalt server was configured with an api_key.",
      isProtected: true,
      placeholder: "leave empty for a local server",
    },
    "",
  )
  .build();
