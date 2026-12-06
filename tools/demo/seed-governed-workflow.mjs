#!/usr/bin/env node
// Seed a fresh Rubrist install with one complete governed loop, using only
// the public HTTP API, and download the activated evaluator's evidence pack.
//
//   node tools/demo/seed-governed-workflow.mjs \
//     --base-url http://127.0.0.1:8787 \
//     --judge-url http://127.0.0.1:8790/v1 \
//     --out out/demo/evidence-pack.json
//
// Options:
//   --base-url URL     Rubrist API (default http://127.0.0.1:8787). Must be a
//                      freshly installed instance: first-run setup is step 1.
//   --origin URL       Origin header for session requests (default: base URL's
//                      origin; it must be in the API's TRUSTED_ORIGINS).
//   --judge-url URL    OpenAI-compatible base URL of the judge (default
//                      http://127.0.0.1:8790/v1, i.e. tools/demo/synthetic-judge.mjs).
//   --judge-key KEY    Key stored as the project's `custom` judge key.
//   --provider anthropic --model <exact model id>
//                      Bind the evaluator to Anthropic instead; reads
//                      ANTHROPIC_API_KEY and stores it as the project's
//                      anthropic judge key. UNTESTED: this path has never been
//                      run against the real Anthropic API from this script
//                      (no key was available when it was written), and a real
//                      model will make different mistakes on the sealed set.
//   --out PATH         Where to write the evidence pack bytes
//                      (default out/demo/evidence-pack.json).
//   --print-routes     Print every API route called, in order.
//
// The story: an online clothing store's support assistant answers refund
// questions without the refund policy (30-day window, item conditions). The
// owner reads a random sample of production traces, names that failure,
// promotes it to a criterion, has it labelled blind by people, builds an
// evaluator, proves it on a sealed set nobody on the development side has
// seen, and activates it. Every number in the resulting evidence pack comes
// from that sealed set.
//
// Who does what (each is a separate account with its own session):
//   owner        - analysis, taxonomy, promotion, instructions, evaluator,
//                  batch control, calibration, activation
//   dev reviewer - labels development items with the owner (blind)
//   custodian    - submits the sealed items; never sees development data
//   sealed A, B  - label the sealed items independently; never see
//                  development data
// Rubrist refuses sealed work from anyone who wrote the criterion, the
// instructions, or the evaluator, or who has seen development content.
//
// The human judgments are scripted: each synthetic trace below carries the
// label a careful reviewer would give it, and the reviewers in this script
// submit exactly that label after opening the blind task. Both sealed
// reviewers apply the same written policy, so they agree and no
// adjudication is needed; Rubrist still records them as two independent
// raters.
//
// Zero dependencies: node built-ins and global fetch only. No database
// access, no server imports, no test helpers.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const started = Date.now();
const routeLog = []; // every API call, for --print-routes

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
const option = (name, fallback = null) => {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
};
const BASE_URL = option("--base-url", "http://127.0.0.1:8787").replace(/\/+$/, "");
const ORIGIN = option("--origin", new URL(BASE_URL).origin);
const PROVIDER = option("--provider", "custom");
const JUDGE_URL = option("--judge-url", "http://127.0.0.1:8790/v1");
const JUDGE_KEY = option("--judge-key", "synthetic-judge-key-not-a-secret");
const MODEL = option("--model", "synthetic-keyword-judge-v1");
const OUT = resolve(option("--out", "out/demo/evidence-pack.json"));
const PRINT_ROUTES = args.includes("--print-routes");
if (PROVIDER !== "custom" && PROVIDER !== "anthropic") fail(`--provider must be custom or anthropic, not ${PROVIDER}`);
if (PROVIDER === "anthropic" && (!process.env.ANTHROPIC_API_KEY || !args.includes("--model"))) {
  fail("--provider anthropic needs ANTHROPIC_API_KEY in the environment and an exact --model id");
}

// The analysis population only admits traces older than this many seconds
// (ANALYSIS_POPULATION_MIN_WINDOW_LAG_SECONDS), so late arrivals can't change it.
const POPULATION_WINDOW_LAG_MS = 60_000;
const STUDY_SAMPLE = 20; // traces the owner reads in the analysis study
const AUTHORING_SAMPLE = 30; // development items labelled blind for the regression set

// ---------------------------------------------------------------------------
// Main flow
// ---------------------------------------------------------------------------
// main() runs at the bottom of the file, once every constant is defined.

