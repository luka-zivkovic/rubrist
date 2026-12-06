import { randomUUID } from "node:crypto";
import type {
  CriterionVersion,
  EvaluatorLifecycleProjection,
  RegressionRunResult,
  SkillVersion
} from "@rubrist/shared";
import type { BinaryCalibrationArtifactStatusProjection } from "../binary-calibration/repository.js";
import { binary64FromBits, binaryCalibrationArtifactDigest, parseCanonicalBinaryCalibrationArtifactBytes } from "./binary-calibration.js";
import { canonicalJson, sha256Digest } from "./canonical-json.js";
import { criterionVersionDigest } from "./criterion-digest.js";
import { evaluatorDefinitionDigest, evaluatorIdentityFor, skillDigestOf } from "./evaluator-identity.js";

// The evaluator evidence pack (ADR-0017, contracts/evaluator-evidence-pack-v1.md):
// one canonical document that bundles the evidence an evaluator version was
// activated on governed truth, for a reader who does not run Rubrist. It
// embeds existing evidence verbatim, adds a digest over itself, and states
// its limits as facts. It carries no threshold, grade, or ship decision.

export const EVIDENCE_PACK_CONTRACT = "rubrist/evaluator-evidence-pack/v1" as const;

export class EvidencePackError extends Error {
  constructor(message: string, readonly code: "evidence_pack_not_activated" | "evidence_pack_inconsistent", readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "EvidencePackError";
  }
}

export interface EvidencePackLimitation {
  code: string;
  statement: string;
}

export interface BuildEvidencePackInput {
  packId?: string;
  createdAt: string;
  producerVersion: string;
  projection: EvaluatorLifecycleProjection;
  skillVersion: SkillVersion;
  criterionVersion: CriterionVersion;
  regression: RegressionRunResult | null;
  artifact: { artifactId: string; artifactDigest: string; evidenceDigest: string; canonicalBytes: Uint8Array };
  status: BinaryCalibrationArtifactStatusProjection;
}

export interface EvidencePack {
  contract: typeof EVIDENCE_PACK_CONTRACT;
  canonicalizationVersion: "rubrist-canonical-json/v1";
  packId: string;
  createdAt: string;
  producer: { name: "rubrist"; version: string };
  projectId: string;
  criterion: { criterionId: string; criterionVersionId: string; criterionDigest: string; name: string; definition: string };
  evaluator: {
    skillId: string;
    skillVersionId: string;
    definition: unknown;
    executionBinding: unknown;
    definitionDigest: string;
    skillDigest: string;
    requestedBindingDigest: string;
  };
  lifecycle: {
    artifact: EvaluatorLifecycleProjection["lifecycle"];
    currentEvent: EvaluatorLifecycleProjection["currentEvent"];
    admissibilityAtExport: EvaluatorLifecycleProjection["currentCalibrationAdmissibility"];
    implicitExecutionAllowedAtExport: boolean;
    implicitDenialReasonsAtExport: EvaluatorLifecycleProjection["implicitDenialReasons"];
  };
  regression: {
    runId: string;
    datasetRevisionId: string;
    status: RegressionRunResult["status"];
    compared: number;
    regressed: number;
    improved: number;
    flipped: number;
    createdAt: string;
  };
  calibration: {
    artifactId: string;
    artifactDigest: string;
    evidenceDigest: string;
    canonicalBytesBase64: string;
    statusAtExport: BinaryCalibrationArtifactStatusProjection;
  };
  limitations: EvidencePackLimitation[];
  packDigest: string;
}

function inconsistent(message: string, details?: Record<string, unknown>): never {
  throw new EvidencePackError(message, "evidence_pack_inconsistent", details);
}

