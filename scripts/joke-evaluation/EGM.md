# Joke Evaluation

## Overview

Offline tooling for blind A/B evaluation of two joke-generation variants ("old" and "new"). It
validates captured generation outputs against a request fixture, builds a blind packet with a
private label key, collects and summarizes ratings against that key, and can optionally capture
outputs live, either from the generation flow of a checkout or through a trusted adapter module. Usage is documented in
[docs/joke-evaluation.md](/docs/joke-evaluation.md). No package script is defined; the CLI is
invoked as `node --import tsx scripts/joke-evaluation/cli.ts <command>` from the repository root.

Sample JSON inputs (`requests.v1.json`, `synthetic-old.v1.json`, `synthetic-new.v1.json`,
`synthetic-ratings.v1.json`, and `requests.flow.v1.json` for `capture-flow`) live in `./fixtures/` (data only, no contract file).

## Interface

- `types.ts` (zod schemas and constants; local catalog, never imports application runtime):
  - Constants: `MODELS`, `DEFAULT_MODEL` (`googleai/gemini-3.6-flash`), `DEFAULT_TEMPERATURE`
    (`1.1`), `ALGORITHM_VERSION` (`sha256-blind-v1`), `RUBRICS` (`requestFit`, `clarity`,
    `earnedSurprise`, `naturalWording`, `originality`, `diversity`), `UNKNOWN_TELEMETRY`.
  - Schemas: `inputSchema`, `requestsSchema`, `outputSchema`, `telemetrySchema`, `recordSchema`,
    `captureSchema`, `blindSchema`, `keySchema`, `ratingsSchema`.
  - Types: `Requests`, `Input`, `Output`, `Capture`, `CaptureRecord`, `Telemetry`, `Blind`,
    `PrivateKey`, `Ratings`.
- `core.ts` (pure functions):
  - `canonical(value)`: deterministic JSON with sorted object keys.
  - `digest(value)`: SHA-256 hex of `canonical(value)`.
  - `effectiveInput(input, model?, temperature?)`: fills `model`/`temperature` defaults.
  - `validateCapture(requests, raw)`: parses and cross-checks a capture against requests.
  - `prepare(rawRequests, rawOld, rawNew, seed)`: returns `{ blind, key }`.
  - `summarize(rawBlind, rawKey, rawRatings, rawOld?, rawNew?)`: returns the summary object
    (`schemaVersion: 1`, `packetId`, `reliability`, `quality`, `telemetry`, `provenance`,
    `synthetic`).
- `cli.ts`:
  - `main(argv)`: commands `prepare` (`--requests --old --new --seed --out`), `summarize`
    (`--blind --key --ratings --old --new --out`), `capture-live` (`--allow-live
    --max-model-calls --max-cases --adapter --old-revision --new-revision --old-max-calls
    --new-max-calls --requests --out`). Runs `main` when executed directly.
  - `capture-flow` (`--allow-live | --dry-run`, `--variant --max-model-calls --requests --out`,
    optional `--model` and `--pause-ms`) and `rate` (`--blind --rater --out`, answers on stdin).
- `flow.ts`:
  - `captureFlow(rawRequests, options, modules)`: runs a checkout's `generateJoke` per case and
    returns `{ capture, prompts }`. Types: `FlowModules`, `FlowOptions`, `CapturedPrompt`.
- `rate.ts`:
  - `rateBlind(rawBlind, raterId, ask, print)`: returns human `Ratings`.
- `live.ts`:
  - `captureLive(rawRequests, rawOptions, loadAdapter?)`: returns `{ old, new }` captures.
  - Types: `VariantPlan`, `LiveOptions`, `Adapter`.

## Invariants

- Request fixtures: `caseId` values are unique and `regenerationOf` must reference an earlier
  case (`types.ts:requestsSchema`). A generation output holds 1 to 5 jokes (`types.ts:outputSchema`):
  exactly 3 when the input has no `count`, at most `count` otherwise (`types.ts:outputFits`, enforced
  by `validateCapture`, `captureLive` and `captureFlow`).
- A `live` capture requires a 40-hex `sourceCommit`; measured tokens or latency require the
  matching `telemetryDefinition` source (`types.ts:captureSchema`).
- `validateCapture` requires `fixtureHash === digest(requests)`, one record per case, no
  duplicate records, matching effective model/temperature, and `inputHash ===
  digest(effectiveInput(...))` (`core.ts:validateCapture`).
