# api/explain-joke

## Overview
Route handler for `POST /api/explain-joke`. It streams an AI explanation of a stored joke from the `explainJoke` Genkit flow (`@/ai/flows/explain-joke-flow`), then saves the full explanation on the joke document. Source: `route.ts`.

## Interface
- `maxDuration = 60` (exported route segment config).
- `POST(request: NextRequest)` in `route.ts`.
  - Auth: `verifyRequestAuth(request)` from `@/lib/auth`, which accepts either the shared API token or a Firebase ID token. On failure it returns `{ error }` with `authResult.status ?? 401`.
  - Body (`ExplainJokeInputSchema`, zod): `{ jokeId: string }`, non-empty and without `/`. No other input is accepted.
  - `200` returns a `text/plain; charset=utf-8` stream of explanation chunks, with header `X-Content-Type-Options: nosniff`.
  - Error responses:

    | Status | Body | Condition |
    | --- | --- | --- |
    | `400` | `{ error: 'Invalid input' }` | Body is not valid JSON, or is larger than 64 KiB |
    | `400` | `{ error: 'Invalid input', details }` | Body fails the schema check |
    | `404` | `{ error: 'Joke not found' }` | No document for `jokeId` |
    | `422` | `{ error: 'Joke has no text to explain' }` | Stored `text` is missing or blank |
    | `429` | `{ error }` plus a `Retry-After` header | Rate limit exceeded |
    | `429` | `{ error, code: 'AI_DAILY_LIMIT' }` plus a `Retry-After` header | Daily AI cap reached |
    | `499` | None | The caller disconnected before the AI call started |
    | `500` | `{ error: 'Failed to get joke explanation.' }` | Any other thrown error; the real error is only logged |

- `RATE_LIMIT = { limit: 20, windowMs: 5 * 60_000 }` is module-private.

## Invariants
- The explained text is always read from Firestore (`jokes/{jokeId}.text`), never taken from the request.
- There is deliberately no ownership check: any authenticated caller may request an explanation for any joke. The comment in `route.ts` gives the reasons and cites audit §1.3.
- Callers whose `authResult.via` is not `'api-token'` are rate-limited with `rateLimit(rateLimitKeyFor(request, 'explain-joke', userId), RATE_LIMIT)`. API-token callers are exempt.
- The daily AI cap (`aiDailyCapResponse`) applies to every caller, API token included. It is checked last, right before the AI call, so refused requests do not count. If the cap cannot be checked, the route answers `500` and makes no AI call.
- The route checks that the joke exists before it generates or writes anything.
- The explanation is saved by `saveExplanation`, a transaction that updates the joke only if it still exists and its `text` is still the explained text. A joke deleted mid-stream is not recreated, and an edited joke does not get an explanation of its old text. It is saved only when the trimmed full explanation is non-empty.
- When the reader disconnects, the flow stream is cancelled and nothing is saved. Cancelling that stream also aborts the model call (`explain-joke-flow.ts`).
- An explanation that is not complete after `EXPLANATION_TIMEOUT_MS` (50 s) ends as a failed stream; the flow stream is cancelled and nothing is saved.
- A failed save is logged with `console.warn` and does not fail the stream.
- When the flow fails after the `200` stream has started, the error is logged, the stream is ended with `controller.error(error)` instead of a JSON error body, and no explanation is saved. The `500` row covers only errors thrown before the response is returned.

## Side Effects
- Firestore read: `adminDb.collection('jokes').doc(jokeId).get()`.
- Firestore transaction: re-reads the joke, then `update({ explanation })` through the Admin SDK, which bypasses security rules.
- One paid AI call per request: `explainJoke({ jokeText })`.
- Updates in-memory rate-limit state (`@/lib/rateLimit`) and, when `JOKEHUB_AI_DAILY_LIMIT` is set, the shared count in `serverUsage/aiDaily`.
- Logs with `console.warn` and `console.error`.

## Verification
- Focused: `npm test -- src/app/api/explain-joke/route.test.ts`. Full suite: `npm test`