/** Builds and self-checks a pack; returns it with its exact canonical bytes. */
export function buildEvaluatorEvidencePack(input: BuildEvidencePackInput): { pack: EvidencePack; bytes: Buffer } {
  const { projection, skillVersion, criterionVersion, regression, artifact, status } = input;
  const lifecycle = projection.lifecycle;
  const event = projection.currentEvent;
  if (event.transition !== "activated" || event.state !== "active" || !event.activationEvidence) {
    throw new EvidencePackError(
      `This evaluator version is ${event.state}, not activated, so it has no activation evidence to export.`,
      "evidence_pack_not_activated",
      { state: event.state, transition: event.transition }
    );
  }
  const activation = event.activationEvidence;
  if (skillVersion.id !== lifecycle.skillVersionId || criterionVersion.id !== lifecycle.criterionVersionId ||
      criterionVersion.criterionId !== lifecycle.criterionId) {
    inconsistent("The evaluator version, criterion version, and lifecycle do not name each other.");
  }
  if (activation.calibrationArtifactId !== artifact.artifactId ||
      activation.calibrationArtifactDigest !== artifact.artifactDigest ||
      activation.calibrationEvidenceDigest !== artifact.evidenceDigest) {
    inconsistent("The activation event does not name the stored calibration artifact.");
  }
  if (binaryCalibrationArtifactDigest(artifact.canonicalBytes) !== artifact.artifactDigest) {
    inconsistent("The stored calibration artifact bytes do not match their digest.");
  }
  if (!regression || regression.id !== activation.regressionRunId ||
      regression.datasetRevisionId !== activation.regressionDatasetRevisionId ||
      regression.datasetRevisionId !== lifecycle.regressionDatasetRevisionId) {
    inconsistent("The regression run does not match the activation evidence.");
  }
  if (regression.status !== "passed" || regression.regressed !== 0 || regression.compared !== lifecycle.regressionItemCount) {
    inconsistent("The activating regression run did not pass every item of its revision.");
  }
  if (status.artifactId !== artifact.artifactId) inconsistent("The artifact status names another artifact.");
  // The lifecycle and the artifact status are separate reads. A revocation
  // committed between them would leave the pack claiming admissibility its
  // own status contradicts; refuse, and let the caller export again.
  if (status.currentAdmissibility !== projection.currentCalibrationAdmissibility) {
    inconsistent("Calibration admissibility changed while the pack was being read. Export it again.");
  }

  const calibration = parseCanonicalBinaryCalibrationArtifactBytes(artifact.canonicalBytes);
  const identity = evaluatorIdentityFor(skillVersion);
  const definitionDigest = evaluatorDefinitionDigest(identity.definition);
  const skillDigest = skillDigestOf(identity);
  const requestedBindingDigest = sha256Digest(identity.executionBinding);
  const criterionDigest = criterionVersionDigest({
    criterionId: criterionVersion.criterionId,
    criterionVersionId: criterionVersion.id,
    criterionName: criterionVersion.name,
    criterionDefinition: criterionVersion.definition
  });
  if (status.calibrationRunId !== calibration.calibrationRunId) inconsistent("The artifact status names another calibration run.");
  if (calibration.evidenceDigest !== artifact.evidenceDigest ||
      calibration.criterion.criterionId !== criterionVersion.criterionId ||
      calibration.criterion.criterionVersionId !== criterionVersion.id ||
      calibration.criterion.criterionDigest !== criterionDigest ||
      calibration.evaluator.skillVersionId !== skillVersion.id ||
      calibration.evaluator.identity.definitionDigest !== definitionDigest ||
      calibration.evaluator.skillDigest !== skillDigest ||
      calibration.evaluator.requestedBindingDigest !== requestedBindingDigest) {
    inconsistent("The calibration artifact measured a different criterion or evaluator than this version.");
  }
  if (calibration.truth.role !== "sealed_validation" || calibration.truth.revisionDigest === lifecycle.truthRevisionDigest) {
    inconsistent("The calibration truth is not a sealed revision distinct from development truth.");
  }

  const content: Omit<EvidencePack, "packDigest"> = {
    contract: EVIDENCE_PACK_CONTRACT,
    canonicalizationVersion: "rubrist-canonical-json/v1",
    packId: input.packId ?? `evp_${randomUUID()}`,
    createdAt: input.createdAt,
    producer: { name: "rubrist", version: input.producerVersion },
    projectId: lifecycle.projectId,
    criterion: {
      criterionId: criterionVersion.criterionId,
      criterionVersionId: criterionVersion.id,
      criterionDigest,
      name: criterionVersion.name,
      definition: criterionVersion.definition
    },
    evaluator: {
      skillId: skillVersion.skillId,
      skillVersionId: skillVersion.id,
      definition: identity.definition,
      executionBinding: identity.executionBinding,
      definitionDigest,
      skillDigest,
      requestedBindingDigest
    },
    lifecycle: {
      artifact: lifecycle,
      currentEvent: event,
      admissibilityAtExport: projection.currentCalibrationAdmissibility,
      implicitExecutionAllowedAtExport: projection.implicitExecutionAllowed,
      implicitDenialReasonsAtExport: projection.implicitDenialReasons
    },
    regression: {
      runId: regression.id,
      datasetRevisionId: regression.datasetRevisionId,
      status: regression.status,
      compared: regression.compared,
      regressed: regression.regressed,
      improved: regression.improved,
      flipped: regression.flipped,
      createdAt: regression.createdAt
    },
    calibration: {
      artifactId: artifact.artifactId,
      artifactDigest: artifact.artifactDigest,
      evidenceDigest: artifact.evidenceDigest,
      canonicalBytesBase64: Buffer.from(artifact.canonicalBytes).toString("base64"),
      statusAtExport: status
    },
    limitations: evidencePackLimitations({
      calibration,
      executionBinding: identity.executionBinding,
      admissibility: projection.currentCalibrationAdmissibility
    })
  };
  const pack: EvidencePack = { ...content, packDigest: sha256Digest(content) };
  return { pack, bytes: Buffer.from(canonicalJson(pack), "utf8") };
}

