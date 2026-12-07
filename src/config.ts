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

// ---------------------------------------------------------------------------
// Server status: context length + concurrency (slots), for the config UI.
// Basalt exposes these at the server ROOT (not under /v1):
//   GET /health -> { model, max_context, images, loaded, ... }
//   GET /slots  -> [ { id, n_ctx, is_processing, state, ctx_used, ... } ]
//   GET /status -> { busy, queued, phase, ... }
// ---------------------------------------------------------------------------

export type BasaltStatus = {
  model?: string;
  maxContext?: number;
  loaded?: boolean;
  images?: boolean;
  totalSlots?: number;
  busySlots?: number;
  queued?: number;
};

function fmtCtx(n: number): string {
  return n >= 1048576 ? Math.round(n / 1048576) + "M" : Math.round(n / 1024) + "K";
}

/** Fetch health/slots/status from the Basalt server. Never throws; null on failure. */
export async function fetchServerStatus(baseUrl: string): Promise<BasaltStatus | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2500);
  try {
    // Basalt's status endpoints live at the server root, not under /v1.
    const root = baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
    const getJson = async (path: string): Promise<any> => {
      try {
        const r = await fetch(root + path, { signal: ctrl.signal });
        return r.ok ? await r.json() : null;
      } catch {
        return null;
      }
    };
    const [health, slots, status] = await Promise.all([
      getJson("/health"),
      getJson("/slots"),
      getJson("/status"),
    ]);
    if (!health && !slots && !status) return null;
    const st: BasaltStatus = {};
    if (health && typeof health === "object") {
      if (typeof health.model === "string" && health.model) st.model = health.model;
      if (typeof health.max_context === "number" && health.max_context > 0) st.maxContext = health.max_context;
      if (typeof health.loaded === "boolean") st.loaded = health.loaded;
      if (typeof health.images === "boolean") st.images = health.images;
    }
    if (Array.isArray(slots)) {
      st.totalSlots = slots.length;
      st.busySlots = slots.filter(
        (s: any) => s && (s.is_processing === true || (typeof s.state === "string" && s.state !== "idle")),
      ).length;
    }
    if (status && typeof status === "object" && typeof status.queued === "number") st.queued = status.queued;
    return st;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One-line human summary, e.g. "Qwen4-35B-A3B · 256K ctx · 8 slots (0 busy) · vision on". */
export function formatServerStatus(st: BasaltStatus | null): string {
  if (!st) return "";
  const parts: string[] = [];
  if (st.model) parts.push(st.model);
  if (typeof st.maxContext === "number") parts.push(fmtCtx(st.maxContext) + " ctx");
  if (typeof st.totalSlots === "number") {
    parts.push(`${st.totalSlots} slots` + (typeof st.busySlots === "number" ? ` (${st.busySlots} busy)` : ""));
    if (typeof st.queued === "number" && st.queued > 0) parts.push(`${st.queued} queued`);
  }
  if (st.loaded === false) parts.push("model NOT loaded");
  if (st.images) parts.push("vision on");
  return parts.join(" · ");
}

/**
 * Per-chat configuration: which Basalt model to talk to.
 * Options are built dynamically in main() from GET /v1/models.
 * `serverStatus` (optional) is a formatted one-line server status shown in the subtitle.
 */
export function makeConfigSchematics(modelOptions: ModelOption[], serverStatus?: string) {
  const options: ModelOption[] = [
    { value: "auto", displayName: "auto (whatever Basalt has loaded)" },
    ...modelOptions,
    { value: "custom", displayName: "custom… (type the model id below)" },
  ];
  const statusLine = serverStatus ? `Server now: ${serverStatus} (at plugin start).\n` : "";
  return createConfigSchematics()
    .field(
      "model",
      "select",
      {
        displayName: "Basalt model",
        subtitle:
          statusLine +
          "Models are discovered from the Basalt server (GET /v1/models) at plugin start.",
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