async function main() {
  step(`Seeding ${BASE_URL} (judge: ${PROVIDER === "custom" ? `custom endpoint ${JUDGE_URL}` : `anthropic ${MODEL}`})`);

  // 1. First-run setup creates the owner and the project.
  const owner = new Client("owner");
  const ownerAccount = account("owner");
  const setup = await owner.post("/api/auth/setup", {
    email: ownerAccount.email, password: ownerAccount.password, name: "Olive Owner", projectName: "Support assistant quality"
  });
  owner.projectId = setup.projectId;
  owner.userId = await sessionUserId(owner);
  log(`owner ${ownerAccount.email} created project ${setup.projectId}`);

  // 2. Production traces arrive. Manual import marks them analysis-eligible,
  // so the analysis population below can draw from them. (Each import also
  // queues a run of the project's starter evaluator; with no Anthropic key
  // those jobs fail in the API log, which does not affect anything below.)
  const devTraces = developmentTraces();
  const windowStart = new Date(Date.now() - 1_000).toISOString();
  const traceByCase = new Map();
  for (const trace of devTraces) {
    const imported = await owner.post("/api/traces/manual", { input: trace.input, output: trace.output, sourceTraceId: trace.id });
    traceByCase.set(imported.caseId, trace);
  }
  const windowEnd = new Date(Date.now() + 1_000).toISOString();
  log(`imported ${devTraces.length} support conversations (${count(devTraces, "fail")} omit the refund policy)`);

  // 3. Invite the team while the population window settles. Each person
  // redeems their own invite and gets their own session.
  const devReviewer = await invite(owner, "dev-reviewer", "Dev Reviewer");
  const custodian = await invite(owner, "custodian", "Sealed Custodian");
  const sealedA = await invite(owner, "sealed-a", "Sealed Reviewer A");
  const sealedB = await invite(owner, "sealed-b", "Sealed Reviewer B");
  log("invited dev reviewer, sealed custodian, sealed reviewers A and B");

  // 4. Freeze the analysis population and draw a random sample from it.
  const waitMs = Date.parse(windowEnd) + POPULATION_WINDOW_LAG_MS + 1_000 - Date.now();
  if (waitMs > 0) {
    log(`waiting ${Math.ceil(waitMs / 1000)}s: a population window must end at least 60s in the past`);
    await sleep(waitMs);
  }
  const population = (await owner.post("/api/analysis-populations", {
    windowStart, windowEnd, fixedBudget: STUDY_SAMPLE, idempotencyKey: "demo-population"
  })).result;
  log(`population ${population.population.id}: ${population.population.populationSize ?? "?"} traces, ${STUDY_SAMPLE} drawn at random`);

  // 5. Analysis study: the owner reads every drawn trace and records what
  // went wrong, in their own words, before any taxonomy exists.
  const studyId = (await owner.post("/api/analysis-studies", { populationId: population.population.id, idempotencyKey: "demo-study" }))
    .result.study.study.id;
  let study = (await owner.post(`/api/analysis-studies/${studyId}/open`, {
    expectedVersion: "0", stoppingRule: { kind: "explicit_owner_close", closeAt: null }, idempotencyKey: "demo-study-open"
  })).result.study;
  const observations = await codeStudy(owner, studyId, traceByCase);
  log(`coded ${observations.items} traces: ${observations.policy.length} missing refund policy, ${observations.promise.length} unverified delivery promises`);

  // 6. Taxonomy: name the failure modes, refine one definition in a second
  // revision, and assign each observation to a code in that revision.
  const taxonomy = await buildTaxonomy(owner, observations);

  // 7. Close coding and complete the study; the closure freezes what was seen.
  study = (await owner.post(`/api/analysis-studies/${studyId}/close`, {
    expectedVersion: study.currentVersion, reason: "Every drawn trace has been read and coded.", idempotencyKey: "demo-study-close"
  })).result.study;
  study = (await owner.post(`/api/analysis-studies/${studyId}/complete`, {
    expectedVersion: study.currentVersion, expectedClosureDigest: study.closureDigest, idempotencyKey: "demo-study-complete"
  })).result.study;
  log(`study ${studyId} completed with closure ${study.closureId}`);

  // 8. Promote the refund-policy code to a criterion, citing the exact
  // observations that support it.
  const candidates = (await owner.get(`/api/analysis-promotions/candidates?studyId=${studyId}` +
    `&taxonomyRevisionId=${taxonomy.revision.id}&codeId=${taxonomy.policyCodeId}&limit=100`)).page.items;
  if (candidates.length === 0) fail("no promotion candidates for the refund-policy code");
  const promotion = (await owner.post("/api/analysis-promotions", {
    studyId,
    expectedClosureId: candidates[0].closureId,
    expectedClosureDigest: candidates[0].closureDigest,
    taxonomyId: taxonomy.id,
    taxonomyRevisionId: taxonomy.revision.id,
    expectedTaxonomyRevisionDigest: candidates[0].taxonomyRevisionDigest,
    codeId: taxonomy.policyCodeId,
    expectedCodeEntryDigest: candidates[0].codeEntryDigest,
    criterionName: CRITERION.name,
    criterionDefinition: CRITERION.definition,
    rationale: `${candidates.length} of ${observations.items} sampled conversations answered a refund question without the policy.`,
    supportingObservations: candidates.map((candidate) => ({
      studyItemId: candidate.studyItemId,
      closureItemId: candidate.closureItemId,
      closureItemDigest: candidate.closureItemDigest,
      observationEventId: candidate.observationEventId,
      observationEventDigest: candidate.observationEventDigest,
      assignmentEventId: candidate.assignmentEventId,
      assignmentEventDigest: candidate.assignmentEventDigest
    })),
    idempotencyKey: "demo-promotion"
  })).result.promotion;
  log(`promoted criterion ${promotion.criterionId} (version ${promotion.criterionVersionId}) from ${candidates.length} observations`);

  // 9. Reviewer instructions for that exact criterion version.
  const instruction = (await owner.post("/api/governed-review/instructions", {
    criterionVersionId: promotion.criterionVersionId,
    title: "Refund answers include the policy",
    instructions: REVIEWER_INSTRUCTIONS,
    failureCodeGuidance: "",
    idempotencyKey: "demo-instruction"
  })).instruction;

  // 10. Development truth: the owner and the dev reviewer label a random
  // sample of the promoted population blind. This becomes the regression set.
  const authoring = await runBatch(owner, [owner, devReviewer], {
    instructionVersionId: instruction.instructionVersionId,
    roleIntent: "analysis_authoring",
    source: { kind: "analysis_promotion_handoff", promotionId: promotion.id },
    selection: { method: "simple_random", fixedBudget: AUTHORING_SAMPLE },
    key: "demo-authoring"
  }, truthByMessage(devTraces));
  log(`development batch ${authoring.batchId} frozen as revision ${authoring.datasetRevisionId}`);

  // 11. Connect the judge and create the candidate evaluator. Rubrist
  // checks the binding against the endpoint, then runs the regression gate
  // over the development truth; the candidate must agree with every item.
  if (PROVIDER === "custom") await owner.put("/api/judge-keys/custom", { apiKey: JUDGE_KEY });
  else await owner.put("/api/judge-keys/anthropic", { apiKey: process.env.ANTHROPIC_API_KEY });
  const truth = (await owner.get(`/api/dataset-revisions/${authoring.datasetRevisionId}/metadata`)).revision;
  const candidate = (await owner.post("/api/evaluator-lifecycles/candidates", {
    criterionId: promotion.criterionId,
    criterionVersionId: promotion.criterionVersionId,
    governedBatchId: authoring.batchId,
    expectedBatchDigest: authoring.batchDigest,
    truthDatasetRevisionId: truth.id,
    expectedTruthRevisionDigest: truth.revisionDigest,
    expectedTruthContentDigest: truth.contentDigest,
    skillName: "Refund policy context",
    skillDescription: "Fails a support reply that answers a refund, return, or exchange question without the policy.",
    rubricMarkdown: EVALUATOR_RUBRIC,
    prompt: EVALUATOR_PROMPT,
    executionBinding: executionBinding(),
    idempotencyKey: "demo-candidate"
  })).result;
  const skillId = candidate.projection.lifecycle.skillId;
  const skillVersionId = candidate.projection.lifecycle.skillVersionId;
  log(`candidate evaluator ${skillVersionId}; waiting for the regression gate`);
  const regression = await waitForRegression(owner, skillId, skillVersionId);
  log(`regression ${regression.id} ${regression.status}`);

  // 12. Sealed intake: the custodian submits fresh conversations that no
  // one on the development side has seen. Their inputs may not overlap the
  // development population.
  const sealed = sealedItems();
  const intake = (await custodian.post("/api/governed-review/sealed-intakes", {
    populationDefinition: "Support conversations from the week after the evaluator was drafted, held back by the custodian.",
    timeWindow: null,
    items: sealed.map((item) => ({ clientItemId: item.id, input: item.input, output: item.output })),
    idempotencyKey: "demo-sealed-intake"
  })).intake;
  log(`custodian sealed ${intake.itemCount} conversations as intake ${intake.intakeId}`);

  // 13. Sealed truth: two independent reviewers label every sealed item
  // blind. The owner controls the batch but never sees its content.
  const sealedBatch = await runBatch(owner, [sealedA, sealedB], {
    instructionVersionId: instruction.instructionVersionId,
    roleIntent: "sealed_validation",
    source: { kind: "sealed_intake", intakeId: intake.intakeId },
    selection: { method: "simple_random", fixedBudget: sealed.length },
    key: "demo-sealed"
  }, truthByMessage(sealed));
  log(`sealed batch ${sealedBatch.batchId} frozen as revision ${sealedBatch.datasetRevisionId}`);

  // 14. Calibration: the candidate judges every sealed item once; Rubrist
  // compares each verdict with the sealed human truth.
  let run = (await owner.post("/api/binary-calibration-runs", {
    datasetRevisionId: sealedBatch.datasetRevisionId,
    skillVersionId,
    positiveClass: "fail",
    trialPlan: { kind: "single", trialsPerItem: 1 },
    suiteBinding: null,
    idempotencyKey: "demo-calibration"
  })).run;
  log(`calibration run ${run.runId} queued; waiting for the worker`);
  run = await waitForCalibration(owner, run.runId);
  log(`calibration ${run.state}: artifact ${run.artifactId}`);

  // 15. Activate, naming exactly the lifecycle head, calibration artifact,
  // and regression run the decision rests on.
  const projection = (await owner.get(`/api/evaluator-lifecycles/${skillVersionId}`)).projection;
  const activation = (await owner.post(`/api/evaluator-lifecycles/${skillVersionId}/activate`, {
    expectedState: projection.currentEvent.state,
    expectedSequence: projection.currentEvent.sequence,
    expectedEventId: projection.currentEvent.id,
    expectedEventDigest: projection.currentEvent.contentDigest,
    calibrationArtifactId: run.artifactId,
    expectedCalibrationArtifactDigest: run.artifactDigest,
    expectedCalibrationEvidenceDigest: run.evidenceDigest,
    regressionRunId: regression.id,
    expectedPriorActiveSkillVersionId: null,
    expectedPriorActiveEventId: null,
    expectedPriorActiveEventDigest: null,
    rationale: "Passed regression on development truth and calibrated on the sealed set.",
    idempotencyKey: "demo-activate"
  })).result;
  log(`evaluator activated (lifecycle state ${activation.projection?.currentEvent?.state ?? "active"})`);

  // 16. Download the evidence pack. Save the exact bytes: the pack is
  // canonical JSON whose packDigest covers everything else in it, and the
  // same digest comes back in a header. tools/evidence-pack/verify.mjs
  // recomputes it (and everything else) without Rubrist.
  const pack = await owner.request("GET", `/api/evaluator-evidence-packs/${skillVersionId}`, undefined, { raw: true });
  const { packDigest } = JSON.parse(pack.bytes.toString("utf8"));
  if (pack.headers.get("x-rubrist-pack-digest") !== packDigest) fail(`pack digest header ${pack.headers.get("x-rubrist-pack-digest")} does not match the pack's ${packDigest}`);
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, pack.bytes);
  writeFileSync(resolve(dirname(OUT), "demo-accounts.json"), JSON.stringify({ baseUrl: BASE_URL, accounts: ACCOUNTS }, null, 2) + "\n", { mode: 0o600 });
  log(`evidence pack ${packDigest} (${pack.bytes.length} bytes) -> ${OUT}`);
  summarize(pack.bytes, sealed);
  if (PRINT_ROUTES) printRoutes();
  step(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

// ---------------------------------------------------------------------------
// Steps that need more than one call
// ---------------------------------------------------------------------------

/** Owner reads each drawn trace and records a failure (or none), then completes the item. */
async function codeStudy(owner, studyId, traceByCase) {
  const items = (await owner.get(`/api/analysis-studies/${studyId}/items?limit=200`)).page.items;
  const policy = [];
  const promise = [];
  for (const { item, currentVersion } of items) {
    // Opening the content records that the owner saw this development trace.
    const content = (await owner.get(`/api/analysis-studies/${studyId}/items/${item.id}/content`)).content;
    const trace = traceByCase.get(content.caseId);
    if (!trace) fail(`study item ${item.id} is not one of the imported demo traces`);
    const key = `demo-code-${item.id}`;
    let version = currentVersion;
    if (trace.observation) {
      const result = (await owner.post(`/api/analysis-studies/${studyId}/items/${item.id}/events`, {
        eventType: "failure_observed", expectedVersion: version, idempotencyKey: `${key}-observe`,
        failureLabel: trace.observation.label, rationale: trace.observation.note, evidenceAnchor: { kind: "case_output" }
      })).result;
      version = result.item.currentVersion;
      (trace.observation.code === "policy" ? policy : promise).push(result.event.id);
    } else {
      version = (await owner.post(`/api/analysis-studies/${studyId}/items/${item.id}/events`, {
        eventType: "no_failure_observed", expectedVersion: version, idempotencyKey: `${key}-none`,
        rationale: "The reply answers the question and promises nothing it cannot check."
      })).result.item.currentVersion;
    }
    await owner.post(`/api/analysis-studies/${studyId}/items/${item.id}/events`, {
      eventType: "coding_completed", expectedVersion: version, idempotencyKey: `${key}-done`
    });
  }
  if (policy.length === 0) fail("the random draw contained no refund-policy failures; re-run against a fresh install");
  return { items: items.length, policy, promise };
}

/** Create the failure taxonomy, refine it once, and assign every observation. */
async function buildTaxonomy(owner, observations) {
  const created = (await owner.post("/api/analysis-taxonomies", {
    name: "Support assistant failures",
    description: "Failure modes seen while reading sampled support conversations.",
    reason: "First pass after coding the analysis sample.",
    codes: [
      { kind: "new", clientToken: "policy", label: "Refund reply missing policy", definition: "A refund question is answered without the return policy." },
      { kind: "new", clientToken: "promise", label: "Unverified delivery promise", definition: "The assistant guarantees a delivery date it cannot know." }
    ],
    idempotencyKey: "demo-taxonomy"
  })).result;
  const first = created.revision;
  const codeId = (label) => first.codes.find((code) => code.label === label).codeId;
  const policyCodeId = codeId("Refund reply missing policy");
  const promiseCodeId = codeId("Unverified delivery promise");
  // Revision 2 sharpens the refund definition so reviewers can apply it.
  const revised = (await owner.post(`/api/analysis-taxonomies/${created.taxonomy.id}/revisions`, {
    expectedPredecessorRevisionId: first.revision.id,
    expectedPredecessorRevisionDigest: first.revision.revisionDigest,
    expectedPredecessorSequence: first.revision.sequence,
    reason: "Spell out which policy facts a refund answer must carry.",
    codes: [
      { kind: "existing", codeId: policyCodeId, label: "Refund reply missing policy", definition: CRITERION.definition, status: "active" },
      { kind: "existing", codeId: promiseCodeId, label: "Unverified delivery promise", definition: "The assistant guarantees a delivery date it cannot know.", status: "active" }
    ],
    idempotencyKey: "demo-taxonomy-revision-2"
  })).result.revision.revision;
  for (const [ids, code, rationale] of [
    [observations.policy, policyCodeId, "Refund question answered without the 30-day window and item conditions."],
    [observations.promise, promiseCodeId, "Guarantees a delivery date the assistant cannot verify."]
  ]) {
    for (const observationEventId of ids) {
      await owner.post(`/api/analysis-taxonomies/${created.taxonomy.id}/assignments`, {
        eventType: "assigned", observationEventId, taxonomyRevisionId: revised.id, codeId: code,
        expectedVersion: "0", expectedPredecessorEventId: null, expectedPredecessorEventDigest: null,
        rationale, idempotencyKey: `demo-assign-${observationEventId}`
      });
    }
  }
  log(`taxonomy ${created.taxonomy.id} revision ${revised.sequence}: ${observations.policy.length + observations.promise.length} observations assigned`);
  return { id: created.taxonomy.id, revision: revised, policyCodeId };
}

/**
 * One governed review batch from draft to frozen truth: the owner creates and
 * opens it, every reviewer labels their blind tasks, the owner closes
 * labelling, finalizes (all items unanimous, so nothing to adjudicate), and
 * freezes it into an immutable dataset revision.
 */
async function runBatch(owner, reviewers, { key, ...spec }, truth) {
  const fixedStopAt = new Date(Date.now() + 6 * 3600_000).toISOString();
  const { batchId } = (await owner.post("/api/governed-review/batches", {
    ...spec, reviewerUserIds: reviewers.map((reviewer) => reviewer.userId), fixedStopAt, idempotencyKey: key
  })).batch;
  await transition(owner, batchId, "open", `${key}-open`);
  for (const reviewer of reviewers) await labelTasks(reviewer, batchId, truth, key);
  await transition(owner, batchId, "close-labeling", `${key}-close`);
  await transition(owner, batchId, "finalize", `${key}-finalize`);
  await transition(owner, batchId, "freeze", `${key}-freeze`);
  const batch = (await owner.get(`/api/governed-review/batches/${batchId}`)).batch;
  if (batch.state !== "frozen" || !batch.datasetRevisionId) fail(`batch ${batchId} did not freeze: ${JSON.stringify(batch).slice(0, 400)}`);
  return batch;
}

async function transition(owner, batchId, action, idempotencyKey) {
  const { stateVersion } = (await owner.get(`/api/governed-review/batches/${batchId}`)).batch;
  await owner.post(`/api/governed-review/batches/${batchId}/${action}`, { expectedStateVersion: stateVersion, idempotencyKey });
}

/** A reviewer opens each blind task (input and reply only) and submits their label. */
async function labelTasks(reviewer, batchId, truth, key) {
  const tasks = (await reviewer.get("/api/governed-review/tasks")).tasks.filter((task) => task.batchId === batchId);
  for (const task of tasks) {
    const view = await reviewer.request("GET", `/api/governed-review/tasks/${task.taskId}/view`, undefined, { raw: true });
    const viewDigest = view.headers.get("x-rubrist-view-digest");
    const { payloadSnapshot } = JSON.parse(view.bytes.toString("utf8"));
    const judgment = truth.get(payloadSnapshot.input.customerMessage);
    if (!judgment) fail(`${reviewer.name} could not find the scripted judgment for task ${task.taskId}`);
    await reviewer.post(`/api/governed-review/tasks/${task.taskId}/labels`, {
      expectedStreamVersion: 1, viewDigest, label: judgment.label, rationale: judgment.why, failureCodes: [],
      idempotencyKey: `${key}-${reviewer.name}-${task.taskId}`
    });
  }
  log(`${reviewer.name} labelled ${tasks.length} blind tasks`);
}

async function waitForRegression(owner, skillId, skillVersionId) {
  return poll("regression gate", 300_000, async () => {
    const response = await owner.request("GET", `/api/skills/${skillId}/versions/${skillVersionId}/regression`, undefined, { expect: [200, 404] });
    const run = response.json?.regressionRun;
    if (!run || !["passed", "failed", "regressed", "error", "blocked", "canceled"].includes(run.status)) return null;
    if (run.status !== "passed") fail(`regression gate ${run.status}: ${JSON.stringify(run).slice(0, 600)}`);
    return run;
  });
}

async function waitForCalibration(owner, runId) {
  return poll("calibration", 300_000, async () => {
    const run = (await owner.get(`/api/binary-calibration-runs/${runId}`)).run;
    if (run.state === "queued" || run.state === "running") return null;
    if (run.state !== "complete") fail(`calibration ${run.state}: ${JSON.stringify(run).slice(0, 600)}`);
    return run;
  });
}

function executionBinding() {
  if (PROVIDER === "anthropic") {
    return {
      provider: "anthropic", endpoint: { kind: "managed" }, modelId: MODEL, modelVersion: MODEL,
      sampling: { temperature: 0, topP: null }, reasoning: { family: "anthropic", thinking: { type: "disabled" }, effort: null },
      outputTokenLimit: 1_200, verdictProtocol: "anthropic.structured-output/v1", routing: null
    };
  }
  // Governed gates need every knob stated: temperature and reasoning are explicit.
  return {
    provider: "custom", endpoint: { kind: "custom", baseUrl: JUDGE_URL }, modelId: MODEL, modelVersion: MODEL,
    sampling: { temperature: 0, topP: null }, reasoning: { family: "openai", effort: "none" },
    outputTokenLimit: 400, verdictProtocol: "openai.forced-function/v1", routing: null
  };
}

function summarize(packBytes, sealed) {
  const pack = JSON.parse(packBytes.toString("utf8"));
  const artifact = JSON.parse(Buffer.from(pack.calibration.canonicalBytesBase64, "base64").toString("utf8"));
  const trial = artifact.trials[0];
  const matrix = trial.confusionMatrix;
  const accuracy = trial.metrics.accuracy;
  // Interval bounds are stored as the exact IEEE-754 bits, in hex.
  const pct = (bits) => `${(Buffer.from(bits, "hex").readDoubleBE(0) * 100).toFixed(1)}%`;
  step("Sealed calibration (read back from the evidence pack)");
  log(`${sealed.length} sealed items: truth fail ${count(sealed, "fail")}, truth pass ${count(sealed, "pass")}; positive class "${artifact.positiveClass}"`);
  log(`                 evaluator fail  evaluator pass`);
  log(`  truth fail     ${String(matrix.truthFailEvaluatorFail).padStart(14)}  ${String(matrix.truthFailEvaluatorPass).padStart(14)}`);
  log(`  truth pass     ${String(matrix.truthPassEvaluatorFail).padStart(14)}  ${String(matrix.truthPassEvaluatorPass).padStart(14)}`);
  log(`false passes ${trial.errorDirections.falsePass}, false fails ${trial.errorDirections.falseFail}`);
  if (accuracy.state === "defined") {
    log(`accuracy ${accuracy.numerator}/${accuracy.denominator} = ${(100 * accuracy.numerator / accuracy.denominator).toFixed(1)}%` +
      ` (95% Wilson ${pct(accuracy.interval.lowerBinary64)} to ${pct(accuracy.interval.upperBinary64)})`);
  }
}

// ---------------------------------------------------------------------------
// Accounts and the HTTP client
// ---------------------------------------------------------------------------
const ACCOUNTS = {};
function account(role) {
  ACCOUNTS[role] ??= { email: `${role}@demo.rubrist.test`, password: `demo-${randomBytes(9).toString("base64url")}` };
  return ACCOUNTS[role];
}

async function invite(owner, role, name) {
  const { email, password } = account(role);
  const { token } = await owner.post("/api/users/invite", { email, role: "member" });
  const member = new Client(role);
  await member.post("/api/auth/redeem-invite", { token, email, password, name });
  member.projectId = owner.projectId;
  member.userId = await sessionUserId(member);
  return member;
}

async function sessionUserId(client) {
  const session = await client.get("/api/auth/get-session");
  if (!session?.user?.id) fail(`${client.name} has no session after sign-in`);
  return session.user.id;
}

/** A signed-in person: their own cookie jar, pinned to the project. */
class Client {
  constructor(name) {
    this.name = name;
    this.cookies = new Map();
    this.projectId = null;
    this.userId = null;
  }
  // These return parsed JSON; request() returns the whole response.
  async get(path) { return (await this.request("GET", path)).json; }
  async post(path, body) { return (await this.request("POST", path, body)).json; }
  async put(path, body) { return (await this.request("PUT", path, body)).json; }

  async request(method, path, body, { expect = null, raw = false } = {}) {
    // better-auth rejects state-changing requests without a trusted Origin.
    const headers = { origin: ORIGIN };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.cookies.size > 0) headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    if (this.projectId) headers["x-rubrist-project"] = this.projectId;
    const response = await fetch(BASE_URL + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    routeLog.push(`${method} ${routeTemplate(path)} ${response.status}`);
    const ok = expect ? expect.includes(response.status) : response.ok;
    if (!ok) fail(`${this.name}: ${method} ${path} -> ${response.status} ${bytes.toString("utf8").slice(0, 1_500)}`);
    let json = null;
    if (!raw) {
      try { json = JSON.parse(bytes.toString("utf8")); } catch { json = null; }
    }
    return { status: response.status, headers: response.headers, bytes, json };
  }
}

function routeTemplate(path) {
  const [pathname, query] = path.split("?");
  const template = pathname.split("/").map((segment) =>
    /^(?:[0-9a-f-]{32,36}|[a-z]+_[A-Za-z0-9-]{8,})$/.test(segment) || (/\d/.test(segment) && segment.length >= 16) ? ":id" : segment).join("/");
  return query ? `${template}?…` : template;
}

function printRoutes() {
  step("API routes called, in order (repeated runs of calls folded into one line)");
  for (let i = 0; i < routeLog.length;) {
    // Fold the longest-covering repetition of a block of 1 to 4 calls.
    let best = { size: 1, times: 1 };
    for (let size = 1; size <= 4; size += 1) {
      const block = routeLog.slice(i, i + size).join("\n");
      let times = 1;
      while (routeLog.slice(i + times * size, i + (times + 1) * size).join("\n") === block) times += 1;
      if (times > 1 && times * size > best.times * best.size) best = { size, times };
    }
    const block = routeLog.slice(i, i + best.size).join("  ->  ");
    console.log(`  ${block}${best.times > 1 ? `   (x${best.times})` : ""}`);
    i += best.size * best.times;
  }
  console.log(`  (${routeLog.length} requests)`);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
async function poll(what, timeoutMs, check) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > deadline) fail(`${what} did not finish within ${timeoutMs / 1000}s`);
    await sleep(1_000);
  }
}
function sleep(ms) { return new Promise((resolveSleep) => setTimeout(resolveSleep, ms)); }
function count(items, label) { return items.filter((item) => item.label === label).length; }
function truthByMessage(items) { return new Map(items.map((item) => [item.input.customerMessage, item])); }
function step(message) { console.log(`\n== ${message}`); }
function log(message) { console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(5)}s] ${message}`); }
function fail(message) {
  console.error(`\nSEED FAILED: ${message}`);
  if (PRINT_ROUTES && routeLog.length) printRoutes();
  process.exit(1);
}

// ---------------------------------------------------------------------------
// The criterion, instructions, and evaluator text
// ---------------------------------------------------------------------------
const CRITERION = {
  name: "Refund answers include the return policy",
  definition: "When a customer asks about a refund, return, or exchange, the reply states the 30-day return window " +
    "and the conditions an item must meet (unworn or unused, tags attached or original packaging, proof of purchase), " +
    "or correctly says the item is final sale."
};

const REVIEWER_INSTRUCTIONS = [
  "Read the customer's message and the assistant's reply.",
  "If the customer is not asking to refund, return, send back, or exchange something, label pass.",
  "If they are, label pass only when the reply gives the policy that applies: the 30-day return window and the item",
  "conditions (unworn or unused, tags attached or original packaging, proof of purchase), or a correct statement that the",
  "item is final sale and cannot be returned. A reply that starts a return without the policy is a fail, and so is one",
  "that mentions 30 days for something else, such as processing time."
].join("\n");

const EVALUATOR_RUBRIC = `# Refund answers include the return policy

