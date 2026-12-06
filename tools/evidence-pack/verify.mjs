#!/usr/bin/env node
// Rubrist evaluator evidence pack verifier (rubrist/evaluator-evidence-pack/v1).
//
// One file, no dependencies, Node 20 or newer. It reads a pack and recomputes
// every digest, count, metric, and interval the pack carries. It needs
// neither Rubrist nor network access. Read it before trusting it: the checks
// below are the whole of what "verified" means.
//
//   node verify.mjs pack.json          plain-language report, exit 0 or 1
//   node verify.mjs pack.json --json   machine-readable result
//
// Spec: contracts/evaluator-evidence-pack-v1.md (ADR-0017). The calibration
// rules come from contracts/binary-calibration-v1.md.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const PACK_CONTRACT = "rubrist/evaluator-evidence-pack/v1";
const CANONICALIZATION = "rubrist-canonical-json/v1";
const PACK_KEYS = ["calibration", "canonicalizationVersion", "contract", "createdAt", "criterion", "evaluator", "lifecycle", "limitations", "packDigest", "packId", "producer", "projectId", "regression"];
const LIFECYCLE_KEYS = ["contentDigest", "contractVersion", "createdAt", "createdBySubjectId", "createdByUserId", "criterionId", "criterionVersionId", "developerExposureEventId",
  "governedBatchDigest", "governedBatchId", "id", "idempotencyKey", "projectId", "promotionId", "regressionContentDigest", "regressionDatasetRevisionId", "regressionItemCount",
  "regressionRevisionDigest", "requestDigest", "skillId", "skillVersionId", "truthContentDigest", "truthDatasetRevisionId", "truthItemCount", "truthRevisionDigest"];
const EVENT_KEYS = ["activationBundleId", "activationEvidence", "actorRole", "actorSubjectId", "actorUserId", "contentDigest", "contractVersion", "criterionId", "id",
  "idempotencyKey", "lifecycleId", "occurredAt", "predecessorEventDigest", "predecessorEventId", "projectId", "reason", "replacedSkillVersionId", "requestDigest",
  "sequence", "skillVersionId", "state", "transition"];
const IDENTITY_BASIS = "rubrist/evaluator-identity/v1";
const WILSON_Z = decodeBits("3fff5c0331eeff84");

// ---------------------------------------------------------------- encodings

/** rubrist-canonical-json/v1: sorted keys (UTF-16 code units), JSON.stringify primitives. */
export function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort(compareCodeUnits);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new Error(`cannot encode ${typeof value}`);
}

