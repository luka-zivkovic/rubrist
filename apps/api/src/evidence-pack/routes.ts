import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono, type Context } from "hono";
import type { RubristRepository } from "../repository.js";
import type { BinaryCalibrationControlRepository } from "../binary-calibration/repository.js";
import type { EvaluatorLifecycleRepository } from "../evaluator-lifecycle/repository.js";
import { BinaryCalibrationRepositoryError } from "../binary-calibration/repository.js";
import { buildEvaluatorEvidencePack, EvidencePackError } from "../lib/evidence-pack.js";

// Evaluator evidence pack export (ADR-0017). Like calibration artifacts, it
// is read only by a project-owner session: the pack embeds the artifact and
// discloses the criterion text, rubric, and prompt. The owner decides whom to
// share it with.

export interface EvidencePackRouteDependencies {
  repository: RubristRepository;
  lifecycle: EvaluatorLifecycleRepository | null;
  calibration: BinaryCalibrationControlRepository | null;
  databaseMode: boolean;
  requestIdentity: (c: Context) => { userId: string | null; projectId: string };
  resolveProjectRole: (input: { projectId: string; userId: string }) => Promise<"owner" | "member" | null>;
  now?: () => Date;
}

type Variables = { evidencePackAccess: { projectId: string; userId: string } };

export function createEvidencePackRouter(dependencies: EvidencePackRouteDependencies) {
  const router = new Hono<{ Variables: Variables }>();

  router.use("*", async (c, next) => {
    c.header("cache-control", "no-store");
    if (!dependencies.databaseMode || !dependencies.lifecycle || !dependencies.calibration) {
      return c.json({
        error: "Evidence packs need a database-backed deployment (SQLite or Postgres); the in-memory demo keeps no governed evidence.",
        code: "evidence_pack_requires_database"
      }, 501);
    }
    const identity = dependencies.requestIdentity(c);
    if (!identity.userId || !identity.projectId) {
      return c.json({ error: "A project-owner session is required to export an evidence pack.", code: "evidence_pack_owner_session_required" }, 403);
    }
    const role = await dependencies.resolveProjectRole({ projectId: identity.projectId, userId: identity.userId });
    if (role !== "owner") {
      return c.json({ error: "A project-owner session is required to export an evidence pack.", code: "evidence_pack_owner_session_required" }, 403);
    }
    c.set("evidencePackAccess", { projectId: identity.projectId, userId: identity.userId });
    await next();
  });

  router.get("/:skillVersionId", async (c) => {
    const access = c.get("evidencePackAccess");
    const skillVersionId = c.req.param("skillVersionId")?.trim() ?? "";
    if (!skillVersionId || skillVersionId.length > 240) {
      return c.json({ error: "Invalid evaluator version id", code: "invalid_evidence_pack_request" }, 400);
    }
    const lifecycle = dependencies.lifecycle!;
    const calibration = dependencies.calibration!;
    const projection = await lifecycle.getLifecycle({ projectId: access.projectId }, skillVersionId);
    if (!projection || projection.lifecycle.projectId !== access.projectId) {
      return c.json({ error: "This evaluator version has no governed lifecycle in this project.", code: "evidence_pack_not_found" }, 404);
    }
    const activation = projection.currentEvent.activationEvidence;
    if (projection.currentEvent.transition !== "activated" || !activation) {
      return c.json({
        error: `This evaluator version is ${projection.currentEvent.state}. Only an activated evaluator has activation evidence to export.`,
        code: "evidence_pack_not_activated",
        state: projection.currentEvent.state
      }, 409);
    }
    const [skillVersion, criterionVersion, regression] = await Promise.all([
      dependencies.repository.getSkillVersion(access.projectId, skillVersionId),
      dependencies.repository.getCriterionVersionForSkillVersion(access.projectId, skillVersionId),
      dependencies.repository.getRegressionRunForVersion(access.projectId, skillVersionId)
    ]);
    if (!skillVersion || !criterionVersion) {
      return c.json({ error: "This evaluator version has no governed lifecycle in this project.", code: "evidence_pack_not_found" }, 404);
    }
    let artifact, status;
    try {
      artifact = await calibration.getArtifact({ projectId: access.projectId }, activation.calibrationArtifactId);
      status = await calibration.getArtifactStatus({ projectId: access.projectId }, activation.calibrationArtifactId);
    } catch (error) {
      if (error instanceof BinaryCalibrationRepositoryError && error.code === "not_found") {
        return c.json({ error: "The calibration artifact named by activation is missing.", code: "evidence_pack_inconsistent" }, 409);
      }
      throw error;
    }
    try {
      const { pack, bytes } = buildEvaluatorEvidencePack({
        createdAt: (dependencies.now?.() ?? new Date()).toISOString(),
        producerVersion: rubristVersion(),
        projection,
        skillVersion,
        criterionVersion,
        regression,
        artifact,
        status
      });
      c.header("content-type", "application/json; charset=utf-8");
      c.header("content-disposition", `attachment; filename="rubrist-evidence-pack-${skillVersionId}.json"`);
      c.header("x-rubrist-pack-digest", pack.packDigest);
      c.header("x-rubrist-canonicalization", "rubrist-canonical-json/v1");
      return c.body(Uint8Array.from(bytes).buffer);
    } catch (error) {
      if (error instanceof EvidencePackError) {
        return c.json({ error: error.message, code: error.code, ...(error.details ?? {}) }, 409);
      }
      throw error;
    }
  });

  return router;
}

let cachedVersion: string | null = null;

/** The deployment's Rubrist version, from the root package.json the image ships. */
export function rubristVersion(): string {
  if (cachedVersion) return cachedVersion;
  let directory = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(directory, "package.json");
    if (existsSync(candidate)) {
      try {
        const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { name?: unknown; version?: unknown };
        if (parsed.name === "rubrist" && typeof parsed.version === "string") {
          cachedVersion = parsed.version;
          return cachedVersion;
        }
      } catch {
        // Keep searching upward.
      }
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  cachedVersion = "unknown";
  return cachedVersion;
}
