# basalt-connect — Basalt support for LM Studio

Chat with **[Basalt](https://github.com/jesdga95/basalt)** server models directly from the
**LM Studio** UI. Basalt is a fast OpenAI-compatible local inference server (Blackwell-optimized,
speculative decoding, expert-cache tiering). This plugin registers it as a *generator*: Basalt
models appear in LM Studio's chat model picker under **Your Generators** and stream live from your
Basalt server.

> LM Studio itself is closed-source, so a fork is not possible — an official plugin (generator)
> is the supported way to add an external inference backend. This plugin is that integration.

![basalt-connect in the LM Studio model picker](docs/screenshots/model-picker.png)

![Chatting with Basalt through basalt-connect — the config panel shows the live server status line (context length, slots, vision)](docs/screenshots/chat-generator-panel.png)

## Features

- **Auto-discovery** — on plugin start it reads `GET /v1/models` from the default URL
  (`http://127.0.0.1:8080/v1`) and lists every model with context size and input
  modalities (e.g. `Qwen4-35B-A3B · 256K ctx · text+image`). If you configured a
  different server URL, the discovered list may be empty or stale — `auto` always
  follows the configured server, and `custom` accepts any model id.
- **Server status line** — at plugin start the config panel subtitle shows the live
  server snapshot from Basalt's `/health`, `/slots` and `/status`: model, context
  length, concurrency (`8 slots (2 busy)`, queued requests) and vision state, e.g.
  `Server now: Qwen4-35B-A3B · 256K ctx · 8 slots (0 busy) · vision on`.
  The snapshot refreshes when the plugin (re)loads — toggle the plugin off/on or
  restart LM Studio for an update. Basalt Monitor shows real-time slot usage.
- **`auto` mode** (default) — always talks to whatever model Basalt currently has loaded.
- **`custom` mode** — type any model id the server can load.
- **Reasoning streaming** — Basalt's `reasoning_content` is forwarded into LM Studio's thinking
  block (`fragmentGenerated` with `reasoningType: "reasoning"`), so extended-reasoning models show
  their thoughts collapsed, exactly like local models.
- **Remote servers** — point the plugin at `http://<lan-ip>:8080/v1` or a Tailscale address
  ([Basalt Monitor](https://github.com/TheAlexPG/basalt-monitor) shows ready-to-copy URLs);
  optional bearer API key.
- **Cancellation** — Stop in LM Studio aborts the upstream request.

## Requirements

- LM Studio **0.4.x+** (TypeScript plugin support, Node 22 runner)
- A running Basalt server (default `http://127.0.0.1:8080/v1`)

## Install (development mode)

```powershell
git clone https://github.com/TheAlexPG/basalt-lmstudio-plugin
cd basalt-lmstudio-plugin
npm install
lms dev
```

`lms dev` hot-reloads the plugin; it then appears in LM Studio under **Your Generators**.
Pick a Basalt model in the chat model picker and chat.

To publish to the LM Studio Hub instead: `lms login` then `lms push`.

## Configuration

**Global (plugin settings)**

| Field | Default | Purpose |
|---|---|---|
| Basalt server URL | `http://127.0.0.1:8080/v1` | Any OpenAI-compatible Basalt endpoint (localhost / LAN / Tailscale) |
| API key (optional) | — | Bearer token if your Basalt server requires one |

**Per chat**

| Field | Default | Purpose |
|---|---|---|
| Basalt model | `auto` | Discovered model, `auto`, or `custom…` + id |

## Known limitations (LM Studio side, not this plugin)

- **Text only for now.** LM Studio does not pass image attachments to generator plugins
  ([lmstudio-ai/lmstudio-bug-tracker#1949](https://github.com/lmstudio-ai/lmstudio-bug-tracker/issues/1949)),
  although Basalt itself supports vision (`text+image`).
- **No tool definitions.** Tools from Tools Provider plugins are not forwarded to Basalt;
  tool-calling models answer in plain text.
- **Model discovery uses the default URL.** If Basalt is not running when LM Studio starts,
  the model list is empty — restart the plugin (toggle it off/on) or use `auto`/`custom`.
- **Not exposed via LM Studio's server API / LM Link.** Generator plugins are not listed in
  `:1234/v1/models` and cannot be addressed through the local server
  ([#2009](https://github.com/lmstudio-ai/lmstudio-bug-tracker/issues/2009)). For programmatic
  access from other devices, point OpenAI-compatible clients straight at Basalt
  (`http://<ip>:8080/v1`) — no plugin needed.
- **Concurrency** is controlled by Basalt (`max-running` in `basalt_config.json`), not by LM
  Studio; Basalt Monitor shows `SLOT n/total` and parallel-request badges.

## Testing

A headless test runs the compiled generator against a live Basalt server with a mock controller —
no LM Studio required:

```powershell
npx tsc
node test/headless-test.cjs   # expects Basalt on http://127.0.0.1:8080
```

Expected output: reasoning fragment(s) + the model's answer text.

## Related

- [Basalt](https://github.com/jesdga95/basalt) — the inference server
- [Basalt Monitor](https://github.com/TheAlexPG/basalt-monitor) — tray monitor + launcher + LAN/Tailscale URLs for this server

## License

MIT
