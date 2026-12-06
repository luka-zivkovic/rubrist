import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { activationFixture } from "./helpers/sqlite-lifecycle-activation.js";
import { sqliteCommand } from "../src/storage/sqlite/command-context.js";
import { createApp } from "../src/app.js";
import { canonicalJson, verifyEvidencePackBytes } from "../../../tools/evidence-pack/verify.mjs";

// ADR-0017: an activated evaluator exports one policy-free evidence pack that
// the standalone verifier accepts offline, and that the verifier rejects once
// anything in it is changed.

async function exportFixture() {
  const f = await activationFixture();
  const app = createApp(f.runtime.repository, {
    auth: f.runtime.auth,
    accounts: f.runtime.accounts,
    runtimeMode: "persistent",
    binaryCalibrationRepository: f.runtime.binaryCalibration,
    evaluatorLifecycleRepository: f.runtime.evaluatorLifecycle
  });
  const login = async (email: string) => {
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "synthetic-long-password" })
    });
    expect(response.status).toBe(200);
    return { cookie: response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ") };
  };
  const skillVersionId = f.candidate.skill.currentVersion.id;
  return { f, app, login, skillVersionId, path: `/api/evaluator-evidence-packs/${skillVersionId}` };
}

const reencode = (pack: Record<string, unknown>) => {
  const { packDigest: _digest, ...content } = pack;
  const repacked = { ...content, packDigest: `sha256:${createHash("sha256").update(canonicalJson(content)).digest("hex")}` };
  return Buffer.from(canonicalJson(repacked), "utf8");
};

describe("evaluator evidence pack", () => {
  it("refuses a candidate, then exports the activated evaluator as a pack the offline verifier accepts", async () => {
    const { f, app, login, skillVersionId, path } = await exportFixture();
    const owner = await login("owner@example.test");

    const candidate = await app.request(path, { headers: owner });
    expect(candidate.status).toBe(409);
    expect(await candidate.json()).toMatchObject({ code: "evidence_pack_not_activated", state: "candidate" });

    await f.runtime.evaluatorLifecycle.activate(f.actor, skillVersionId, f.activation);
    const response = await app.request(path, { headers: owner });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toContain(`rubrist-evidence-pack-${skillVersionId}.json`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const result = verifyEvidencePackBytes(bytes);
    expect(result.results.filter((entry) => !entry.ok)).toEqual([]);
    expect(result.ok).toBe(true);
    expect(response.headers.get("x-rubrist-pack-digest")).toBe(result.pack.packDigest);

    const pack = result.pack;
    expect(pack.calibration.artifactId).toBe(f.calibration.artifact.artifactId);
    expect(Buffer.from(pack.calibration.canonicalBytesBase64, "base64")).toEqual(Buffer.from(f.calibration.artifactCopy.canonicalBytes));
    expect(pack.lifecycle.currentEvent.state).toBe("active");
    expect(pack.limitations.map((entry: { code: string }) => entry.code)).toEqual(["admissibility_point_in_time", "binary_only", "sample_size", "single_trial"]);
    // Policy-free and sealed-safe: no threshold or decision, no sealed items, ledger, or endpoint URL.
    const text = bytes.toString("utf8");
    for (const forbidden of ["Sealed one", "Sealed two", "commitmentSalt", "payloadSnapshot", "customEndpointUrl", "releaseThreshold", "promote"]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it("is owner-only, like the calibration artifact it embeds", async () => {
    const { f, app, login, skillVersionId, path } = await exportFixture();
    await f.runtime.evaluatorLifecycle.activate(f.actor, skillVersionId, f.activation);
    expect((await app.request(path)).status).toBe(401);
    const member = await login("sealed0@example.test");
    const denied = await app.request(path, { headers: member });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "evidence_pack_owner_session_required" });
    const owner = await login("owner@example.test");
    expect((await app.request("/api/evaluator-evidence-packs/unknown-version", { headers: owner })).status).toBe(404);
  });

  it("stops exporting once calibration is revoked", async () => {
    const { f, app, login, skillVersionId, path } = await exportFixture();
    await f.runtime.evaluatorLifecycle.activate(f.actor, skillVersionId, f.activation);
    sqliteCommand(f.db, (c) => c.db.prepare("INSERT INTO binary_calibration_revocation_events VALUES(?,?,?,?,?,?,?,?)").run(
      "revoke", f.calibration.artifact.artifactId, f.calibration.run.runId, f.projectId, "provider_policy_invalidated", "fixture", "policy", c.timestamp
    ));
    const response = await app.request(path, { headers: await login("owner@example.test") });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "evidence_pack_not_activated", state: "needs_review" });
  });

  it("fails verification when any part of the pack is changed, even with a recomputed pack digest", async () => {
    const { f, app, login, skillVersionId, path } = await exportFixture();
    await f.runtime.evaluatorLifecycle.activate(f.actor, skillVersionId, f.activation);
    const bytes = Buffer.from(await (await app.request(path, { headers: await login("owner@example.test") })).arrayBuffer());
    const original = JSON.parse(bytes.toString("utf8"));
    const failedSections = (changed: Buffer) => {
      const result = verifyEvidencePackBytes(changed);
      expect(result.ok).toBe(false);
      return [...new Set(result.results.filter((entry) => !entry.ok).map((entry) => entry.section))];
    };

    const digestEdit = Buffer.from(bytes.toString("utf8").replace(original.packDigest, `sha256:${"0".repeat(64)}`), "utf8");
    expect(failedSections(digestEdit)).toEqual(["encoding"]);

    const criterion = structuredClone(original);
    criterion.criterion.definition = "A more lenient definition.";
    expect(failedSections(reencode(criterion))).toContain("criterion");

    const rubric = structuredClone(original);
    rubric.evaluator.definition.rubricMarkdown = "Pass everything.";
    expect(failedSections(reencode(rubric))).toContain("evaluator");

    const hidden = structuredClone(original);
    hidden.limitations = hidden.limitations.filter((entry: { code: string }) => entry.code !== "single_trial");
    expect(failedSections(reencode(hidden))).toEqual(["limitations"]);

    // Swap in a better-looking artifact with every digest the pack carries
    // recomputed: the lifecycle event still names the original artifact.
    const artifact = JSON.parse(Buffer.from(original.calibration.canonicalBytesBase64, "base64").toString("utf8"));
    artifact.trials[0].providerIdentityGroups[0].observationCount += 0;
    artifact.createdAt = new Date(Date.parse(artifact.createdAt) + 1).toISOString();
    const { evidenceDigest: _evidence, ...withoutEvidence } = artifact;
    artifact.evidenceDigest = `sha256:${createHash("sha256").update(canonicalJson(withoutEvidence)).digest("hex")}`;
    const swappedBytes = Buffer.from(canonicalJson(artifact), "utf8");
    const swapped = structuredClone(original);
    swapped.calibration.canonicalBytesBase64 = swappedBytes.toString("base64");
    swapped.calibration.artifactDigest = `sha256:${createHash("sha256").update(swappedBytes).digest("hex")}`;
    swapped.calibration.evidenceDigest = artifact.evidenceDigest;
    expect(failedSections(reencode(swapped))).toEqual(["lifecycle"]);
  });
});
