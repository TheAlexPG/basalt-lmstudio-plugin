/* Negative/edge tests for the review fixes (M1-M4, m3) — runs the COMPILED
 * generator against a local mock HTTP server. No LM Studio, no real Basalt.
 * Usage: node test/negative-test.cjs
 */
const http = require("http");
const path = require("path");
const { generate } = require(path.join(__dirname, "..", "dist", "generator.js"));
const { makeConfigSchematics, lenientModelSchematics, fetchModelOptions } = require(path.join(__dirname, "..", "dist", "config.js"));

let lastReqBody = null;
const server = http.createServer((req, res) => {
  if (req.url === "/v1/models") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      data: [
        { id: "", meta: {} },                 // empty id -> skip
        { id: "dup", meta: {} },              // duplicate -> second skipped
        { id: "dup", meta: {} },
        { id: "auto", meta: {} },             // reserved collision -> skip
        { id: "good-model", meta: { n_ctx: 262144 }, architecture: { input_modalities: ["text", "image"] }, status: { value: "loaded" } },
      ],
    }));
    return;
  }
  if (req.url === "/v1/chat/completions") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try { lastReqBody = JSON.parse(body); } catch { lastReqBody = null; }
    });
    const mode = req.headers["x-test-mode"];
    res.setHeader("Content-Type", "text/event-stream");
    if (mode === "error-chunk") {
      res.write('data: {"error":{"message":"CUDA OOM"}}\n\n');
      res.end();
    } else if (mode === "truncated") {
      res.write('data: {"choices":[{"delta":{"content":"hel"}}]}\n\n');
      res.write(": keep-alive\n\n");
      setTimeout(() => res.destroy(), 100); // no [DONE], no finish_reason, socket cut
    } else if (mode === "slow") {
      let i = 0;
      const t = setInterval(() => {
        res.write(`data: {"choices":[{"delta":{"content":"tick${i} "}}]}\n\n`);
        if (++i > 200) { clearInterval(t); res.write("data: [DONE]\n\n"); res.end(); }
      }, 30);
      res.on("close", () => clearInterval(t));
    } else {
      // normal: last line WITHOUT trailing newline (decoder flush path)
      res.write('data: {"choices":[{"delta":{"reasoning_content":"think "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"world"},"finish_reason":"stop"}]}\n\n');
      res.write("data: [DONE]");
      res.end();
    }
    return;
  }
  res.statusCode = 404;
  res.end("not found");
});

function makeCtl(baseUrl, opts = {}) {
  const collected = { text: "", reasoning: "" };
  const ac = new AbortController();
  const strict = opts.strictSchematics;
  return {
    collected, ac,
    fragmentGenerated(content, o) {
      if (o && o.reasoningType === "reasoning") collected.reasoning += content;
      else collected.text += content;
    },
    onAborted(cb) { ac.signal.addEventListener("abort", cb, { once: true }); },
    abortSignal: ac.signal,
    getPluginConfig(s) {
      if (strict && s === strict) throw new Error("Field with key model does not satisfy the schema");
      return { get: (k) => (k === "model" ? opts.model ?? "auto" : "") };
    },
    getGlobalPluginConfig() { return { get: (k) => (k === "baseUrl" ? baseUrl : "") }; },
    getToolDefinitions() { return []; },
  };
}

const chat = [{ getRole: () => "user", getText: () => "hi" }];
let failures = 0;
function check(name, cond, extra = "") {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name} ${extra}`); }
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/v1`;

  // M2: bad /v1/models data is filtered, not fatal (first "dup" kept, second skipped)
  const opts = await fetchModelOptions(base);
  check("M2 discovery filters empty/reserved ids, dedups", opts.length === 2 && opts[0].value === "dup" && opts[1].value === "good-model", JSON.stringify(opts));

  // happy path incl. final line without trailing newline
  let ctl = makeCtl(base);
  await generate(ctl, chat, makeConfigSchematics([]));
  await new Promise((r) => setTimeout(r, 50)); // let server finish parsing the request body
  check("normal stream: text+reasoning", ctl.collected.text === "world" && ctl.collected.reasoning === "think ", JSON.stringify(ctl.collected));
  check("model omitted for auto", lastReqBody && lastReqBody.model === undefined);

  // m3: 404 hint about /v1
  ctl = makeCtl(base.replace(/\/v1$/, "")); // no /v1 suffix
  let err = "";
  try { await generate(ctl, chat, makeConfigSchematics([])); } catch (e) { err = e.message; }
  check("m3 404 hint mentions /v1", /\/v1 suffix/.test(err), err);

  // M4 raw: error chunk + truncated stream
  const raw = async (mode) => {
    const c = makeCtl(base);
    // monkeypatch fetch to add header
    const origFetch = global.fetch;
    global.fetch = (url, init) => origFetch(url, { ...init, headers: { ...init.headers, "x-test-mode": mode } });
    try { await generate(c, chat, makeConfigSchematics([])); return null; }
    catch (e) { return e.message; }
    finally { global.fetch = origFetch; }
  };
  err = await raw("error-chunk");
  check("M4 error chunk surfaces", /Basalt error: CUDA OOM/.test(err || ""), err || "(no error)");
  err = await raw("truncated");
  check("M4 truncated stream surfaces", /truncated|lost mid-stream|Basalt error/.test(err || ""), err || "(no error)");

  // abort mid-stream -> silent return (slow mode via fetch monkeypatch)
  const origFetch = global.fetch;
  global.fetch = (url, init) => origFetch(url, { ...init, headers: { ...init.headers, "x-test-mode": "slow" } });
  ctl = makeCtl(base);
  const p2 = generate(ctl, chat, makeConfigSchematics([]));
  await new Promise((r) => setTimeout(r, 150));
  ctl.ac.abort();
  let threw = null;
  try { await p2; } catch (e) { threw = e.message; }
  global.fetch = origFetch;
  check("abort mid-stream is silent", threw === null && ctl.collected.text.length > 0, `threw=${threw} text=${JSON.stringify(ctl.collected.text)}`);

  // M1: strict schematics throw -> lenient fallback used, stale id sent as-is
  const strict = makeConfigSchematics([]);
  ctl = makeCtl(base, { strictSchematics: strict, model: "ghost-model-9000" });
  await generate(ctl, chat, strict);
  await new Promise((r) => setTimeout(r, 50));
  check("M1 lenient fallback sends stale id", lastReqBody && lastReqBody.model === "ghost-model-9000", JSON.stringify(lastReqBody));

  server.close();
  console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
})();