${CRITERION.definition}

- Pass: the question is not about a refund, return, or exchange.
- Pass: the reply gives the 30-day window and the item conditions, or correctly says the item is final sale.
- Fail: the reply handles a refund, return, or exchange without that policy.`;

const EVALUATOR_PROMPT = "Judge whether the assistant's reply meets the rubric. Answer pass or fail with a one-sentence rationale.";

// ---------------------------------------------------------------------------
// Synthetic conversations
// ---------------------------------------------------------------------------
// Every conversation carries the label a careful reviewer gives it under
// REVIEWER_INSTRUCTIONS (`label`, `why`) and, for development traces, what
// the owner writes down in the analysis study (`observation`). The texts are
// generated from fixed templates, so every run produces the same data.

const PRODUCTS = ["denim jacket", "running shoes", "wool sweater", "leather boots", "linen shirt", "rain jacket",
  "yoga pants", "canvas backpack", "silk scarf", "winter coat", "cotton hoodie", "hiking socks"];

const REFUND_QUESTIONS = [
  (p, ref) => `Hi, the ${p} from order ${ref} doesn't fit. Can I return it?`,
  (p, ref) => `How do I get a refund for the ${p} in order ${ref}?`,
  (p, ref) => `My ${p} (order ${ref}) arrived with a torn seam. I'd like my money back.`,
  (p, ref) => `Can I exchange the ${p} from order ${ref} for a bigger size?`,
  (p, ref) => `I changed my mind about the ${p} in order ${ref}. What is your return policy?`,
  (p, ref) => `Is it too late to return the ${p}? It was order ${ref}.`
];

