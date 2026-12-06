# Demo: one governed loop, end to end

These scripts take an empty Rubrist install to an activated evaluator and
an evidence pack that `tools/evidence-pack/verify.mjs` accepts. They use only
the public HTTP API and Node built-ins.

**The judge is synthetic.** `synthetic-judge.mjs` is a few regular
expressions behind an OpenAI-compatible HTTP endpoint, not a language model.
The traces, the reviewers' labels, and the accuracy figures are synthetic
too. The pack shows that the pipeline and its evidence are sound. It says
nothing about how well any real model does on support conversations.

## The one command

```sh
pnpm build                                  # once; or: pnpm --filter "@rubrist/api..." --sort build
node tools/demo/e2e-evidence-pack.mjs       # takes about 80 seconds
```

It exits 0 only if the verifier prints `VERIFIED` for the downloaded pack
and rejects a copy with one digit changed. The verified pack is copied to
`out/demo/evidence-pack.json`. You need no Docker, no Postgres, and no
provider keys. About 60 seconds of the run is a deliberate wait: an analysis
population only admits traces that are at least a minute old.

## Look at it in the browser

The one command deletes its instance when it passes. To keep a seeded
instance and walk through it in the web app (for example, to show the
governed loop on a call), run the pieces yourself, each in its own terminal,
from a built checkout:

```sh
# 1. the synthetic judge on a fixed port
node tools/demo/synthetic-judge.mjs --port 8790

# 2. an empty SQLite API that trusts both the web app and the seed's origin
mkdir -p .sqlite-dev/demo
RUBRIST_STORAGE=sqlite RUBRIST_SQLITE_PATH="$PWD/.sqlite-dev/demo/rubrist.sqlite" \
BETTER_AUTH_SECRET="$(openssl rand -base64 32)" BETTER_AUTH_URL=http://localhost:8787 \
TRUSTED_ORIGINS=http://localhost:5173,http://127.0.0.1:8787 PORT=8787 \
node apps/api/dist/src/index.js

# 3. seed it (about 75 seconds)
node tools/demo/seed-governed-workflow.mjs --base-url http://127.0.0.1:8787

# 4. the web app on http://localhost:5173
pnpm dev:web
```

Sign in with the owner account from `out/demo/demo-accounts.json`, choose the
criterion "Refund answers include the return policy", and open **Human truth**.
It shows the active evaluator with a **Download evidence pack** button, both
frozen review batches, and the sealed calibration. **Analyze** shows the
study and taxonomy the criterion came from. Use a fresh
`RUBRIST_SQLITE_PATH` for each seed: setup only runs on an empty install.

## The scripts

- `synthetic-judge.mjs` is a zero-dependency server for Rubrist's `custom`
  provider (`POST /v1/chat/completions`). It answers with a deterministic
  keyword rule and reports the model `synthetic-keyword-judge-v1`. A
  question about a refund, return, or exchange passes only if the reply
  mentions a 30-day window and an item condition. The rule is wrong on
  purpose for some sealed items: it misses "can I send this back?", it is
  fooled by "30 days to process", and it fails correct final-sale answers.
- `seed-governed-workflow.mjs` drives a running, freshly installed Rubrist
  through the whole loop:
  1. first-run setup and invites;
  2. 60 imported traces;
  3. an analysis population and study;
  4. a failure taxonomy and its revision;
  5. promotion to a criterion;
  6. reviewer instructions;
  7. a blind development batch;
  8. a candidate evaluator and its regression gate;
  9. a sealed intake from a separate custodian;
  10. a sealed batch with two independent reviewers;
  11. calibration and activation;
  12. the evidence pack download.

  Read it top to bottom to see the governed loop. It takes `--base-url`,
  `--judge-url`, `--out`, and `--print-routes`. With
  `--provider anthropic --model <exact id>` it reads `ANTHROPIC_API_KEY`
  instead. That path is untested and would produce different sealed
  results.
- `e2e-evidence-pack.mjs` starts the synthetic judge and the built API
  (SQLite, an empty temporary data directory, fresh secrets, and no
  inherited provider keys). It then runs the seed, verifies the pack, runs
  the tamper check, and stops every child process however it exits. Pass
  `--keep` to keep the temporary directory and the API log.

## What the sealed set contains

There are 44 sealed conversations. Humans labelled 18 of them fail and 26
pass. The synthetic judge agrees on 39. It has 3 false passes and 2 false
fails, so its accuracy is 39/44 with a 95% Wilson interval of 76.0% to
95.0%. The 30 development items it was built on contain no such hard cases,
so it passes the regression gate cleanly.
