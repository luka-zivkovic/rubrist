# Product audit: Rubrist

Audited 2026-11-16 at commit 78dcecc. Verdicts are recommendations; the Decision column is the
owner's.

> This committed copy leaves out the names and details of two private sibling projects. The
> owner holds the full version.

Labels follow this repo's convention: CURRENT is read from code or docs at this commit, TARGET
is `PRODUCT.md` or an accepted ADR, ASSUMPTION is inferred.

## Where you are

Rubrist promises a way to turn observed AI failures into evaluators that are checked against
independent human judgment, with evidence a second tool can verify. It carries 28 features. You
have used one, trace import, and the path the promise depends on has never been run. As built,
one person cannot run it: sealed validation needs the evaluator's author plus two other
reviewers, and no screen can invite them (CURRENT). The direction reads as drifting. What
matters most: the two projects you are building now, both private, each grew their own judge
and their own way of measuring it, and neither mentions Rubrist.

Not known yet: which trace source you import from, whether you want reviewers other than
yourself, and whether production monitoring belongs in the promise (you confirmed the promise
but did not say). The first limits the verdict on feature 1, the other two limit 15 and 23.

## Promise

For the person who owns the quality of an AI feature: turn observed failures into
single-criterion evaluators, check them against independent human judgment, and keep verifiable
evidence of what each evaluator version concluded, leaving the ship decision to someone else.

- Sources: `README.md:7`, `PRODUCT.md:14-22` (TARGET); the owner: "I think that this could
  potentially be it".
- What the owner wants from it: "potentially alongside my other apps".
- Disagreement to settle: `PRODUCT.md:24-29` adds a second job, production outcome monitoring,
  that the README tagline does not state.

## Features

| # | Feature | Fit | What it carries | Used | Verdict | Why | Decision |
|---|---|---|---|---|---|---|---|
| 1 | Import traces from LangSmith, Langfuse, Ironside | supporting | 3 sources × routes, workers, 3 stores | sometimes | simplify | Ironside already imports the other two | pending |
| 2 | Send assessments back | adjacent | sync worker, 3 writers, hold rules | never | park | Ironside stores scores, never shows them | pending |
| 3 | Judge cases over the API | core | judge and batch routes, keys, limits | never | keep | how any sibling would call it | keep (audit) |
| 4 | Datasets with role-tagged revisions | supporting | collections, revisions, exposure log | never | keep | the sealed check depends on it | keep (audit) |
| 5 | Trace list, case reader, view mods | supporting | 2 screens, view-mod spike | unknown | simplify | keep the reader, park the spike | pending |
| 6 | Criterion and versioned evaluator | core | editor, versions, model checks | never | keep | the thing being checked | keep (audit) |
| 7 | Typed-question evaluators | adjacent | TypeSafe adapter, protocol, editor tab | never | park | a second kind before the first is proven | pending |
| 8 | Golden set and regression check | supporting | registry, gate worker, screen | never | keep | activation requires a passed run | pending (direction) |
| 9 | Turn a trace into a test | adjacent | builder, drafter, validator, 10 routes | never | park | a third way to start an evaluator | pending |
| 10 | Compare versions and runs | supporting | 2 screens | never | keep | cheap; serves editing | keep (audit) |
| 11 | Evaluator suites | adjacent | manifests, API only | never | park | only Dailies reads them, never live | pending |
| 12 | Review queue, ungoverned | adjacent | queue, review screen, label ledger | never | merge | one queue with 13 | pending (direction) |
| 13 | Saved review queues | adjacent | 2 screens, suggestions | never | merge | same job as 12 | pending |
| 14 | Reliability signals | adjacent | kappa library, screen | never | park | agreement on labels called ungoverned | pending (direction) |
| 15 | Governed blind review | core | 25 routes, 7 screens, sealed intake | never | simplify | needs three people; no solo path | pending (direction) |
| 16 | Freeze a population, draw a sample | adjacent | population store, draws | never | park | wait until one evaluator is checked | pending (direction) |
| 17 | Coding study and taxonomy | adjacent | study, taxonomy, closure | never | park | same | pending (direction) |
| 18 | Promote a code to a criterion | adjacent | promotion, review handoff | never | park | same | pending (direction) |
| 19 | Measurement view | adjacent | report, card | never | park | reports on a path nobody has run | pending |
| 20 | Sealed binary calibration | core | runs, worker, artifacts | never | keep | the check the promise names | keep (audit) |
| 21 | Evaluator lifecycle | supporting | states, activation rules | never | keep | ties the check to what runs | pending (direction) |
| 22 | Assessment receipts; gate-check history | core | artifacts, corrections; 4 read routes | never | keep; cut the gate history | Dailies verifies receipts; gate history has no writer | pending |
| 23 | Production outcome monitoring | off-promise | ingest keys, 11 routes, retention, screen | never | keep | the one feature a sibling's plan asks for | pending (direction) |
| 24 | Claude Code plugin, agent pairing | supporting | 2 skills, pairing routes | never | keep | the start path; comparables ship as skills | pending (direction) |
| 25 | MCP server, CI script | adjacent | 6 tools, gate script | never | park | "passed/blocked" sits on Dailies' job | pending |
| 26 | Accounts, keys, retention; invites | supporting | auth, settings; invite route only | sometimes | finish | login asks for an invite no screen makes | pending |
| 27 | Install options | supporting | 3 storage modes, 4 templates, backup tools | unknown | simplify | three ways to run it, no installs | pending |
| 28 | Deep links from Ironside | supporting | 1 route, 1 screen | unknown | keep | small; pairs with import | keep (audit) |

