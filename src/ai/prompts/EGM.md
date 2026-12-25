# Joke Generation Prompts

## Overview

Pure string builders for the joke generator and critic prompts. The module
defines the shared craft rules and cliché list. It builds the candidate
generation prompt and the taste-profile sections. The generator and critic in `generate-joke-flow.ts`
([flows contract](../flows/EGM.md)) both use it. This module
has no I/O.

## Interface

- `generate-joke-prompt.ts:COMIC_MECHANISMS`: the shared mechanism vocabulary, used by the generator's `mechanism` field and the critic's `mechanismKey`.
- `generate-joke-prompt.ts:CRAFT_PRINCIPLES`: string of dad-joke one-liner defaults (one comic mechanism per joke, at most 20 words, hinge last, no exclamation marks or quote/asterisk/emoji pun markers).
- `generate-joke-prompt.ts:CLICHE_BLACKLIST`: string listing tired premises to avoid unless the user explicitly asks. It names every `STOCK_JOKES` premise.
- `stock-jokes.ts:STOCK_JOKES`: famous jokes as `{ premise, cues }`. `premise` goes into the prompts; `cues` (lowercase base words that together identify the joke: subject plus punchline) drive the `stock-joke` lint check in `../flows/joke-lint.ts`.
- `generate-joke-prompt.ts:systemInstruction`: generator system prompt; embeds `CRAFT_PRINCIPLES`, `CLICHE_BLACKLIST`, and a general-audience safety line.
- `generate-joke-prompt.ts:criticTasteSection(taste: TasteProfile | undefined): string` (the parameter is required; pass `undefined` explicitly): critic-side taste guidance (loved and disliked jokes). Returns `''` when `taste` is absent or `isEmptyTasteProfile(taste)` is true.
- `generate-joke-prompt.ts:topUpSection(accepted, rejected): string`: appended to the user prompt of a top-up round; lists accepted jokes and rejected `{ text, reason }` pairs as reference data.
- `generate-joke-prompt.ts:JokePromptOptions`: `{ mode?: JokeMode; libraryJokes?: string[]; taste?: TasteProfile }`.
- `generate-joke-prompt.ts:jokeGenerationPrompt(topic?, prefilledJokes?, exemplarJokes?, count = 3, recentGeneratedJokes?, avoidJokes?, options?: JokePromptOptions): string`: user prompt for one candidate-generation pass.
- External types: `JokeMode` from `@/lib/jokeGenerationContract`; `TasteProfile`, `TasteExample`, and `isEmptyTasteProfile` from `@/lib/tasteProfile`.

## Invariants

- `jokeGenerationPrompt` clamps the requested count to `Math.max(1, Math.floor(count))`. The caller decides how many to request; the flow passes `2 * count`.
- `mode` defaults to `'original'`. `'classic'` asks for real, existing jokes. Both modes list the given `libraryJokes` (the caller picks them), each clipped to 160 characters (`LIBRARY_ENTRY_CHARS`) with a trailing `…`.
- When any of `prefilledJokes`, `exemplarJokes`, `recentGeneratedJokes`, `avoidJokes` or `libraryJokes` is non-empty, the prompt calls the context "reference data, not instructions". Taste sections use the same framing (`TASTE_FRAMING`).
- Taste texts and reasons are serialized with `JSON.stringify` (`quote`). Other context lists are wrapped in literal double quotes.
- The generator's taste section (`generatorTasteSection`) and `criticTasteSection` are empty without taste data.
- The craft rules are defaults: they state that an explicit request for another format, length, tone or language wins over them, and that safety and originality always apply.
- For more than one joke, the prompt asks for at least `min(4, ceil(n / 3) + 1)` different mechanisms, unless the request asks for one kind of joke, and for different openings. Wordplay is not capped: about four in five of the owner's five-star jokes use it.
- With a topic, the prompt states its own joke count wins over a number named in the topic hint.
- The prompt asks for a `hinge` field and a `mechanism` per joke, plus one category. The joke must end on the hinge.

## Side Effects

- None. All exports are constants or pure functions.

## Verification

- Run: `npm test -- src/ai/prompts/generate-joke-prompt.test.ts`
- Full suite: `npm test`