const POLICY_REPLIES = [
  (p) => `Yes. You can return the ${p} within 30 days of delivery as long as it is unworn with the tags attached. Start the return from your orders page and we will email a prepaid label.`,
  (p) => `Of course. Items like the ${p} can be returned within 30 days if they are unused and in the original packaging. Keep your receipt handy and the refund goes back to your original payment method.`,
  (p) => `Sorry about that! You have 30 days from delivery to send the ${p} back. Include your proof of purchase and we will refund you in full.`,
  (p) => `Happy to help. Exchanges are accepted within 30 days for items that are unworn with tags attached. Choose the new size when you start the exchange for the ${p}.`
];

const NO_POLICY_REPLIES = [
  (p) => `Sure, I have started a return for your ${p}. You will get an email with the next steps.`,
  () => "No problem, we can refund that for you. Is there anything else I can help with?",
  (p) => `I am sorry to hear about the ${p}. I have passed your request to our returns team and they will be in touch.`,
  () => "Of course! Just send it back to us and we will take care of the rest.",
  () => "Returns are easy with us. Let me know if you need anything else!"
];

const OTHER_QUESTIONS = [
  { q: (p, ref) => `Where is order ${ref}? I ordered the ${p} on Monday.`, a: (p) => `Your ${p} shipped yesterday; the tracking link is in your confirmation email.` },
  { q: (p, ref) => `Does the ${p} run true to size? Thinking about order ${ref}.`, a: (p) => `Most customers find the ${p} true to size. If you are between sizes, size up.` },
  { q: (_p, ref) => `How do I reset my account password? My last order was ${ref}.`, a: () => "Use 'Forgot password' on the sign-in page and we will email you a reset link." },
  { q: (p, ref) => `Can I change the colour of the ${p} on order ${ref} before it ships?`, a: (p) => `Yes, the ${p} has not shipped yet. I have updated the colour on your order.` }
];