/** governed-content-json/v1: as above, with numbers in exponent-free decimal form. */
function governedJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return governedNumber(value);
  if (Array.isArray(value)) return `[${value.map(governedJson).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).sort(compareCodeUnits);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${governedJson(value[key])}`).join(",")}}`;
  }
  throw new Error(`cannot encode ${typeof value}`);
}

function governedNumber(value) {
  if (!Number.isFinite(value)) throw new Error("non-finite number");
  const text = JSON.stringify(value);
  const match = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);
  if (!match) return text;
  const [, sign, integer, fraction = "", exponent] = match;
  const digits = integer + fraction;
  const point = integer.length + Number(exponent);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

const sha256 = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const digestOf = (value) => sha256(Buffer.from(canonicalJson(value), "utf8"));
const governedDigest = (kind, content) => sha256(Buffer.from(governedJson({ content, kind }), "utf8"));

function decodeBits(bits) {
  if (!/^[0-9a-f]{16}$/.test(bits)) throw new Error(`invalid binary64 bits ${bits}`);
  return Buffer.from(bits, "hex").readDoubleBE(0);
}

function encodeBits(value) {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(value, 0);
  return bytes.toString("hex");
}

/** Wilson score v1, in the exact binary64 operation order the contract pins. */
export function wilsonBits(x, n) {
  const zSquared = WILSON_Z * WILSON_Z;
  const adjustedDenominator = n + zSquared;
  const centerNumerator = x + (zSquared / 2);
  const remaining = n - x;
  const product = x * remaining;
  const scaledProduct = product / n;
  const correction = zSquared / 4;
  const radicand = scaledProduct + correction;
  const root = Math.sqrt(radicand);
  const marginNumerator = WILSON_Z * root;
  const lowerRaw = (centerNumerator - marginNumerator) / adjustedDenominator;
  const upperRaw = (centerNumerator + marginNumerator) / adjustedDenominator;
  const lower = x === 0 ? 0 : Math.max(0, lowerRaw);
  const upper = x === n ? 1 : Math.min(1, upperRaw);
  return { lowerBinary64: encodeBits(lower), upperBinary64: encodeBits(upper) };
}

// ------------------------------------------------------------------ checks

class Checks {
  constructor() { this.results = []; }
  check(section, label, ok, detail) {
    this.results.push({ section, label, ok: Boolean(ok), ...(ok || detail === undefined ? {} : { detail }) });
    return Boolean(ok);
  }
  attempt(section, label, fn) {
    try {
      const value = fn();
      this.check(section, label, true);
      return value;
    } catch (error) {
      this.check(section, label, false, error instanceof Error ? error.message : String(error));
      return undefined;
    }
  }
  get ok() { return this.results.every((result) => result.ok); }
}

const sameJson = (left, right) => canonicalJson(left) === canonicalJson(right);

function rate(numerator, denominator) {
  return denominator === 0
    ? { state: "undefined", numerator: 0, denominator: 0, undefinedReason: "zero_denominator", interval: null }
    : { state: "defined", numerator, denominator, interval: { method: "wilson-score/v1", confidenceBasisPoints: 9500, ...wilsonBits(numerator, denominator) } };
}

/** The metrics binary-calibration-v1 derives from one trial's counts. */
export function expectedMetrics(trial, support, positiveClass) {
  const m = trial.confusionMatrix;
  const truePositive = positiveClass === "pass" ? m.truthPassEvaluatorPass : m.truthFailEvaluatorFail;
  const falsePositive = positiveClass === "pass" ? m.truthFailEvaluatorPass : m.truthPassEvaluatorFail;
  const falseNegative = positiveClass === "pass" ? m.truthPassEvaluatorFail : m.truthFailEvaluatorPass;
  const positiveSupport = positiveClass === "pass" ? support.pass : support.fail;
  const f1Numerator = 2 * truePositive;
  const f1Denominator = f1Numerator + falsePositive + falseNegative;
  const f1 = positiveSupport === 0
    ? { state: "undefined", numerator: f1Numerator, denominator: f1Denominator, undefinedReason: "no_positive_truth_support" }
    : f1Denominator === 0
      ? { state: "undefined", numerator: f1Numerator, denominator: f1Denominator, undefinedReason: "zero_denominator" }
      : { state: "defined", numerator: f1Numerator, denominator: f1Denominator };
  const classified = m.truthPassEvaluatorPass + m.truthPassEvaluatorFail + m.truthFailEvaluatorPass + m.truthFailEvaluatorFail;
  return {
    accuracy: rate(m.truthPassEvaluatorPass + m.truthFailEvaluatorFail, classified),
    truthPassRecall: rate(m.truthPassEvaluatorPass, m.truthPassEvaluatorPass + m.truthPassEvaluatorFail),
    truthFailRecall: rate(m.truthFailEvaluatorFail, m.truthFailEvaluatorPass + m.truthFailEvaluatorFail),
    positiveClassPrecision: rate(truePositive, truePositive + falsePositive),
    positiveClassRecall: rate(truePositive, truePositive + falseNegative),
    positiveClassF1: f1,
    classifiedCoverage: {
      overall: rate(trial.outcomes.classified, trial.outcomes.planned),
      truthPass: rate(trial.outcomes.byTruth.pass.classified, support.pass),
      truthFail: rate(trial.outcomes.byTruth.fail.classified, support.fail)
    }
  };
}

/** Verifies a calibration artifact's own arithmetic (binary-calibration-v1). */
export function verifyCalibrationArtifact(checks, artifact) {
  const S = "calibration";
  const { evidenceDigest, ...withoutDigest } = artifact;
  checks.check(S, "contract is rubrist/binary-calibration/v1", artifact.contract === "rubrist/binary-calibration/v1");
  checks.check(S, "evidenceDigest recomputes", digestOf(withoutDigest) === evidenceDigest);
  const identity = artifact.evaluator?.identity;
  checks.check(S, "requestedBindingDigest recomputes from the artifact's binding", digestOf(identity?.executionBinding) === artifact.evaluator?.requestedBindingDigest);
  checks.check(S, "skillDigest recomputes from the artifact's identity", digestOf(identity) === artifact.evaluator?.skillDigest);
  const support = artifact.truthSupport;
  checks.check(S, "truth support adds up to the sealed revision's item count", support.pass + support.fail === support.total && support.total === artifact.truth.itemCount);
  checks.check(S, "one trial per planned trial", artifact.trials.length === artifact.trialPlan.trialsPerItem);
  let allComplete = true;
  artifact.trials.forEach((trial, index) => {
    const label = `trial ${index}`;
    const o = trial.outcomes;
    const m = trial.confusionMatrix;
    const pass = o.byTruth.pass;
    const fail = o.byTruth.fail;
    checks.check(S, `${label}: index is contiguous`, trial.trialIndex === index);
    checks.check(S, `${label}: every planned item has exactly one outcome`, o.classified + o.abstained + o.errored + o.notAttempted === o.planned && o.planned === support.total);
    checks.check(S, `${label}: outcomes split by human truth conserve support`,
      pass.classified + pass.abstained + pass.errored + pass.notAttempted === support.pass &&
      fail.classified + fail.abstained + fail.errored + fail.notAttempted === support.fail &&
      pass.classified + fail.classified === o.classified && pass.abstained + fail.abstained === o.abstained &&
      pass.errored + fail.errored === o.errored && pass.notAttempted + fail.notAttempted === o.notAttempted);
    checks.check(S, `${label}: confusion matrix covers exactly the classified items`,
      m.truthPassEvaluatorPass + m.truthPassEvaluatorFail === pass.classified &&
      m.truthFailEvaluatorPass + m.truthFailEvaluatorFail === fail.classified);
    checks.check(S, `${label}: error directions read from the matrix`, trial.errorDirections.falsePass === m.truthFailEvaluatorPass && trial.errorDirections.falseFail === m.truthPassEvaluatorFail);
    checks.check(S, `${label}: error codes sum to errored`, o.errors.reduce((sum, entry) => sum + entry.count, 0) === o.errored);
    checks.check(S, `${label}: provider observations sum to planned`, trial.providerIdentityGroups.reduce((sum, group) => sum + group.observationCount, 0) === o.planned);
    const unknown = o.errors.filter((entry) => entry.code === "outcome_unknown").reduce((sum, entry) => sum + entry.count, 0);
    checks.check(S, `${label}: provider calls cover every usable output`, o.providerCalls >= o.classified + o.abstained + unknown);
    checks.check(S, `${label}: every metric and Wilson bound recomputes`, sameJson(trial.metrics, expectedMetrics(trial, support, artifact.positiveClass)));
    const complete = o.classified + o.abstained === o.planned && o.errored === 0 && o.notAttempted === 0;
    checks.check(S, `${label}: status matches its outcomes`, trial.status === (complete ? "complete" : "incomplete"));
    allComplete &&= complete;
  });
  const completion = artifact.exposure?.completion;
  const complete = allComplete && completion?.state === "protected" && completion?.eligibility?.result === "eligible" && completion.eligibility.reasons.length === 0;
  checks.check(S, "artifact status matches its trials and exposure", artifact.status === (complete ? "complete" : "incomplete") && (artifact.incompleteReasons.length === 0) === complete);

  const binding = identity?.executionBinding ?? {};
  checks.check(S, "provider identity groups are honest about what was observed", artifact.trials.every((trial) => {
    const keys = trial.providerIdentityGroups.map((group) => {
      const derived = group.observedVersion !== null ? "observed_version"
        : group.systemFingerprint !== null ? "observed_fingerprint"
          : group.observedModel !== null ? "observed_model" : "requested_only";
      const needsModel = derived === "observed_version" || derived === "observed_fingerprint";
      const upstreamAllowed = group.upstreamProvider === null || binding.provider === "openrouter";
      if (group.provider !== binding.provider || group.identityStrength !== derived ||
          (needsModel && group.observedModel === null) || !upstreamAllowed || group.observationCount < 1) return null;
      return canonicalJson({
        provider: group.provider, observedModel: group.observedModel, observedVersion: group.observedVersion,
        systemFingerprint: group.systemFingerprint, upstreamProvider: group.upstreamProvider, identityStrength: group.identityStrength
      });
    });
    return keys.every((key, index) => key !== null && (index === 0 || compareCodeUnits(keys[index - 1], key) < 0));
  }));
  if (binding.verdictProtocol === "typed-question/v1") {
    checks.check(S, "a typed-question evaluator never abstains", artifact.trials.every((trial) => trial.outcomes.abstained === 0));
  }
  const times = [artifact.exposure?.authorization?.recordedAt, artifact.startedAt, artifact.completedAt, completion?.recordedAt, artifact.createdAt];
  checks.check(S, "timestamps are exact UTC milliseconds, in lifecycle order", times.every(isExactInstant) &&
    times.every((time, index) => index === 0 || times[index - 1] <= time));
  const truth = artifact.truth ?? {};
  checks.check(S, "a representativeness claim and its ineligible reasons exclude each other", truth.representativeOfPopulationId !== null
    ? truth.representativeIneligibleReasons.length === 0
    : truth.representativeIneligibleReasons.length > 0);
  checks.check(S, "no number is negative zero", !hasNegativeZero(artifact));
  const lineage = artifact.lineage ?? {};
  checks.check(S, "correction lineage is consistent with the artifact revision", lineage.artifactRevision === 1
    ? lineage.predecessorArtifactId === null && lineage.correctionReason === null
    : lineage.artifactRevision > 1 && typeof lineage.predecessorArtifactId === "string" && typeof lineage.correctionReason === "string" && lineage.correctionReason.trim() !== "");
}

function hasNegativeZero(value) {
  if (typeof value === "number") return Object.is(value, -0);
  if (value && typeof value === "object") return Object.values(value).some(hasNegativeZero);
  return false;
}

function isExactInstant(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
}

function percent(bits) {
  return `${(decodeBits(bits) * 100).toFixed(1)}%`;
}

/** The limitations a pack must state (contract section "Derived limitations"). */
export function expectedLimitations(artifact, executionBinding, admissibility) {
  const limitations = [
    { code: "admissibility_point_in_time", statement: "Calibration admissibility was read when this pack was exported. A later revocation is visible in Rubrist, not in this file." },
    { code: "binary_only", statement: "This evidence covers a binary pass/fail evaluator. Scored and categorical evaluators are not calibrated by this pack." }
  ];
  const first = artifact.trials[0];
  if (first) {
    const accuracy = first.metrics.accuracy;
    const support = artifact.truthSupport;
    const prefix = `The sealed validation set has ${support.total} items (${support.pass} human pass, ${support.fail} human fail).`;
    limitations.push({
      code: "sample_size",
      statement: accuracy.state === "defined" && accuracy.interval
        ? `${prefix} Accuracy on trial 0 is ${accuracy.numerator}/${accuracy.denominator}, with a 95% Wilson interval of ${percent(accuracy.interval.lowerBinary64)} to ${percent(accuracy.interval.upperBinary64)}.`
        : `${prefix} Accuracy on trial 0 is undefined because no item was classified.`
    });
  }
  if (artifact.trialPlan.kind === "single") {
    limitations.push({ code: "single_trial", statement: "Each sealed item was judged once. Run-to-run variation of the evaluator is not measured." });
  }
  if (artifact.status === "incomplete") {
    limitations.push({ code: "incomplete_calibration", statement: `The calibration is incomplete (${artifact.incompleteReasons.join(", ")}). Missing outcomes are not counted as pass or fail.` });
  }
  const abstained = artifact.trials.reduce((sum, trial) => sum + trial.outcomes.abstained, 0);
  if (abstained > 0) {
    limitations.push({ code: "abstentions", statement: `The evaluator abstained on ${abstained} observation(s). Abstentions lower coverage and are excluded from the confusion matrix.` });
  }
  if (executionBinding?.endpoint?.kind !== "managed") {
    limitations.push({ code: "non_managed_endpoint", statement: "The judge ran on a custom endpoint, not a managed provider API. Its identity is the endpoint the owner configured; this pack names it only by digest." });
  }
  if (admissibility !== "admissible") {
    limitations.push({ code: "not_admissible_at_export", statement: `Calibration admissibility was ${admissibility} at export.` });
  }
  return limitations.sort((left, right) => compareCodeUnits(left.code, right.code));
}

/** Verifies pack bytes. Returns { ok, results, pack, artifact }. Never throws on bad input. */
export function verifyEvidencePackBytes(bytes) {
  const checks = new Checks();
  const E = "encoding";
  const text = checks.attempt(E, "file is UTF-8 without a byte-order mark", () => {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) throw new Error("starts with a BOM");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  });
  const pack = text === undefined ? undefined : checks.attempt(E, "file is JSON", () => JSON.parse(text));
  if (!pack || typeof pack !== "object") return { ok: false, results: checks.results };
  checks.check(E, "file is exact canonical JSON", canonicalJson(pack) === text);
  checks.check(E, `contract is ${PACK_CONTRACT}`, pack.contract === PACK_CONTRACT);
  checks.check(E, `canonicalization is ${CANONICALIZATION}`, pack.canonicalizationVersion === CANONICALIZATION);
  const { packDigest, ...content } = pack;
  checks.check(E, "packDigest recomputes", digestOf(content) === packDigest);

  const inner = checks.attempt("structure", "pack has every required section", () => {
    for (const key of ["criterion", "evaluator", "lifecycle", "regression", "calibration", "limitations"]) {
      if (!pack[key] || typeof pack[key] !== "object") throw new Error(`missing ${key}`);
    }
    for (const key of ["artifact", "currentEvent"]) {
      if (!pack.lifecycle[key] || typeof pack.lifecycle[key] !== "object") throw new Error(`missing lifecycle.${key}`);
    }
    if (!Array.isArray(pack.limitations)) throw new Error("limitations is not a list");
    return true;
  });
  if (!inner) return { ok: false, results: checks.results, pack };
  // The format is closed: a field the contract does not name (a verdict, a
  // threshold, an endpoint URL) fails here even with every digest recomputed.
  checks.attempt("structure", "every section has exactly the contract's fields", () => {
    const sections = [
      ["pack", pack, PACK_KEYS],
      ["producer", pack.producer, ["name", "version"]],
      ["criterion", pack.criterion, ["criterionDigest", "criterionId", "criterionVersionId", "definition", "name"]],
      ["evaluator", pack.evaluator, ["definition", "definitionDigest", "executionBinding", "requestedBindingDigest", "skillDigest", "skillId", "skillVersionId"]],
      ["lifecycle", pack.lifecycle, ["admissibilityAtExport", "artifact", "currentEvent", "implicitDenialReasonsAtExport", "implicitExecutionAllowedAtExport"]],
      ["lifecycle.artifact", pack.lifecycle.artifact, LIFECYCLE_KEYS],
      ["lifecycle.currentEvent", pack.lifecycle.currentEvent, EVENT_KEYS],
      ["lifecycle.currentEvent.activationEvidence", pack.lifecycle.currentEvent.activationEvidence, ["calibrationArtifactDigest", "calibrationArtifactId", "calibrationEvidenceDigest", "regressionDatasetRevisionId", "regressionRunId"]],
      ["regression", pack.regression, ["compared", "createdAt", "datasetRevisionId", "flipped", "improved", "regressed", "runId", "status"]],
      ["calibration", pack.calibration, ["artifactDigest", "artifactId", "canonicalBytesBase64", "evidenceDigest", "statusAtExport"]],
      ["calibration.statusAtExport", pack.calibration.statusAtExport, ["artifactId", "artifactStatus", "calibrationRunId", "contract", "currentAdmissibility", "evaluatedAt", "reasons", "schemaVersion"]],
      ...pack.limitations.map((entry, index) => [`limitations[${index}]`, entry, ["code", "statement"]])
    ];
    for (const [name, value, keys] of sections) {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} is not an object`);
      const actual = Object.keys(value).sort(compareCodeUnits);
      if (canonicalJson(actual) !== canonicalJson([...keys].sort(compareCodeUnits))) throw new Error(`${name} has fields ${actual.join(", ")}`);
    }
  });

  try {
    return verifySections(checks, pack);
  } catch (error) {
    checks.check("structure", "verifier could read every section", false, error?.message ?? String(error));
    return { ok: false, results: checks.results, pack };
  }
}