Fit: core, supporting, adjacent, off-promise. Used: often, sometimes, never, or unknown.
Verdict: keep, finish, simplify, merge, park, cut. Decision: pending until the owner decides,
then their choice with "(owner)"; "keep (audit)" when nothing changes; "pending (direction)"
for a feature that stays but whose place depends on the direction they choose.

"Never" here mostly means the product has no users, so it says little about any one feature.
Parking is the honest ceiling for almost everything; the only cut is the gate-check history,
which nothing can write to any more.

Promised but not built: scalar and categorical calibration and repeated trials
(`PRODUCT.md:191-192`); Ironside ingest, review routing and notifications for monitoring
(`PRODUCT.md:187-189`); inviting a reviewer from the app.
Built but never mentioned: view mods (no document describes them); the invite route
(`apps/api/src/app.ts:796`).

## Complexity

- The core check needs three people and has no solo path — a sealed batch "requires at least two
  independent labels" from people with no evaluator-development role
  (`docs/decisions/0008-governed-human-truth-and-sealed-collection.md:209-217`,
  `apps/web/src/screens/human-truth-create.tsx:406`); calibration accepts only that sealed
  revision (`apps/api/src/binary-calibration/repository.pg-authorization.ts:84`); the login
  screen asks for "an owner-created invite" (`apps/web/src/screens/login.tsx:39`) that no screen
  creates — a single-rater blind mode whose evidence says so, as the nonsealed path already
  records `single_rater`; you would give up separation of duties on that evidence.
- About a dozen stages from opening the app to a checked evaluator — my count from
  `PRODUCT.md:134-165` (ASSUMPTION): sample, code, organise, close, promote, review, freeze,
  candidate, regression run, sealed intake, sealed review, freeze, calibrate, activate — write
  the evaluator, label held-out cases blind, read the agreement report; you would give up
  taxonomy provenance for that evaluator.
- Two or more of each thing on the human side — two review systems (12 and 13 against 15),
  three agreement measures (14, 20, 23), two regression mechanisms (8 against the sealed set),
  four ways to start an evaluator (6, 9, 18, 24) — one of each in the default path.
- The menu leads with the parts it labels ungoverned — `apps/web/src/components/layout/sidebar.tsx:51-66`:
  the first group holds two "· ungoverned" entries, "Governed lifecycle" is the fourth of six
  groups, and calibration has no entry — put the checked path first.
- Three ways to run it, and the easiest shows no core — demo mode answers 501 for governed
  review, analysis, calibration, lifecycle and monitoring (for example
  `apps/api/src/governed-review/routes.ts:56`); 111 of 344 commits landed in the final week,
  most of them on the SQLite port — one supported persistent mode until there is a second install.
- Upkeep no user sees — three storage backends, 49 test files that pin source structure, 68
  SQLite migrations in six weeks (from the code audit earlier in this session).

Visual design was not checked.

## Direction

**Drifting.** The promise is clear, and the work went elsewhere while the core stood still
(CURRENT, from git history): all 344 commits fall between 2026-08-27 and 2026-10-08, and nothing
has landed in the 39 days since. The Analyze and governed-review modules arrived with the first
commit and changed in 3 to 11 commits each afterwards. The rest went to internal restructuring,
model-agnostic execution, typed-question evaluators, production monitoring, review-queue polish,
and a second storage backend. None of the five core features has been run on real data.

### Alongside your other projects

| Project | Job | State | Link to Rubrist today | What it lacks that Rubrist has |
|---|---|---|---|---|
| Ironside | keep traces | last commit 2026-11-01 | feeds import; stores returned scores unseen | nothing required |
| Dailies | release decision | quiet since 2026-09-29 | over half of its 10,430 source lines only read Rubrist evidence; never run against a live Rubrist | receipts, suites, calibration files |
| Trialyard | run agents in controlled setups | 3 commits; quiet since 2026-09-23 | none; exports to Ironside only | a judge; it has its own one-criterion consumer |
| Two newer private projects | each runs its own judge | active this month | none; no mention | a check of that judge against a person; calibrated decisions (planned in one) |

The portfolio was designed around one chain: Ironside, then Rubrist, then Dailies. Every hop
exists in code; only the first has carried real data. The two projects you are building now
sit outside that chain, and each has rebuilt part of Rubrist's job:

- One has its own judge and checks it only against planted violations, because it has no human
  labels.
- The other has its own agent reviewer, its own held-out reviewer eval, and a written plan to
  store every decision with its probabilities and, later, its outcome. That is feature 23, and
  Rubrist is not named.