- `prepare` requires a seed of 1-200 characters, distinct `variantId`s, and identical model and
  temperature for both captures. Case order and A/B labels are derived deterministically from
  `digest` over `[ALGORITHM_VERSION, seed, fixtureHash, oldHash, newHash]`; `packetId` is the
  digest of that tuple (`core.ts:prepare`, `core.ts:oldHasLabelA`).
- `summarize` re-verifies packet integrity (`blindHash`, `packetId`, deterministic label mapping,
  slot statuses), requires both captures or neither, requires `ratings.packetId ===
  blind.packetId` ("Ratings packet mismatch") and every rated `caseId` to exist in the blind
  packet ("Unknown rated case"), rejects duplicate case/rater pairs, requires
  `unrateable` for cases with a failed slot, and forbids scoring unavailable slots
  (`core.ts:validatePacket`, `core.ts:validateFrozenCaptures`, `core.ts:summarize`).
- `quality.status` is `human-ratings` only when `ratingKind` is `human`, rows exist, and neither
  capture is `synthetic`; otherwise `not-evaluated` (`core.ts:summarize`).
- CLI option parsing: an unknown or repeated flag throws "Unknown or duplicate option"; every
  flag except `--allow-live` takes a value, and a missing value or one starting with `--` throws
  "Missing option value". `--max-model-calls`, `--max-cases`, `--old-max-calls` and
  `--new-max-calls` must match `/^[1-9][0-9]*$/` and be safe integers ("Invalid integer")
  (`cli.ts:options`, `cli.ts:integer`).
- CLI `summarize` requires both `--old` and `--new`; `capture-live` requires the literal
  `--allow-live`, 40-hex revisions, per-variant ceilings of 2 or 4 calls, and
  `cases <= --max-cases` and `cases * (oldMax + newMax) <= --max-model-calls`; otherwise it
  throws "Declared allocation exceeds budget" (`cli.ts:main`).
- `captureLive` charges each attempted model call before execution (including rejected calls),
  throws "Case budget exceeded" when `cases.length > maxCases`, enforces per-variant and total
  budgets, requires the adapter's declared `plan` to equal the
  options, and records failures as `MODEL_BUDGET_EXHAUSTED`, `ADAPTER_FAILURE`, or
  `INVALID_ADAPTER_RESULT` (`live.ts:captureLive`).
- `capture-flow` requires exactly one of `--allow-live` and `--dry-run`, and no uncommitted change
  under `src` or `package.json`. It loads `src/ai` modules from the working directory, so it must run
  inside the checkout being measured (`cli.ts:checkoutModules`).
- `captureFlow` replaces `ai.generate` while it runs and restores it. Every attempt is charged before
  the call; at `maxModelCalls` no further call is made and unfinished cases fail with
  `MODEL_BUDGET_EXHAUSTED`. A call to any other model fails the case with `BACKUP_MODEL_USED`. Other
  codes: `GENERATION_FAILED`, `INVALID_OUTPUT`. It throws when a flow run makes no counted call.
- `rateBlind` marks cases with an unavailable slot `unrateable` without asking. `q` or the end of
  input saves the ratings given so far.
- The adapter import is a trust boundary, not a sandbox: only trusted audited code may be passed
  as `--adapter` (`live.ts:captureLive` comment).

## Side Effects

- `cli.ts:main` reads JSON input files. Outputs are exclusive: `prepare` and `capture-live`
  create a new directory (`mkdir`, mode `0o700`) and write files with flag `wx`, mode `0o600`
  (`blind.json`/`key.json` or `old.json`/`new.json`); on error the output directory is removed.
  `summarize` writes one file with flag `wx`, mode `0o600`.
- On failure when run directly, `cli.ts` prints a generic error to stderr and sets
  `process.exitCode = 1`.
- `capture-flow` runs `git status` and `git rev-parse`, imports the checkout's Genkit modules and,
  with `--allow-live`, makes billable model calls. It writes `capture.json` and `prompts.json`.
- `live.ts:captureLive` dynamically imports the adapter module from `adapterPath` and calls its
  `run`/`invokeModel`. Whether those calls reach a network model is decided by the adapter, not
  by this directory.
- `types.ts` and `core.ts` have no I/O; `core.ts` uses `node:crypto` hashing only.

## Verification

- Run: `npm test -- scripts/joke-evaluation`