function verifySections(checks, pack) {
  const C = "criterion";
  const criterion = pack.criterion;
  checks.check(C, "criterionDigest recomputes from the criterion text", digestOf({
    criterionId: criterion.criterionId,
    criterionVersionId: criterion.criterionVersionId,
    criterionName: criterion.name,
    criterionDefinition: criterion.definition
  }) === criterion.criterionDigest);

  const V = "evaluator";
  const evaluator = pack.evaluator;
  checks.check(V, "definitionDigest recomputes from the rubric, prompt, and output contract", digestOf(evaluator.definition) === evaluator.definitionDigest);
  checks.check(V, "requestedBindingDigest recomputes from the execution binding", digestOf(evaluator.executionBinding) === evaluator.requestedBindingDigest);
  checks.check(V, "skillDigest recomputes from the evaluator identity", digestOf({ basis: IDENTITY_BASIS, definitionDigest: evaluator.definitionDigest, executionBinding: evaluator.executionBinding }) === evaluator.skillDigest);

  const K = "calibration";
  const calibration = pack.calibration;
  const artifactBytes = checks.attempt(K, "embedded artifact decodes from base64", () => {
    const decoded = Buffer.from(calibration.canonicalBytesBase64, "base64");
    if (decoded.toString("base64") !== calibration.canonicalBytesBase64) throw new Error("not canonical base64");
    return decoded;
  });
  let artifact;
  if (artifactBytes) {
    checks.check(K, "artifactDigest matches the embedded bytes", sha256(artifactBytes) === calibration.artifactDigest);
    const artifactText = checks.attempt(K, "embedded artifact is UTF-8", () => new TextDecoder("utf-8", { fatal: true }).decode(artifactBytes));
    artifact = artifactText === undefined ? undefined : checks.attempt(K, "embedded artifact is JSON", () => JSON.parse(artifactText));
    if (artifact) {
      checks.check(K, "embedded artifact is exact canonical JSON", canonicalJson(artifact) === artifactText);
      checks.check(K, "artifact ID and evidence digest match the pack", artifact.artifactId === calibration.artifactId && artifact.evidenceDigest === calibration.evidenceDigest);
      checks.attempt(K, "artifact arithmetic is well-formed", () => verifyCalibrationArtifact(checks, artifact));
      const status = calibration.statusAtExport;
      checks.check(K, "export-time status names this artifact, its run, and its status", status?.artifactId === artifact.artifactId && status?.calibrationRunId === artifact.calibrationRunId && status?.artifactStatus === artifact.status);
      checks.check(K, "export-time status agrees with the admissibility the pack states", status?.currentAdmissibility === pack.lifecycle.admissibilityAtExport);
    }
  }

  const L = "lifecycle";
  const lifecycle = pack.lifecycle;
  const lc = lifecycle.artifact;
  const event = lifecycle.currentEvent;
  checks.attempt(L, "lifecycle artifact contentDigest recomputes", () => {
    const { contentDigest, createdAt: _createdAt, ...rest } = lc;
    if (governedDigest("evaluator-lifecycle/v1", rest) !== contentDigest) throw new Error("mismatch");
  });
  checks.attempt(L, "current lifecycle event contentDigest recomputes", () => {
    const { contentDigest, occurredAt: _occurredAt, ...rest } = event;
    if (governedDigest("evaluator-lifecycle-event/v1", rest) !== contentDigest) throw new Error("mismatch");
  });
  checks.check(L, "current event is an activation of this lifecycle", event.transition === "activated" && event.state === "active" && event.lifecycleId === lc.id && event.skillVersionId === lc.skillVersionId);
  const activation = event.activationEvidence;
  checks.check(L, "activation names the embedded calibration artifact", activation?.calibrationArtifactId === calibration.artifactId && activation?.calibrationArtifactDigest === calibration.artifactDigest && activation?.calibrationEvidenceDigest === calibration.evidenceDigest);
  checks.check(L, "activation names the regression run on the lifecycle's regression revision", activation?.regressionRunId === pack.regression.runId && activation?.regressionDatasetRevisionId === lc.regressionDatasetRevisionId && pack.regression.datasetRevisionId === lc.regressionDatasetRevisionId);
  checks.check(L, "regression run passed every item with no regression", pack.regression.status === "passed" && pack.regression.regressed === 0 && pack.regression.compared === lc.regressionItemCount);
  checks.check(L, "lifecycle names this criterion and evaluator version", lc.criterionId === criterion.criterionId && lc.criterionVersionId === criterion.criterionVersionId && lc.skillVersionId === evaluator.skillVersionId && lc.skillId === evaluator.skillId && lc.projectId === pack.projectId);
  checks.check(L, "current event belongs to this project and criterion", event.projectId === pack.projectId && event.criterionId === criterion.criterionId);
  const admissibility = lifecycle.admissibilityAtExport;
  const expectedReasons = admissibility === "revoked" ? ["calibration_revoked"] : admissibility === "unknown" ? ["calibration_status_unknown"] : [];
  checks.check(L, "implicit execution at export follows from the activation and admissibility", ["admissible", "revoked", "unknown"].includes(admissibility) &&
    lifecycle.implicitExecutionAllowedAtExport === (admissibility === "admissible") && sameJson(lifecycle.implicitDenialReasonsAtExport, expectedReasons));

  const X = "cross-reference";
  if (artifact) {
    checks.check(X, "calibration measured this criterion version", artifact.criterion?.criterionId === criterion.criterionId && artifact.criterion?.criterionVersionId === criterion.criterionVersionId && artifact.criterion?.criterionDigest === criterion.criterionDigest);
    checks.check(X, "calibration measured this exact evaluator", artifact.evaluator?.skillId === evaluator.skillId && artifact.evaluator?.skillVersionId === evaluator.skillVersionId &&
      artifact.evaluator?.identity?.definitionDigest === evaluator.definitionDigest && sameJson(artifact.evaluator?.identity?.executionBinding, evaluator.executionBinding) &&
      artifact.evaluator?.skillDigest === evaluator.skillDigest && artifact.evaluator?.requestedBindingDigest === evaluator.requestedBindingDigest);
    checks.check(X, "calibration truth is a sealed, governed-blind revision", artifact.truth?.role === "sealed_validation" && artifact.truth?.provenanceLevel === "governed_blind");
    checks.check(X, "sealed truth differs from the development truth the evaluator was built on", artifact.truth?.revisionDigest !== lc.truthRevisionDigest && artifact.truth?.datasetRevisionId !== lc.truthDatasetRevisionId);
    checks.check(X, "calibration belongs to this project", artifact.projectId === pack.projectId);
    checks.check("limitations", "limitations are exactly the ones the evidence implies", sameJson(pack.limitations, expectedLimitations(artifact, evaluator.executionBinding, lifecycle.admissibilityAtExport)));
  }
  return { ok: checks.ok, results: checks.results, pack, artifact };
}

