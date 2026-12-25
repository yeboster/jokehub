# api/jokes/add

## Overview
Route handler for `POST /api/jokes/add`. A server-to-server endpoint for adding one joke through the Firebase Admin SDK on behalf of the configured "Jarvis" user. Source: `route.ts`.

## Interface
- `POST(request: NextRequest)` in `route.ts`.
  - Auth: `verifyApiToken(request)` from `@/lib/auth`. On failure it returns `{ error }` with `authResult.status ?? 401`.
  - Body (`AddJokeSchema`, zod): `text: string`, `category: string`, `source?: string`. All three are trimmed; `text` and `category` must not be blank.
  - `201` returns `{ id, text, category }`; `category` is the name the joke was saved under.
  - `400` returns `{ error: 'Invalid input' }` when the body is not valid JSON or is larger than 64 KiB, and `{ error: 'Invalid input', details }` when the schema check fails. Nothing is written.
  - `500` returns `{ error }` when `JOKEHUB_JARVIS_USER_ID` is unset, and `{ error: 'Could not add the joke.' }` when the write throws. The real error is only logged.

## Invariants
- Only callers with the shared API token are accepted (`verifyApiToken`). Firebase ID tokens are not accepted here.
- The joke's `userId` always comes from `process.env.JOKEHUB_JARVIS_USER_ID`, never from the request. When that variable is unset, the route returns `500` and writes nothing.
- New documents start with `funnyRate: 0`, `averageRating: 0`, `ratingCount: 0`, `ratingSum: 0`, `used: false`, `dateAdded: FieldValue.serverTimestamp()`, and `keywords` from `generateKeywords(text)` (`@/lib/text`).
- The joke is saved under the owner's existing category when only casing differs (`reuseCasing`, `@/lib/text`). A new category gets a `categories/{autoId}` document (`{ name, userId }`). Both writes share one transaction with the category read.
- When `source` is omitted or blank, it defaults to `'Jarvis AI'`.

## Side Effects
- Firestore transaction: reads the owner's `categories`, then creates a new `jokes/{autoId}` document and, for a new category, a `categories/{autoId}` document. The Admin SDK bypasses security rules, as the comment in `route.ts` notes.
- Logs to `console.error` when the env var is missing or the write fails.

## Verification
- Focused: `npm test -- src/app/api/jokes/add/route.test.ts`. Full suite: `npm test`
