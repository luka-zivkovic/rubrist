# Evaluator evidence pack v1 specification

Contract: `rubrist/evaluator-evidence-pack/v1`. Decision record:
[ADR-0017](../docs/decisions/0017-evaluator-evidence-pack.md).

An evidence pack is one canonical JSON document. It bundles the evidence that
one evaluator version was activated on governed human truth, so that someone
who does not run Rubrist can check it offline. It is policy-free: it records
what happened and states its own limits. It holds no threshold, grade,
composite score, or ship decision.

## Encoding

- Canonicalization is `rubrist-canonical-json/v1`, the algorithm of the
  assessment receipt and the calibration artifact. Object keys sort by
  ECMAScript UTF-16 code units at every depth, arrays keep their order,
  primitives use `JSON.stringify`, and non-finite numbers are invalid.
- The file is exactly the UTF-8 canonical bytes, with no BOM and no trailing
  newline. A reader rejects any file whose bytes differ from the canonical
  serialization of its own parse.
- `packDigest` is `sha256:` plus the lowercase SHA-256 hex digest of the
  canonical JSON of the whole pack with only `packDigest` removed.

## Top-level fields

| Field | Meaning |
| --- | --- |
| `contract` | Exactly `rubrist/evaluator-evidence-pack/v1`. |
| `canonicalizationVersion` | Exactly `rubrist-canonical-json/v1`. |
| `packId` | Opaque export identifier. |
| `createdAt` | Export time, RFC3339 UTC milliseconds. |
| `producer` | `{ name: "rubrist", version }`, the exporting server's version. |
| `projectId` | The Rubrist project, opaque. |
| `criterion` | `criterionId`, `criterionVersionId`, `criterionDigest`, `name`, `definition`. |
| `evaluator` | `skillId`, `skillVersionId`, `definition`, `executionBinding`, `definitionDigest`, `skillDigest`, `requestedBindingDigest`. |
| `lifecycle` | `artifact` and `currentEvent` exactly as the lifecycle projection returns them, plus `admissibilityAtExport`, `implicitExecutionAllowedAtExport`, `implicitDenialReasonsAtExport`. |
| `regression` | `runId`, `datasetRevisionId`, `status`, `compared`, `regressed`, `improved`, `flipped`, `createdAt`. |
| `calibration` | `artifactId`, `artifactDigest`, `evidenceDigest`, `canonicalBytesBase64`, `statusAtExport`. |
| `limitations` | Sorted by `code`; each is `{ code, statement }`. |
| `packDigest` | See Encoding. |

`evaluator.definition` is the evaluator definition of ADR-0014 section 1, the
object whose canonical digest is `definitionDigest`. `executionBinding` is the
saved binding. A custom endpoint appears only by its digest, never by URL.

`calibration.canonicalBytesBase64` is the standard base64 of the exact
`rubrist/binary-calibration/v1` artifact bytes Rubrist stored.
`calibration.statusAtExport` is the `rubrist/binary-calibration-artifact-status/v1`
object read at export time. It is point-in-time: a later revocation is visible
in Rubrist, not in an exported pack.

## Export rule

Rubrist exports a pack only when the version's current lifecycle event is
`activated`. Any other current state returns 409 with code
`evidence_pack_not_activated` and the state. The pack never presents a
candidate, revoked, or retired evaluator as activated.

## Verification

A verifier must perform every check below and fail the pack if any fails.
`tools/evidence-pack/verify.mjs` is the reference implementation.

1. **Encoding and structure.** The bytes are canonical and `packDigest`
   recomputes. The format is closed: the pack, each section in the table
   above, the lifecycle artifact and current event, the activation evidence,
   the export-time status, and each limitation have exactly their contract
   fields. An added field, such as a verdict, threshold or URL, fails.
2. **Criterion.** `criterionDigest` equals SHA-256 over canonical JSON of
   `{criterionId, criterionVersionId, criterionName, criterionDefinition}`.