- Trialyard has a separate assessment record of its own.

Between them, Rubrist, Trialyard and the two private projects hold four assessment formats, and
none reads another. What they share is
narrower than Rubrist: is this judge right, measured against what a person decided; and do
stated confidence numbers hold up against what happened later. Rubrist has working code for
both (`apps/api/src/lib/binary-calibration.ts`, `apps/api/src/lib/kappa.ts`,
`packages/shared/src/production-calibration-analysis.ts`), behind a multi-user server whose core
path needs three people.

Options:

1. Keep Rubrist as the governed-evaluator product and prove it once: recruit two reviewers, add
   the invite screen, take one evaluator through 15, 20 and 21, and let Dailies read the
   receipt. The promise stays. This serves the Ironside-to-Dailies chain and not the two newer
   projects, which would keep their own checks.
2. Re-centre Rubrist on the two checks every sibling needs **(recommended)**: a judge against
   human labels, and stated confidence against later outcomes, runnable by one person and
   callable from the other projects (files in, report and receipt out), with the app reduced to
   blind labelling and the report. Everything else is parked. Why: it is the only version with a
   named first user, the working parts are already separable code, and every comparable tool I
   read is this size. It costs a charter change and parks most of what was built.
3. Freeze Rubrist and let each sibling keep its own check. That matches where your attention
   already is. Four formats stay four, and Dailies keeps over half its code for evidence
   nothing produces.

What the owner's goal still needs: "alongside my other apps" needs at least one of those apps to
call it, and none of the active ones does. It also needs the core path to be something you can
run alone.

## Outside view

Searched: "open source tool to calibrate an LLM judge against human labels agreement"; "LLM
evaluation error analysis open coding failure taxonomy then build evaluator tool"; "align
LLM-as-judge evaluator with human annotations feature evaluation platform". Three searches, five
pages read, one more returned 404. Langfuse is named in `docs/positioning.md`; Arize Phoenix
and Braintrust, also named there, were left out because both are much larger products.

| Product | Why comparable | What its page covers | Source |
|---|---|---|---|
| Langfuse calibration skill (much larger product) | checks a judge against labelled data | agent skill, 4 steps; accuracy, TPR, TNR; cites a 0.90 gate and "Ship" | https://langfuse.com/guides/llm-as-a-judge-calibration-skill, read 2026-11-16 |
| Langfuse error-analysis guide | same front half as Analyze | a method in 5 steps, no software | https://langfuse.com/academy/monitoring/error-analysis, read 2026-11-16 |
| Potato judge calibration | self-hosted, blind labelling | humans blind-label a sample; kappa, ECE; report files; page says the feature is slated for removal | https://potatoannotator.readthedocs.io/en/latest/ai-intelligence/judge_calibration/, read 2026-11-16 |
| evals-skills validate-evaluator | one-person judge check | agent skill; train, dev and a one-time test set; TPR, TNR, bootstrap interval | https://tessl.io/registry/skills/github/hamelsmu/evals-skills/validate-evaluator, read 2026-11-16 |
| Axion CaliberHQ | judge against a human baseline | Python toolkit, 6 steps; accuracy, F1, kappa | https://ax-foundry.github.io/axion/guides/caliberhq, read 2026-11-16 |

- Supports: parking 7, 9 and 11. No page mentions typed-question evaluators, a trace-to-test
  builder or suites. It also supports a one-person path: all five are run by one person.
- Contradicts: 15 as built. No page requires two non-developer reviewers before a judge can be
  checked; two mention a second rater as optional. Do your intended users need that separation
  from the start, or is the requirement ahead of them?
- Gap: a first agreement number in the first session. Four of the five pages report one on a
  development set; Rubrist's first number that counts sits at the end of the sealed path. Should
  an explicitly weaker early number exist?
- Only here: no page mentions an exposure history for datasets, a byte-exact record a second
  tool can verify, or a refusal to set a pass threshold (two pages state thresholds). Blind
  labelling is structural in one other. This is the part to lead with, and today it is one
  feature among 28.

## Next move

Check one judge you already rely on against your own labels, once. The judges in your two newer
projects are both candidates. Label 50 to 100 cases without seeing the judge's
answer, and get an agreement number with its uncertainty. Try it in Rubrist first and write down
where it stops you. This is right whichever option you choose: it is Rubrist's first real use,
and whether the three-person rule stops you is the evidence that separates option 1 from
option 2.

Later:

1. Choose the direction.
2. If option 2: when the newer project's decision gate starts recording probabilities, export
   its decisions in
   `rubrist/production-decision-record/v1` so feature 23 has a first reader.
3. Make Ironside show returned scores, or stop sending them (feature 2).
4. Add the invite screen if other reviewers stay part of the product (feature 26).
5. Dailies: release the contract switch still listed as unreleased, or park its suite format
   with feature 11.
6. The code cleanup from the earlier complexity audit.

## History

- 2026-11-16: 28 features (5 core, 10 supporting, 12 adjacent, 1 off-promise); direction drifting
