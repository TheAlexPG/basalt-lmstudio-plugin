/* Headless test: runs the COMPILED generator (dist/generator.js) against the
 * live Basalt server with a mock GeneratorController/Chat — no LM Studio needed.
 * Usage: node test/headless-test.cjs   (Basalt must be running on :8080)
 */
const path = require("path");
const { generate } = require(path.join(__dirname, "..", "dist", "generator.js"));
const { makeConfigSchematics } = require(path.join(__dirname, "..", "dist", "config.js"));

const cfg = makeConfigSchematics([]);

const collected = { text: "", reasoning: "", fragments: 0 };
const mockCtl = {
  fragmentGenerated(content, opts) {
    collected.fragments++;
    if (opts && opts.reasoningType === "reasoning") collected.reasoning += content;
    else collected.text += content;
  },
  onAborted() {},
  abortSignal: new AbortController().signal,
  getPluginConfig() {
    return { get: (k) => (k === "model" ? "auto" : "") };
  },
  getGlobalPluginConfig() {
    return { get: (k) => (k === "baseUrl" ? "http://127.0.0.1:8080/v1" : "") };
  },
  getToolDefinitions() { return []; },
};

const mockChat = [
  { getRole: () => "user", getText: () => "Reply with exactly one word: PONG" },
];

(async () => {
  const t0 = Date.now();
  try {
    await generate(mockCtl, mockChat, cfg);
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`OK in ${dt}s — fragments: ${collected.fragments}`);
    console.log(`REASONING (${collected.reasoning.length} chars): ${collected.reasoning.slice(0, 160).replace(/\n/g, " ")}`);
    console.log(`TEXT: ${JSON.stringify(collected.text)}`);
    if (!collected.text.trim()) {
      console.error("FAIL: no text generated");
      process.exit(1);
    }
  } catch (e) {
    console.error("FAIL:", (e && e.message) || e);
    process.exit(1);
  }
})();
