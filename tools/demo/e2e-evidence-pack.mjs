#!/usr/bin/env node
// End-to-end proof that the governed loop produces an evidence pack an
// outsider can verify, starting from nothing:
//
//   node tools/demo/e2e-evidence-pack.mjs [--keep]
//
// 1. Start the SYNTHETIC judge (tools/demo/synthetic-judge.mjs: a keyword
//    rule, not a model) on a free port.
// 2. Start the built API (apps/api/dist) in SQLite mode on a free port, with
//    an empty data directory and freshly generated secrets.
// 3. Run tools/demo/seed-governed-workflow.mjs against it.
// 4. Run tools/evidence-pack/verify.mjs on the downloaded pack: must pass.
// 5. Change one digit inside a copy of the pack's embedded calibration
//    artifact and run the verifier again: must fail.
// 6. Copy the verified pack to out/demo/evidence-pack.json.
//
// Exits 0 only if every step holds. Child processes are stopped on every
// exit path. --keep leaves the temporary data directory (and its API log) in
// place for inspection. Needs `pnpm build` (or at least
// `pnpm --filter "@rubrist/api..." --sort build`) first; no Docker, no
// Postgres, no provider keys.
//
// Zero dependencies: node built-ins only.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const API_ENTRY = join(ROOT, "apps", "api", "dist", "src", "index.js");
const JUDGE = join(ROOT, "tools", "demo", "synthetic-judge.mjs");
const SEED = join(ROOT, "tools", "demo", "seed-governed-workflow.mjs");
const VERIFIER = join(ROOT, "tools", "evidence-pack", "verify.mjs");
const FINAL_PACK = join(ROOT, "out", "demo", "evidence-pack.json");
const KEEP = process.argv.includes("--keep");

const children = new Set();
let stopping = false; // set once finish() starts, so child exits stop counting as failures
const timings = [];
const started = Date.now();
let workDir = null;

process.on("SIGINT", () => finish(130, "interrupted"));
process.on("SIGTERM", () => finish(143, "terminated"));
process.on("uncaughtException", (error) => finish(1, error.stack ?? String(error)));
process.on("unhandledRejection", (error) => finish(1, error?.stack ?? String(error)));

if (!existsSync(API_ENTRY)) await finish(1, `${API_ENTRY} is missing; build the API first: pnpm --filter "@rubrist/api..." --sort build`);

workDir = mkdtempSync(join(tmpdir(), "rubrist-demo-"));
const packPath = join(workDir, "evidence-pack.json");
const tamperedPath = join(workDir, "evidence-pack.tampered.json");
console.log(`work directory ${workDir}`);

// 1. Synthetic judge.
const judgePort = await freePort();
const judgeKey = `synthetic-${randomBytes(12).toString("hex")}`;
await timed("start synthetic judge", async () => {
  launch("judge", [JUDGE, "--port", String(judgePort), "--api-key", judgeKey, "--quiet"], { log: join(workDir, "judge.log") });
  await waitFor(`http://127.0.0.1:${judgePort}/health`, 10_000);
});

// 2. API on an empty SQLite file, with an environment that carries no
// provider keys or database settings from this shell.
const apiPort = await freePort();
const apiUrl = `http://127.0.0.1:${apiPort}`;
const dataDir = join(workDir, "data");
mkdirSync(dataDir);
await timed("start API (SQLite, empty data dir)", async () => {
  launch("api", [API_ENTRY], {
    log: join(workDir, "api.log"),
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? workDir,
      TMPDIR: tmpdir(),
      PORT: String(apiPort),
      RUBRIST_STORAGE: "sqlite",
      RUBRIST_SQLITE_PATH: join(dataDir, "rubrist.sqlite"),
      BETTER_AUTH_SECRET: randomBytes(48).toString("base64url"),
      BETTER_AUTH_URL: apiUrl,
      TRUSTED_ORIGINS: apiUrl
    }
  });
  await waitFor(`${apiUrl}/ready`, 60_000);
});

// 3. Seed the governed loop through the public API.
await timed("seed governed workflow", async () => {
  const code = await run("seed", [SEED, "--base-url", apiUrl, "--judge-url", `http://127.0.0.1:${judgePort}/v1`,
    "--judge-key", judgeKey, "--out", packPath, "--print-routes"]);
  if (code !== 0) throw new Error(`seed exited ${code}`);
});

// 4. The untouched pack must verify.
await timed("verify pack", async () => {
  const { code, stdout } = await capture([VERIFIER, packPath]);
  console.log(indent(stdout));
  if (code !== 0 || !stdout.includes("VERIFIED: every check passed.")) throw new Error(`verifier rejected the genuine pack (exit ${code})`);
});

