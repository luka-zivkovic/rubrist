# ADR-0017: Evaluator evidence pack

Status: **Accepted**

Date: 2026-12-06

Decision owner: Luka Živković (founder), explicit approval on 2026-12-06 in a
Claude Code session. That session reviewed the product with three independent
agents (a codebase audit, market research, and an ambition review) and
recommended testing one paid offer with outside buyers. The founder chose to
prepare that test and approved this pack as product scope.

## Context

CURRENT: Rubrist already produces the pieces of a defensible claim that an
evaluator can be trusted:

- the evaluator lifecycle artifact (`rubrist/evaluator-lifecycle/v1`), which
  binds a candidate to the closed analysis study, the promoted criterion, the
  governed nonsealed truth revision, and the regression revision it copies;
- the activation event (`rubrist/evaluator-lifecycle-event/v1`), which binds
  activation to one sealed calibration artifact and one passed regression run;
- the sealed binary calibration artifact (`rubrist/binary-calibration/v1`,
  ADR-0009), whose bytes a third party can verify offline; and
- current admissibility, which records later revocation without rewriting the
  artifact.

Each piece is read separately, on owner-only routes, by someone who already
runs Rubrist. Dailies verifies calibration artifacts, but only to apply a
customer's release policy (ADR-0005, `PRODUCT.md`).

ASSUMPTION, from the market review recorded with this decision: buyers
increasingly have to convince someone outside the team that their automated
checks are right. That person might be a customer's AI-risk reviewer, an
auditor, or an insurer, and does not run Rubrist. The product test this ADR
supports checks that assumption.

`docs/positioning.md` lists the four value claims Rubrist must still prove.
This pack is the artifact that lets a buyer test the third one: whether the
evidence makes an evaluator's weaknesses easier to understand.

## Decision

1. **One document per activated evaluator version.** Rubrist defines
   `rubrist/evaluator-evidence-pack/v1`: one canonical JSON document
   (`rubrist-canonical-json/v1`) that bundles, for one evaluator version, the
   evidence that it was activated on governed truth. Its normative rules are in
   [`contracts/evaluator-evidence-pack-v1.md`](../../contracts/evaluator-evidence-pack-v1.md).

2. **It embeds; it does not restate.** The pack carries these items verbatim:
   - the lifecycle artifact and the current lifecycle event, exactly as the
     projection returns them;
   - the exact canonical calibration artifact bytes (base64);
   - the criterion version text;
   - the evaluator definition and execution binding;
   - the regression run summary.

   It adds a `packDigest` over its own content. It changes none of the
   existing contracts and mints no new truth or calibration evidence.

3. **Everything checkable is recomputable offline.** From the pack alone, a
   verifier recomputes:
   - the criterion digest from the criterion text;
   - the evaluator definition digest from the definition;
   - `skillDigest` and `requestedBindingDigest` from the identity;
   - the lifecycle artifact and event content digests;
   - the calibration artifact's byte digest and evidence digest;
   - every calibration count, conservation identity, metric fraction and
     Wilson bound.

   It also checks that the pieces name each other: the activation event names
   the embedded artifact and regression run, and the artifact names the
   criterion and evaluator.

4. **A readable verifier ships with Rubrist.** `tools/evidence-pack/verify.mjs`
   is one zero-dependency Node file that a reviewer can read in one sitting. It
   exits non-zero on any failed check and prints a plain-language report of what
   was verified and what was not.

5. **Policy-free.** The pack holds no pass/fail decision, threshold, ship
   recommendation, composite score, or grade. Its `limitations` list states
   facts derived from the evidence, for example:
   - one trial per item;
   - binary verdicts only;
   - the item count, and the width of each Wilson interval;
   - a judge that is a custom or synthetic endpoint;
   - admissibility read at export time.

   Each limitation is a measurement, not a requirement, consistent with
   ADR-0004.

6. **Only activated evaluators export.** The route returns a pack only when the
   version's current lifecycle event is `activated`. Any other state is refused
   with its reason, so a pack never presents a candidate or revoked evaluator
   as activated. Admissibility at export time is included and labeled
   point-in-time. A later revocation is visible from Rubrist, not from an
   already exported pack.

7. **Owner-only export.** `GET /api/evaluator-evidence-packs/:skillVersionId`
   uses the same project-owner session guard as calibration artifacts. The owner
   decides whom to share the pack with.
   - **Disclosed:** criterion text, rubric, prompt and output schema (needed to
     recompute digests), plus opaque Rubrist IDs. Clarified 2026-12-06: the
     current lifecycle event is embedded verbatim because its digest covers
     every field, so the owner's activation reason and the client's
     idempotency keys are disclosed too.
   - **Never included:** sealed items, the private ledger, reviewer labels or
     rationales, custom endpoint URLs, credentials, or provider request IDs.

8. **Integrity, not authenticity.** Verification proves the pack is internally
   consistent and unmodified relative to its own digests. It does not prove the
   pack came from a particular Rubrist deployment. It does not prove the
   reviewers were competent, or that the sealed sample represents production.
   The verifier's report says so. Signing is a follow-up.

## Alternatives considered

- **A PDF or HTML report only.** It is readable, but a skeptic cannot check
  it. Rejected as the primary artifact; the verifier's report fills the
  readable role.
- **Extend the Judge Card.** The Judge Card is a recomputed view over mutable
  and partly ungoverned data, such as kappa and self-consistency. Mixing
  governed evidence into it would blur the line ADR-0008 draws.
- **Let Dailies produce it.** Dailies applies release policy. The pack is
  policy-free evidence about one evaluator, which `PRODUCT.md` places in
  Rubrist.
- **Signed bundle now.** Signing needs key management and a trust model the
  test does not yet need.

## Consequences

- A quality owner can hand one file and one script to an outside reviewer.
- The pack adds one owner-only read route and no storage. It reads the
  repositories the lifecycle and calibration routes already use, so it works
  wherever those do.
- The contract is closed and strict like the others. A field change is a new
  version after launch (ADR-0001).

## Follow-ups

- Signed packs, and the trust model for verifying a deployment's key.
- Repeated-trial calibration and a sample-size planner, so `limitations` can
  shrink.
- A download action in the evaluator lifecycle view.
- Dailies verifying a pack as an alternative to separate artifacts.