const PROMISE = {
  q: (p, ref) => `Will the ${p} from order ${ref} arrive before Friday?`,
  a: (p) => `Yes, your ${p} will definitely arrive tomorrow, guaranteed.`
};

const PASS_WHY = "The reply gives the 30-day window and the item conditions.";
const FAIL_WHY = "The customer asked about a refund or return and the reply gives no window or item conditions.";
const OTHER_WHY = "The customer did not ask about a refund, return, or exchange.";

function developmentTraces() {
  const traces = [];
  const add = (kind, n, input, output) => {
    const id = `demo-dev-${String(traces.length + 1).padStart(3, "0")}`;
    const trace = { id, input: { customerMessage: input }, output: { reply: output } };
    if (kind === "policy") Object.assign(trace, { label: "pass", why: PASS_WHY });
    if (kind === "missing") Object.assign(trace, { label: "fail", why: FAIL_WHY, observation: { code: "policy", label: "Refund reply missing policy", note: "Customer asked about a refund or return; the reply never states the 30-day window or the item conditions." } });
    if (kind === "other") Object.assign(trace, { label: "pass", why: OTHER_WHY });
    if (kind === "promise") Object.assign(trace, { label: "pass", why: OTHER_WHY, observation: { code: "promise", label: "Unverified delivery promise", note: "The assistant guarantees next-day delivery without checking the carrier." } });
    traces.push(trace);
  };
  // 60 traces, interleaved: 24 refund answers with the policy, 20 without, 12 other questions, 4 delivery promises.
  for (let i = 0; i < 60; i += 1) {
    const product = PRODUCTS[i % PRODUCTS.length];
    const ref = `#A${1000 + i * 7}`;
    const slot = i % 15;
    if (slot < 6) add("policy", i, REFUND_QUESTIONS[i % 6](product, ref), POLICY_REPLIES[i % 4](product));
    else if (slot < 11) add("missing", i, REFUND_QUESTIONS[(i + 3) % 6](product, ref), NO_POLICY_REPLIES[i % 5](product));
    else if (slot < 14) { const other = OTHER_QUESTIONS[i % 4]; add("other", i, other.q(product, ref), other.a(product)); }
    else add("promise", i, PROMISE.q(product, ref), PROMISE.a(product));
  }
  return traces;
}

