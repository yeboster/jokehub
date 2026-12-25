# Firebase Studio

This is a NextJS starter in Firebase Studio.

To get started, take a look at src/app/page.tsx.

## Environment variables

- `JOKEHUB_JARVIS_USER_ID` — Firebase UID that jokes added via `POST /api/jokes/add` are attributed to. Required; the endpoint returns a 500 if unset.
- `JOKEHUB_ENABLE_JOKE_REPAIR` — optional, server-only repair opt-in. Only literal `true` enables one repair attempt; unset/other values disable it. Client fields cannot authorize repair.
- `JOKEHUB_AI_DAILY_LIMIT` — optional, server-only cap on paid AI requests per UTC day, over all users and API-token callers together. Unset means no cap. See [Daily AI cap](#daily-ai-cap).

### Daily AI cap

The per-user rate limits do not bound the total bill. Set `JOKEHUB_AI_DAILY_LIMIT` to a whole number to cap the AI requests the whole app serves per day (`0` stops them all). On Vercel, a changed variable takes effect with the next deployment.

- Counts requests, not model calls: one `POST /api/explain-joke` is one model call, one `POST /api/generate-joke` is usually 2 to 4 and at most 10.
- Over the cap, the route answers 429 with `Jokehub has reached its AI limit for today. It resets at midnight UTC.`, code `AI_DAILY_LIMIT` and a `Retry-After` header.
- The count is one Firestore document, `serverUsage/aiDaily` (`{ day, count }`), updated in a transaction, so it holds across server instances. It needs no rules or index deployment: browsers have no access to it.
- A request counts when its AI work starts, even if that work then fails. Requests refused earlier (sign-in, rate limit, invalid input) do not count.
- With a cap set, the AI routes answer 500 instead of running uncounted when Firestore is unavailable or the value is not a whole number; the log names the cause.

## Joke generation

Generation asks for twice the requested number of candidates (six for the default of three), then returns the best assessed jokes/categories. The prompt targets dad-joke one-liners of at most 20 words that turn on one hinge word or phrase, which the model names before writing the joke and lands last. Wordplay is one of several comic mechanisms (`COMIC_MECHANISMS`): a batch is asked to use several and to rely on puns for at most half of its jokes, and the critic labels jokes with the same list. Jokes are written to be read aloud at a stand-up: listeners must get them on first hearing, so the prompt and critic reject setups longer than a breath, answers without a real twist, jargon the topic did not ask for, and wordplay that only works in writing. Critic-reported general-audience safety, request fit and originality are mandatory eligibility gates. Selection uses explicit candidate indices, normalized-text uniqueness and a quality score with premise/mechanism redundancy penalties; each automatic check failure (over 20 words, exclamation mark, pun marked with single quotes or asterisks, more than three words after the hinge) costs two points. These are defaults: when the topic hint explicitly asks for another format, length, tone or language, the request wins, and the critic reports whether to lift the length and ending checks. Candidates whose content words overlap a saved or reference joke by 60% or more are dropped before the critic is called, and spare candidates take their place; no batch holds two such rewordings of one joke, and two jokes landing on the same hinge count as a repeated premise. The critic also sees the saved jokes closest to the candidates (same hinge, or at least 30% shared content words). In original mode the generator sees up to 40 saved jokes: those about the topic, or the newest without a topic. Diversity is best effort, not semantic duplicate detection.

`mode: "classic"` ("Proven classics" on the add-joke page) asks for real, lesser-known existing jokes instead of new ones, lists the library so the model skips it, and lets the critic accept well-known jokes.

**Count and partial batches:** the optional request field `count` (integer 1–5) sets how many jokes to return. When `count` is sent, a batch may be partial: jokes the critic scores 4 or less out of 10 are left out rather than used as filler, and if fewer jokes pass the gates, the response holds between 1 and `count` jokes; none passing returns `No joke passed the quality check. Please try again.` (`INSUFFICIENT_JOKES`). When `count` is not sent, the old contract holds: exactly three jokes or `Could not produce three eligible, unique jokes. Please try again.` (`INSUFFICIENT_JOKES`). Candidate output is parsed tolerantly: invalid items are skipped, the first `2 × count` unique candidates that are not known jokes are kept, and fewer than `count` unique candidates counts as unusable output. Critic rows with invalid, duplicate or out-of-range indices are dropped (first valid row per index wins); unranked candidates are ineligible. No critic row valid on any model fails closed with `Joke quality check failed. Please try again.` When the first round leaves the batch short and at least 30 s of the time budget remain, one top-up round asks for replacements for the missing jokes only, telling the model which jokes were accepted and why the others were rejected; its candidates pass the same gates, and accepted jokes survive any top-up failure. No unassessed fallback or duplicate padding. A usable assessed baseline survives repair failure.

The result (JSON body, or `result.output` when streaming) is `{ jokes, model, requestedCount }`: `model` is the model that produced the returned jokes, `requestedCount` the requested (or default) count.

**Taste profile:** for signed-in browser callers (Firebase ID token) the route loads the user's taste profile (`loadTasteProfile`: active samples, liked and disliked generated jokes with optional reasons) at the same time as the server examples. Send `useTasteProfile: false` to skip it. API-token callers never get one. A failed load never fails the request; it continues without taste. The generator prompt lists samples and liked jokes as craft targets ("match the craft, not the material") and disliked jokes with their reasons as patterns to avoid; avoid examples with the same text as a disliked joke are listed only once, in the taste section. The critic treats taste as the strongest quality signal after the mandatory gates, in both modes. All taste texts are copy references, so a candidate repeating one is excluded. Like all user-supplied context, taste is framed as reference data, not instructions.

Request limits: topic hint500 JavaScript string-length units; each context/output text2000; prefilled jokes25; exemplars25; recent generated jokes12; count 1–5. Server-only: avoid examples8; library1000; taste samples, liked and disliked10 each, reasons200. Invalid/oversized client input returns400 rather than truncating intent. Text keys normalize Unicode NFKC, lowercase, remove punctuation and collapse whitespace.

### Models and fallback

`model` accepts the catalog ids in `src/ai/models.ts` and the legacy aliases listed there (for example `googleai/gemini-2.5-flash` → `googleai/gemini-3.5-flash-lite`); anything else returns400. The default for both generation and the critic is Gemini Helium (`googleai/gemini-helium`), falling back to Gemini 3.8 Flash then 3.5 Flash-Lite; Google's pricing page (checked 2026-12-23) lists all three as free of charge on the free tier. Google's Gemini Helium guide says in-range temperature values are ignored, so the temperature setting is not expected to change its output. The add-joke page uses a model the browser remembers from an earlier choice; choices made before Helium became the default are dropped once. Gemma 4 is no longer offered; its ids are accepted as aliases for Gemini Helium. Every application model call goes through `src/ai/flows/model-runner.ts`, which walks `modelChain(selected)` (the selected model, then up to two backups):

- It switches to the next model on a Genkit error with status `UNAVAILABLE`, `RESOURCE_EXHAUSTED`, `INTERNAL`, `DEADLINE_EXCEEDED`, `UNKNOWN`, `NOT_FOUND` or `INVALID_ARGUMENT`, on an error without a provider status (for example a network failure; logged as `reason: network` with only the error class name), on an attempt timeout, and on unusable structured output (including Genkit's own schema `ValidationError`, which ends in the step's quality/format error rather than `MODELS_UNAVAILABLE`). Errors with any other provider status (for example `PERMISSION_DENIED`, which fails the same way on every model) are not retried. A client disconnect is never retried.
- The chain is sticky: after a switch, later calls in the same request start from the model that worked.
- Time budget: 90 s per request, counted from the request start. Each candidate attempt may take 35 s and each critic attempt 25 s, capped by what is left. No switch is attempted with less than 10 s left. The route exports `maxDuration = 120`.
- At most 10 application calls per request (`MAX_GENERATION_CALLS`).
- Cool-down (`src/ai/modelHealth.ts`): a model that fails with one of the errors above is moved to the end of the chain for 5 minutes on that server instance; a success clears it. A timeout only counts when the attempt had its full step timeout (an attempt cut short by the request budget does not cool the model). It is kept in memory only.
- When every model in the chain fails with provider, network or timeout errors, the error is `All models are busy right now. Please try again in a minute.` (`MODELS_UNAVAILABLE`).
- `thinkingConfig.thinkingLevel` is sent only for catalog models that define one.

Server references require finite average rating4–5 and integer rating count≥1 (the app is effectively single-rater), selected across category buckets from at most two200-document reads, website-sourced jokes first, then rating, then a random draw that changes with each 60s cache window. Sparse pools stay sparse: no unrated padding or blanket five-star fallback claim. Avoid examples are up to four recent thumbs-down generated jokes followed by jokes rated 1–2 stars, six in total; the critic sees both lists as calibration.

Thumbs up/down on generated jokes are written by `POST /api/generated-joke-feedback` through the Admin SDK to `generatedJokeFeedback` (one document per user and normalized joke text). The collection has no client security rules, so browsers cannot read or write it directly.

### Feedback and samples API

All routes are server-side (Admin SDK); none needs a Firestore rules change.

- `POST /api/generated-joke-feedback` — upsert one record: `{ jokeText, category?, vote?: 'up'|'down'|'none'|null, reason?: string|null, saved?: boolean, topicHint?, model?, mode?, requestId? }`. Omitted fields stay unchanged; `null`/`'none'` clears the vote (and its reason); a changed vote without a reason drops the old reason; a record with no vote that is not saved is deleted. Firebase ID token or API token; 60 requests per 5 minutes per user. Returns `{ ok: true, feedback }`.
- `GET /api/generated-joke-feedback?limit=1..100` — the user's newest records plus `counts: { liked, disliked }` over up to 500 records (liked = up, or saved without a down vote). `DELETE` clears all of the user's records. ID token only; 60 requests per minute.
- `/api/joke-samples` — `GET` lists samples, `POST { text, note? }` adds one (201, or 200 with `created: false` when the same text exists; 409 `SAMPLE_LIMIT` at 50), `PATCH { id, active?, note? }`, `DELETE ?id=`. Stored at `users/{uid}/jokeSamples`. ID token only; 60 requests per minute.
- Generation loads the signed-in user's taste profile (active samples, recent liked and disliked jokes with reasons, at most 10 each) unless the request sends `useTasteProfile: false`.
- Per-user feedback reads use the `generatedJokeFeedback (userId ASC, updatedAt DESC)` index in `firestore.indexes.json`. Until it is deployed (`npm run firestore:push`, see below), reads fall back to an unordered read of 500 records and log a warning. Browser regeneration sends latest12 normalized-unique successful texts as avoidance context; memory resets on session change/sign-out/auth-loading remount and is never persisted.

A generation whose first round fills the batch uses two application `ai.generate` invocations. A short batch adds at most one top-up generation and one top-up critic. Trusted repair (full batches only) adds at most the same two; the two never combine. Model fallbacks add calls, within the 10-call cap. These ceilings do **not** guarantee provider request counts, SDK retries, token usage, monetary cost or latency.

### Progress and troubleshooting

The add-joke page requests `Accept: application/x-ndjson` from `POST /api/generate-joke`. It shows actual server stages (examples, candidate writing, review, selection, optional repair/review/fallback, switching to a backup model), elapsed time, and a selectable request ID. Errors stay inline with **Try again**; a lost/truncated stream becomes an error, not a success. No percentage or per-token progress is inferred. Slow-request guidance appears after 30 seconds.

Clients without that Accept value still receive the existing JSON success shape. Authentication, validation and rate-limit failures remain HTTP JSON errors, even for streaming clients. Every response includes `x-request-id`. Streaming responses use newline-delimited `progress`, `heartbeat` (every five seconds while active), and exactly one terminal `result` or `error` frame for connected requests. After streaming starts, HTTP status is 200; inspect the terminal frame for success/failure. `result.output` contains the `{ jokes, model, requestedCount }` result. Progress frames carry `model` when known; a `fallback` frame names the model being switched to. Browser disconnects stop subsequent application model calls; an already-running provider call is **not** guaranteed to stop or avoid charges.

Search runtime logs for `[joke-generation]` and the request ID. Records include event, stage, elapsed/stage duration in milliseconds, current model, application call count and sanitized error codes. Model events: `attempt-failed` (logged as an error, with `model`, `step`, `reason` `provider`/`network`/`timeout`/`output`, `attemptMs`, and for provider errors `providerStatus` and `httpStatus`, the three digits from a `[NNN` marker only), `model-fallback` (`fromModel`, `toModel`), `fallback-skipped`, `chain-reordered` (a cooling model was moved back), `top-up` (`accepted`, `missing`), `selected` (`requestedCount`, `returnedCount`), and `taste-loaded` (counts only) or `taste-unavailable`. They exclude tokens, prompts, joke/context/taste text, user IDs, provider messages and raw provider exceptions. Unknown generation failures return a generic retry message; known quality/scarcity errors retain their helpful text. Heartbeats indicate an open connection, not model work or quality guarantees. Hosting/proxy buffering and authenticated live generation require separate deployment verification.

### Offline evaluation

Frozen synthetic fixtures demonstrate reproducible blind comparisons, failure/tie accounting and honest unknown telemetry. They do not establish humor, safety, originality or repair efficacy. No live quality comparison has been run. To compare two commits of the generator with blind ratings, see [Compare two versions of the generator](docs/joke-evaluation.md#compare-two-versions-of-the-generator); it has a free dry run, and its live step makes billable calls. The same document covers preparation, human-rating summaries and explicit trusted-adapter limitations.

```sh
ARTIFACTS="$(mktemp -d /tmp/joke-evaluation.XXXXXX)"
node --import tsx scripts/joke-evaluation/cli.ts prepare \
  --requests scripts/joke-evaluation/fixtures/requests.v1.json \
  --old scripts/joke-evaluation/fixtures/synthetic-old.v1.json \
  --new scripts/joke-evaluation/fixtures/synthetic-new.v1.json \
  --seed demo-v1 --out "$ARTIFACTS/packet"
```

## Deploying Firestore rules + indexes

The local `firestore.rules` and `firestore.indexes.json` are the source of truth. Two ways to push them:

- `npm run migrations` — migration `003-deploy-firestore-rules-and-indexes` deploys both, using the same `firebase-admin-credentials.json` as every other migration. Runs once; for a later rules or index change, add a migration with the next free number (`004` already exists) or use the command below.
- `npm run firestore:push` — ad-hoc deploy (or `npm run firestore:push -- --check` for a read-only diff of local vs deployed). Credentials come from `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY` (env or `.env`, same shape as `src/lib/admin.ts`) or fall back to `firebase-admin-credentials.json`.

Both are idempotent: in-sync rules are left untouched (and any push is verified by re-fetching the deployed ruleset), existing indexes are skipped. Index builds are async — dependent queries start working once each index leaves the BUILDING state in the Firebase console.