// ------------------------------------------------------------------ report

function fraction(metric) {
  if (!metric || metric.state !== "defined") return "undefined";
  const interval = metric.interval ? ` (95% Wilson ${percent(metric.interval.lowerBinary64)}–${percent(metric.interval.upperBinary64)})` : "";
  return `${metric.numerator}/${metric.denominator} = ${((metric.numerator / metric.denominator) * 100).toFixed(1)}%${interval}`;
}

export function renderReport(result) {
  const lines = [];
  const pack = result.pack;
  const artifact = result.artifact;
  lines.push(result.ok ? "VERIFIED: every check passed." : "NOT VERIFIED: at least one check failed.");
  lines.push("");
  if (pack?.criterion && pack?.evaluator) {
    const binding = pack.evaluator.executionBinding ?? {};
    lines.push(`Criterion: ${pack.criterion.name}`);
    lines.push(`  ${pack.criterion.definition}`);
    lines.push(`Evaluator version: ${pack.evaluator.skillVersionId} (${binding.provider ?? "?"} / ${binding.modelId ?? "?"}, ${binding.endpoint?.kind ?? "?"} endpoint)`);
    lines.push(`Lifecycle: ${pack.lifecycle?.currentEvent?.state ?? "?"}; admissibility at export: ${pack.lifecycle?.admissibilityAtExport ?? "?"}`);
    lines.push(`Exported: ${pack.createdAt} by Rubrist ${pack.producer?.version ?? "?"}`);
  }
  if (artifact?.trials?.[0]) {
    const trial = artifact.trials[0];
    const m = trial.confusionMatrix;
    lines.push("");
    lines.push(`Sealed validation: ${artifact.truthSupport.total} items judged blind by independent reviewers (${artifact.truthSupport.pass} pass, ${artifact.truthSupport.fail} fail)`);
    lines.push(`  Evaluator vs. human truth (trial 0):  human pass → evaluator pass ${m.truthPassEvaluatorPass}, fail ${m.truthPassEvaluatorFail}`);
    lines.push(`                                         human fail → evaluator pass ${m.truthFailEvaluatorPass}, fail ${m.truthFailEvaluatorFail}`);
    lines.push(`  Accuracy:            ${fraction(trial.metrics.accuracy)}`);
    lines.push(`  Catches human fails: ${fraction(trial.metrics.truthFailRecall)}`);
    lines.push(`  Passes human passes: ${fraction(trial.metrics.truthPassRecall)}`);
    lines.push(`  Coverage:            ${fraction(trial.metrics.classifiedCoverage.overall)} classified; abstained ${trial.outcomes.abstained}, errored ${trial.outcomes.errored}`);
    lines.push(`  Regression run:      ${pack.regression.status}, ${pack.regression.compared} compared, ${pack.regression.regressed} regressed`);
  }
  if (pack?.limitations?.length) {
    lines.push("");
    lines.push("Limitations stated by the pack:");
    for (const limitation of pack.limitations) lines.push(`  - ${limitation.statement}`);
  }
  lines.push("");
  lines.push("Checks:");
  for (const entry of result.results) {
    lines.push(`  ${entry.ok ? "ok  " : "FAIL"} [${entry.section}] ${entry.label}${entry.detail ? ` — ${entry.detail}` : ""}`);
  }
  lines.push("");
  lines.push("What this verification does not establish:");
  lines.push("  - Origin: v1 packs are unsigned. This catches corruption, careless edits, and contradictions, but someone who edits");
  lines.push("    the pack and recomputes every digest can still make it verify, and it cannot show which deployment produced it.");
  lines.push("  - Reviewer competence, or that the sealed sample represents production traffic.");
  lines.push("  - Anything about release readiness: the pack is policy-free and sets no threshold.");
  return lines.join("\n");
}

async function main(argv) {
  const path = argv.find((argument) => !argument.startsWith("--"));
  if (!path) {
    process.stderr.write("usage: node verify.mjs <pack.json> [--json]\n");
    return 2;
  }
  const result = verifyEvidencePackBytes(readFileSync(path));
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ ok: result.ok, results: result.results }, null, 2)}\n`);
  } else {
    process.stdout.write(`${renderReport(result)}\n`);
  }
  return result.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
