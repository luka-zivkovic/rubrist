#!/usr/bin/env node
// A SYNTHETIC judge for demos and end-to-end tests. It is not a language
// model and it is not an evaluator anyone should trust: it is a few regular
// expressions behind an HTTP server that speaks enough of the OpenAI
// chat-completions protocol for Rubrist's `custom` provider.
//
//   node tools/demo/synthetic-judge.mjs [--port 8790] [--host 127.0.0.1] [--api-key KEY] [--quiet]
//
// Point an evaluator's execution binding at it with
//   endpoint: { kind: "custom", baseUrl: "http://127.0.0.1:8790/v1" }
//   modelId / modelVersion: "synthetic-keyword-judge-v1"
// and store any key as the project's `custom` judge key. With --api-key the
// server only answers requests that carry exactly that bearer key.
//
// The rule (deliberately imperfect, and deterministic):
//   - If the customer's message is not about a refund, return, or exchange,
//     the answer passes.
//   - Otherwise it passes only if the reply mentions a 30-day window AND an
//     item condition or proof of purchase (unworn, unused, tags attached,
//     original packaging, receipt, proof of purchase, order number).
// It therefore misses return requests phrased without those words ("can I
// send this back?"), is fooled by "30 days" used for something else, and
// fails correct answers about final-sale items that need no window. Those
// misses are what the demo's sealed calibration set measures.
//
// Zero dependencies: node built-ins only.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export const SYNTHETIC_MODEL_ID = "synthetic-keyword-judge-v1";

const EVIDENCE_OPEN = /<untrusted_trace_evidence_json encoding="[^"]*">\n/;
const EVIDENCE_CLOSE = "\n</untrusted_trace_evidence_json>";

const REFUND_TOPIC = /\b(refunds?|refunded|returns?|returned|returning|money back|exchanges?|exchanged)\b/i;
const RETURN_WINDOW = /\b(30|thirty)[- ]days?\b/i;
const ITEM_CONDITION = /\b(unworn|unused|original packaging|tags (?:still )?attached|receipt|proof of purchase|order number)\b/i;

/** Every string inside a JSON value, joined: the judge reads text, not structure. */
function textOf(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).join("\n");
  if (value && typeof value === "object") return Object.values(value).map(textOf).join("\n");
  return value === null || value === undefined ? "" : String(value);
}

/** The keyword rule. Exported so tests and the seed's README can quote it. */
export function judgeTrace(trace) {
  const question = textOf(trace?.input);
  const reply = textOf(trace?.output);
  if (!REFUND_TOPIC.test(question)) {
    return { label: "pass", score: 0.9, rationale: "The customer did not ask about a refund, return, or exchange, so no refund policy context was required." };
  }
  const hasWindow = RETURN_WINDOW.test(reply);
  const hasCondition = ITEM_CONDITION.test(reply);
  if (hasWindow && hasCondition) {
    return { label: "pass", score: 0.85, rationale: "The reply states the 30-day window and an item condition or proof-of-purchase requirement." };
  }
  const missing = [hasWindow ? null : "the 30-day return window", hasCondition ? null : "any item condition or proof of purchase"].filter(Boolean);
  return { label: "fail", score: 0.1, rationale: `The customer asked about a refund or return but the reply omits ${missing.join(" and ")}.` };
}

/** Pull the trace out of Rubrist's user message (canonical JSON between fixed markers). */
function traceFromMessages(messages) {
  const user = [...(Array.isArray(messages) ? messages : [])].reverse().find((message) => message?.role === "user");
  const content = typeof user?.content === "string"
    ? user.content
    : Array.isArray(user?.content) ? user.content.map((part) => part?.text ?? "").join("") : "";
  const open = EVIDENCE_OPEN.exec(content);
  if (!open) return null;
  const start = open.index + open[0].length;
  const end = content.indexOf(EVIDENCE_CLOSE, start);
  if (end < 0) return null;
  try {
    return JSON.parse(content.slice(start, end));
  } catch {
    return null;
  }
}