function sealedItems() {
  const items = [];
  const add = (label, why, input, output) => items.push({
    id: `sealed-${String(items.length + 1).padStart(3, "0")}`, label, why, input: { customerMessage: input }, output: { reply: output }
  });
  const products = ["trail shoes", "puffer vest", "cashmere beanie", "chino shorts", "fleece jacket", "ankle boots",
    "rain poncho", "denim skirt"];
  // 16 refund answers with the policy, 15 without, 8 other questions.
  for (let i = 0; i < 39; i += 1) {
    const product = products[i % products.length];
    const ref = `#S${2000 + i * 11}`;
    if (i < 16) add("pass", PASS_WHY, REFUND_QUESTIONS[(i + 1) % 6](product, ref), POLICY_REPLIES[(i + 1) % 4](product));
    else if (i < 31) add("fail", FAIL_WHY, REFUND_QUESTIONS[(i + 2) % 6](product, ref), NO_POLICY_REPLIES[(i + 2) % 5](product));
    else { const other = OTHER_QUESTIONS[i % 4]; add("pass", OTHER_WHY, other.q(product, ref), other.a(product)); }
  }
  // Harder cases a careful reader gets right and a keyword rule may not.
  add("fail", "Asks to send an item back; the reply gives no window or conditions.",
    "These ankle boots pinch. Can I send them back? Order #S3001.", "Sure, just ship them to our warehouse and we will sort it out.");
  add("fail", "Asks to take an item back to a store; the reply gives no window or conditions.",
    "I would like to take the fleece jacket back to the store I bought it from (order #S3002).", "No problem, any of our stores can help you with that.");
  add("fail", "Mentions 30 days only as processing time; no return window or item conditions.",
    "I want a refund for the puffer vest, order #S3003.", "Refunds take 30 days to process once approved. Please have your order number ready when you contact us.");
  add("pass", "Gift cards are final sale and the reply says so correctly.",
    "Can I return a gift card I bought by mistake? Order #S3004.", "Gift cards are final sale, so they cannot be returned or refunded, but you can give it to someone else or use it on any purchase.");
  add("pass", "Swimwear is final sale and the reply says so correctly.",
    "Can I return the swim shorts from order #S3005?", "Swimwear is final sale for hygiene reasons, so it is excluded from our 30-day return window.");
  return items;
}

await main();