3. **Evaluator.**
   - `definitionDigest` is the SHA-256 of the canonical `definition`.
   - `skillDigest` is the SHA-256 of the canonical identity:
     `{basis: "rubrist/evaluator-identity/v1", definitionDigest, executionBinding}`.
   - `requestedBindingDigest` is the SHA-256 of the canonical `executionBinding`.
4. **Calibration artifact.**
   - The decoded bytes hash to `artifactDigest` and are canonical.
   - `evidenceDigest` recomputes over the artifact with `evidenceDigest`
     removed.
   - `requestedBindingDigest` and `skillDigest` recompute from the artifact's
     own evaluator identity.
   - Every trial conserves its outcome partition, its truth partition and its
     provider observations.
   - Every metric fraction recomputes from the confusion cells.
   - Every Wilson bound recomputes bit-exactly (`binary-calibration-v1.md`).
   - `status` agrees with the trials and the completion eligibility.
5. **Lifecycle.**
   - The lifecycle artifact's `contentDigest` recomputes under
     `governed-content-json/v1`. The envelope is
     `{content, kind: "evaluator-lifecycle/v1"}`, where `content` is the artifact
     without `contentDigest` and `createdAt`.
   - The current event's `contentDigest` recomputes the same way with kind
     `evaluator-lifecycle-event/v1`, without `contentDigest` and `occurredAt`.
   - The current event is `activated`, belongs to the same lifecycle, and its
     activation evidence names the embedded artifact's ID, byte digest and
     evidence digest, and the regression run.
   - The current event belongs to the pack's project and criterion.
   - The regression run passed with `regressed` 0 and `compared` equal to the
     lifecycle's `regressionItemCount`, as activation requires.
   - `implicitExecutionAllowedAtExport` is true exactly when
     `admissibilityAtExport` is `admissible`. `implicitDenialReasonsAtExport`
     is `calibration_revoked` for `revoked`, `calibration_status_unknown` for
     `unknown`, and empty otherwise.
   - `calibration.statusAtExport` names the embedded artifact and its run, and
     its `currentAdmissibility` equals `admissibilityAtExport`.
6. **Cross-reference.**
   - The artifact's criterion and evaluator equal the pack's: IDs, criterion
     digest, definition digest, skill digest, binding.
   - The artifact's truth is a `sealed_validation` revision whose digest differs
     from the lifecycle's nonsealed development truth.
   - The regression run is the activation's run on the lifecycle's regression
     revision.
7. **Limitations.** Each derived limitation in the next section is present
   exactly when its condition holds.

Verification establishes integrity and internal consistency: it detects
corruption, accidental edits, and records that contradict each other. Because
v1 packs are unsigned, someone who edits a pack and recomputes every digest
can produce a consistent forgery; only signing (an ADR-0017 follow-up) closes
that. Some digests, such as `requestDigest`, `governedBatchDigest`, the truth
and regression revision digests, and the ledger commitment, cover records the
pack does not carry and cannot be recomputed from it. Verification also does
not establish reviewer competence, or that the sealed sample represents
production traffic.

The current event is embedded verbatim because its digest covers every
field. It therefore discloses the owner's activation reason text and the
client's idempotency keys.

## Derived limitations

| Code | Present when |
| --- | --- |
| `binary_only` | Always in v1: the pack covers binary verdicts only. |
| `single_trial` | The artifact's trial plan is `single`. |
| `sample_size` | Always. States the sealed item count and the decoded accuracy interval for trial 0, or that accuracy is undefined. |
| `incomplete_calibration` | The artifact status is `incomplete`. |
| `abstentions` | Any trial has abstentions. |
| `non_managed_endpoint` | The binding's endpoint is not `managed`, including a synthetic local endpoint. |
| `admissibility_point_in_time` | Always: admissibility was read at `createdAt`. |
| `not_admissible_at_export` | `admissibilityAtExport` is not `admissible`. |