type ParsedArtifact = ReturnType<typeof parseCanonicalBinaryCalibrationArtifactBytes>;

function percent(bits: string): string {
  return `${(binary64FromBits(bits) * 100).toFixed(1)}%`;
}

/**
 * The derived limitations of contract section "Derived limitations". The
 * reference verifier derives the same list independently; keep the two in
 * step when a statement changes.
 */
export function evidencePackLimitations(input: {
  calibration: ParsedArtifact;
  executionBinding: { endpoint: { kind: string } };
  admissibility: string;
}): EvidencePackLimitation[] {
  const { calibration } = input;
  const limitations: EvidencePackLimitation[] = [
    { code: "admissibility_point_in_time", statement: "Calibration admissibility was read when this pack was exported. A later revocation is visible in Rubrist, not in this file." },
    { code: "binary_only", statement: "This evidence covers a binary pass/fail evaluator. Scored and categorical evaluators are not calibrated by this pack." }
  ];
  const first = calibration.trials[0];
  if (first) {
    const accuracy = first.metrics.accuracy;
    const size = calibration.truthSupport.total;
    limitations.push({
      code: "sample_size",
      statement: accuracy.state === "defined" && accuracy.interval
        ? `The sealed validation set has ${size} items (${calibration.truthSupport.pass} human pass, ${calibration.truthSupport.fail} human fail). Accuracy on trial 0 is ${accuracy.numerator}/${accuracy.denominator}, with a 95% Wilson interval of ${percent(accuracy.interval.lowerBinary64)} to ${percent(accuracy.interval.upperBinary64)}.`
        : `The sealed validation set has ${size} items (${calibration.truthSupport.pass} human pass, ${calibration.truthSupport.fail} human fail). Accuracy on trial 0 is undefined because no item was classified.`
    });
  }
  if (calibration.trialPlan.kind === "single") {
    limitations.push({ code: "single_trial", statement: "Each sealed item was judged once. Run-to-run variation of the evaluator is not measured." });
  }
  if (calibration.status === "incomplete") {
    limitations.push({ code: "incomplete_calibration", statement: `The calibration is incomplete (${calibration.incompleteReasons.join(", ")}). Missing outcomes are not counted as pass or fail.` });
  }
  const abstained = calibration.trials.reduce((sum, trial) => sum + trial.outcomes.abstained, 0);
  if (abstained > 0) {
    limitations.push({ code: "abstentions", statement: `The evaluator abstained on ${abstained} observation(s). Abstentions lower coverage and are excluded from the confusion matrix.` });
  }
  if (input.executionBinding.endpoint.kind !== "managed") {
    limitations.push({ code: "non_managed_endpoint", statement: "The judge ran on a custom endpoint, not a managed provider API. Its identity is the endpoint the owner configured; this pack names it only by digest." });
  }
  if (input.admissibility !== "admissible") {
    limitations.push({ code: "not_admissible_at_export", statement: `Calibration admissibility was ${input.admissibility} at export.` });
  }
  return limitations.sort((left, right) => left.code < right.code ? -1 : left.code > right.code ? 1 : 0);
}