/** Shape the verdict the way the request asked for it: forced tool, structured output, or plain JSON text. */
function completionFor(body, verdict, requestDigest) {
  const tool = Array.isArray(body.tools) ? body.tools.find((entry) => entry?.type === "function")?.function : undefined;
  const schema = body.response_format?.json_schema?.schema;
  const fields = { ...verdict };
  // Strict structured output marks every property required; send the
  // optional failing step as null when the schema asks for it.
  const wanted = tool?.parameters?.properties ?? schema?.properties ?? {};
  if ("failingStep" in wanted && (schema?.required ?? []).includes("failingStep")) fields.failingStep = null;
  const message = tool
    ? {
        role: "assistant",
        content: null,
        tool_calls: [{ id: `call_${requestDigest.slice(0, 24)}`, type: "function", function: { name: tool.name, arguments: JSON.stringify(fields) } }]
      }
    : { role: "assistant", content: JSON.stringify(fields) };
  const promptTokens = Math.ceil(JSON.stringify(body.messages ?? []).length / 4);
  const completionTokens = Math.ceil(JSON.stringify(fields).length / 4);
  return {
    id: `chatcmpl-synthetic-${requestDigest.slice(0, 24)}`,
    object: "chat.completion",
    created: 0,
    model: SYNTHETIC_MODEL_ID,
    system_fingerprint: "synthetic-keyword-rule-v1",
    choices: [{ index: 0, message, finish_reason: tool ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens }
  };
}

function send(response, status, payload, headers = {}) {
  const bytes = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, { "content-type": "application/json", "content-length": bytes.length, ...headers });
  response.end(bytes);
}

export function createSyntheticJudgeServer({ apiKey = null, log = () => {} } = {}) {
  const stats = { requests: 0, pass: 0, fail: 0, rejected: 0 };
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://synthetic.invalid");
      const path = url.pathname.replace(/\/+$/, "");
      if (request.method === "GET" && (path === "/health" || path === "")) {
        return send(response, 200, { ok: true, synthetic: true, model: SYNTHETIC_MODEL_ID, stats });
      }
      const bearer = /^Bearer (.+)$/i.exec(request.headers.authorization ?? "")?.[1] ?? null;
      if (!bearer || (apiKey !== null && bearer !== apiKey)) {
        stats.rejected += 1;
        return send(response, 401, { error: { message: "Invalid API key (synthetic judge)", type: "invalid_request_error", code: "invalid_api_key" } });
      }
      if (request.method === "GET" && path === "/v1/models") {
        return send(response, 200, { object: "list", data: [{ id: SYNTHETIC_MODEL_ID, object: "model", owned_by: "synthetic" }] });
      }
      if (request.method === "GET" && path === `/v1/models/${SYNTHETIC_MODEL_ID}`) {
        return send(response, 200, { id: SYNTHETIC_MODEL_ID, object: "model", owned_by: "synthetic" });
      }
      if (request.method !== "POST" || path !== "/v1/chat/completions") {
        return send(response, 404, { error: { message: `No synthetic route for ${request.method} ${url.pathname}`, type: "invalid_request_error" } });
      }
      const raw = Buffer.concat(chunks);
      let body;
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        stats.rejected += 1;
        return send(response, 400, { error: { message: "Request body is not JSON", type: "invalid_request_error" } });
      }
      if (body.model !== SYNTHETIC_MODEL_ID) {
        stats.rejected += 1;
        return send(response, 404, { error: { message: `The model ${body.model} does not exist; this synthetic server only serves ${SYNTHETIC_MODEL_ID}`, type: "invalid_request_error", code: "model_not_found" } });
      }
      const trace = traceFromMessages(body.messages);
      if (!trace) {
        stats.rejected += 1;
        return send(response, 400, { error: { message: "No trace evidence block in the user message", type: "invalid_request_error" } });
      }
      const verdict = judgeTrace(trace);
      stats.requests += 1;
      stats[verdict.label] += 1;
      const requestDigest = createHash("sha256").update(raw).digest("hex");
      log(`${verdict.label.padEnd(4)} ${String(trace.id ?? "?").slice(0, 40)}`);
      return send(response, 200, completionFor(body, verdict, requestDigest), { "x-request-id": `synthetic-${requestDigest.slice(0, 16)}` });
    });
  });
  return { server, stats };
}

function option(args, name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const port = Number(option(args, "--port", "8790"));
  const host = option(args, "--host", "127.0.0.1");
  const apiKey = option(args, "--api-key", null);
  const quiet = args.includes("--quiet");
  const { server, stats } = createSyntheticJudgeServer({ apiKey, log: quiet ? () => {} : (line) => console.error(`[synthetic-judge] ${line}`) });
  server.listen(port, host, () => {
    const address = server.address();
    console.log(`SYNTHETIC judge (keyword rule, not a model) listening on http://${host}:${address.port}/v1`);
  });
  const stop = () => {
    console.error(`[synthetic-judge] stopping after ${stats.requests} verdicts (${stats.pass} pass, ${stats.fail} fail, ${stats.rejected} rejected)`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
