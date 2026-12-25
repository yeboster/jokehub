# api

## Overview
Next.js App Router route handlers under `/api/*`. This directory has no source files of its own. Every handler authenticates for itself through `@/lib/auth`, using one of these helpers:
- `verifyApiToken`: shared API token only.
- `verifyRequestAuth`: API token or Firebase ID token.
- `requireUser` (`@/lib/userRouteGuard`): Firebase ID token only.

Handlers read JSON bodies with `readJson` (`@/lib/requestBody`): 64 KiB at most, 1 MiB for `generate-joke`. A larger body gets the same `400` as a body that is not valid JSON.

Handlers that throttle browser callers use the in-memory `@/lib/rateLimit`. On Vercel, `request.signal` only aborts on a client disconnect for routes with `supportsCancellation` in the root `vercel.json`. `generate-joke` and `explain-joke` are listed there by file path, so cancelling stops the paid model call; keep the paths in step when moving a route.

`explain-joke` and `generate-joke` also apply the app-wide daily AI cap (`@/lib/aiDailyCap`), which is off unless `JOKEHUB_AI_DAILY_LIMIT` is set.

## Subdirectories & Boundaries
- explain-joke: [./explain-joke/EGM.md](./explain-joke/EGM.md) - `POST`. Streams a Genkit explanation of the stored joke text and saves it on `jokes/{jokeId}` if the text did not change meanwhile. Uses `verifyRequestAuth`. Rate limit: 20 requests per 5 minutes, except for API-token callers.
- generate-joke: [./generate-joke/EGM.md](./generate-joke/EGM.md) - `POST`. Runs the joke-generation flow and responds with JSON, or with an NDJSON progress stream when requested. Uses `verifyRequestAuth`. Rate limit: 10 requests per 5 minutes, except for API-token callers. Client error text is limited to an allowlist.
- generated-joke-feedback: [./generated-joke-feedback/EGM.md](./generated-joke-feedback/EGM.md) - `POST`, `GET` and `DELETE` for per-user feedback on generated jokes, through `tasteStore`. POST uses `verifyRequestAuth`; GET and DELETE use `requireUser`.
- joke-samples: [./joke-samples/EGM.md](./joke-samples/EGM.md) - `GET`, `POST`, `PATCH` and `DELETE` for the user's own joke samples, through `tasteStore`. All handlers use `requireUser`.
- jokes: [./jokes/EGM.md](./jokes/EGM.md) - Server-to-server joke endpoints (`add`, `top`). Both use `verifyApiToken`.
