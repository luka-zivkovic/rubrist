import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { canonicalJson, verifyCalibrationArtifact, verifyEvidencePackBytes, wilsonBits } from "./verify.mjs";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

function collect(artifact) {
  const results = [];
  verifyCalibrationArtifact({ check: (section, label, ok, detail) => { results.push({ section, label, ok, detail }); return ok; } }, artifact);
  return results;
}

for (const name of ["complete", "incomplete", "repeated", "typed-question"]) {
  test(`accepts the calibration contract's ${name} fixture`, () => {
    const artifact = fixture(`binary-calibration-v1.${name}.json`);
    const failed = collect(artifact).filter((result) => !result.ok);
    assert.deepEqual(failed, []);
  });
}

test("rejects a calibration artifact whose confusion matrix was edited", () => {
  const artifact = fixture("binary-calibration-v1.complete.json");
  artifact.trials[0].confusionMatrix.truthPassEvaluatorPass += 1;
  assert.ok(collect(artifact).some((result) => !result.ok));
});

test("rejects a calibration artifact whose interval was widened", () => {
  const artifact = fixture("binary-calibration-v1.complete.json");
  artifact.trials[0].metrics.accuracy.interval.lowerBinary64 = "0000000000000000";
  assert.ok(collect(artifact).some((result) => !result.ok && /metric/.test(result.label)));
});

test("recomputes every Wilson bound the calibration fixtures carry", () => {
  let compared = 0;
  const visit = (value) => {
    if (!value || typeof value !== "object") return;
    if (value.state === "defined" && value.interval && value.denominator > 0) {
      assert.deepEqual(
        { lowerBinary64: value.interval.lowerBinary64, upperBinary64: value.interval.upperBinary64 },
        wilsonBits(value.numerator, value.denominator)
      );
      compared += 1;
    }
    for (const entry of Object.values(value)) visit(entry);
  };
  for (const name of ["complete", "incomplete", "repeated", "typed-question"]) visit(fixture(`binary-calibration-v1.${name}.json`));
  assert.ok(compared > 10);
});

// The calibration contract's conformance corpus. Expected-identity swaps are
// out of scope: they compare against identities a consumer already expected,
// which a pack verifier checks through its cross-references instead.
const pointer = (doc, path) => {
  const segments = path.split("/").slice(1).map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  const key = segments.pop();
  let parent = doc;
  for (const segment of segments) parent = parent[segment];
  return { parent, key };
};

function mutate(artifact, mutation) {
  if (mutation.op === "recompute-evidence-digest") {
    const { evidenceDigest: _digest, ...rest } = artifact;
    artifact.evidenceDigest = `sha256:${createHash("sha256").update(canonicalJson(rest)).digest("hex")}`;
    return;
  }
  if (mutation.op === "reverse") {
    const { parent, key } = pointer(artifact, mutation.path);
    parent[key].reverse();
    return;
  }
  if (mutation.op === "copy") {
    const source = pointer(artifact, mutation.from);
    const target = pointer(artifact, mutation.path);
    target.parent[target.key] = structuredClone(source.parent[source.key]);
    return;
  }
  const { parent, key } = pointer(artifact, mutation.path);
  if (mutation.op === "remove") {
    if (Array.isArray(parent)) parent.splice(Number(key), 1);
    else delete parent[key];
  } else if (Array.isArray(parent)) {
    if (mutation.op === "add") parent.splice(Number(key), 0, mutation.value);
    else parent[Number(key)] = mutation.value;
  } else {
    parent[key] = mutation.value;
  }
}

const corpus = fixture("binary-calibration-v1.conformance.json");
for (const testCase of corpus.cases) {
  if (testCase.semantic === "not-run" || testCase.name.startsWith("expected-identity-")) continue;
  test(`conformance: ${testCase.semantic}s ${testCase.name}`, () => {
    const artifact = fixture(testCase.baseFixture ?? corpus.baseFixture);
    for (const mutation of testCase.mutations) mutate(artifact, mutation);
    const rejected = collect(artifact).filter((result) => !result.ok);
    if (testCase.semantic === "accept") assert.deepEqual(rejected, []);
    else assert.ok(rejected.length > 0, "expected the verifier to reject this artifact");
  });
}

test("refuses bytes that are not a pack, without throwing", () => {
  assert.equal(verifyEvidencePackBytes(Buffer.from("not json")).ok, false);
  assert.equal(verifyEvidencePackBytes(Buffer.from(canonicalJson({ contract: "something-else" }))).ok, false);
  assert.equal(verifyEvidencePackBytes(Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d])).ok, false);
});