// 5. One changed digit in the embedded calibration bytes must be caught.
await timed("tamper check", async () => {
  const description = tamper(packPath, tamperedPath);
  console.log(`  tampered copy: ${description}`);
  const { code, stdout } = await capture([VERIFIER, tamperedPath]);
  const failed = stdout.split("\n").filter((line) => /FAIL|NOT VERIFIED/.test(line));
  console.log(indent(failed.join("\n") || stdout));
  if (code === 0) throw new Error("verifier accepted a tampered pack");
  console.log(`  verifier exited ${code} on the tampered copy, as it must`);
});

mkdirSync(dirname(FINAL_PACK), { recursive: true });
copyFileSync(packPath, FINAL_PACK);
console.log(`\nverified pack copied to ${FINAL_PACK}`);
await finish(0);

// ---------------------------------------------------------------------------

/** Replace one digit inside the base64 calibration artifact, leaving every other byte of the pack as served. */
function tamper(source, target) {
  const text = readFileSync(source, "utf8");
  const match = /"canonicalBytesBase64":"([A-Za-z0-9+/=]+)"/.exec(text);
  if (!match) throw new Error("pack has no calibration.canonicalBytesBase64");
  const artifact = Buffer.from(match[1], "base64").toString("utf8");
  const field = /"truthPassEvaluatorPass":(\d)/.exec(artifact);
  if (!field) throw new Error("calibration artifact has no truthPassEvaluatorPass count");
  const at = field.index + field[0].length - 1;
  const flipped = field[1] === "9" ? "8" : String(Number(field[1]) + 1);
  const changed = artifact.slice(0, at) + flipped + artifact.slice(at + 1);
  const encoded = Buffer.from(changed, "utf8").toString("base64");
  writeFileSync(target, text.slice(0, match.index) + `"canonicalBytesBase64":"${encoded}"` + text.slice(match.index + match[0].length));
  return `truthPassEvaluatorPass first digit ${field[1]} -> ${flipped} inside calibration.canonicalBytesBase64`;
}

function launch(name, argv, { log, env = process.env }) {
  const child = spawn(process.execPath, argv, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  const out = createWriteStream(log);
  child.stdout.pipe(out);
  child.stderr.pipe(out);
  child.logPath = log;
  child.label = name;
  children.add(child);
  child.on("exit", (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`${name} exited unexpectedly (code ${code}, signal ${signal}); last log lines:\n${tail(log)}`);
      void finish(1, `${name} died`);
    }
  });
  return child;
}

function run(name, argv) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, argv, { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });
    children.add(child);
    child.on("exit", (code) => { children.delete(child); resolveRun(code ?? 1); });
  });
}

function capture(argv) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, argv, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stdout += chunk; });
    child.on("exit", (code) => { children.delete(child); resolveRun({ code: code ?? 1, stdout }); });
  });
}

async function waitFor(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`${url} was not ready within ${timeoutMs / 1000}s`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolvePort(port)));
    });
  });
}

async function timed(label, action) {
  const begin = Date.now();
  console.log(`\n### ${label}`);
  try {
    await action();
  } catch (error) {
    timings.push([label, Date.now() - begin, "FAILED"]);
    await finish(1, `${label}: ${error.message}`);
  }
  timings.push([label, Date.now() - begin, "ok"]);
}

async function finish(code, reason = null) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  const deadline = Date.now() + 5_000;
  while (children.size > 0 && Date.now() < deadline) await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  for (const child of children) child.kill("SIGKILL");
  if (code !== 0 && workDir && existsSync(join(workDir, "api.log"))) console.error(`\nAPI log tail:\n${tail(join(workDir, "api.log"))}`);
  console.log("\n### timings");
  for (const [label, ms, status] of timings) console.log(`  ${label.padEnd(36)} ${(ms / 1000).toFixed(1).padStart(6)}s  ${status}`);
  console.log(`  ${"total".padEnd(36)} ${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s`);
  if (workDir && !KEEP && code === 0) rmSync(workDir, { recursive: true, force: true });
  else if (workDir) console.log(`work directory kept: ${workDir}`);
  if (reason) console.error(`\nE2E FAILED: ${reason}`);
  else console.log("\nE2E PASSED: genuine pack VERIFIED, tampered copy rejected.");
  process.exit(code);
}

function tail(path, lines = 40) {
  try {
    return readFileSync(path, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "(no log)";
  }
}

function indent(text) { return text.trimEnd().split("\n").map((line) => `  ${line}`).join("\n"); }
