import { z } from 'zod';

export const JOKE_GENERATION_LIMITS = {
  topicHintChars: 500,
  contextTextChars: 2000,
  prefilledJokes: 25,
  exemplarJokes: 25,
  recentGeneratedJokes: 12,
  avoidJokes: 8,
  libraryJokes: 1000,
  minCount: 1,
  maxCount: 5,
  defaultCount: 3,
  tasteSamples: 10,
  tasteLiked: 10,
  tasteDisliked: 10,
  tasteReasonChars: 200,
} as const;

/** `classic` asks for proven, already-existing jokes instead of new ones. */
export const JOKE_MODES = ['original', 'classic'] as const;
export type JokeMode = (typeof JOKE_MODES)[number];

/** Context/joke text rule shared by the API, the flow and the client. */
export const JokeTextSchema = z.string()
  .max(JOKE_GENERATION_LIMITS.contextTextChars)
  .refine(text => !!normalizeJokeKey(text), 'Joke text must not be empty.');

export const JokeVariationSchema = z.object({
  jokeText: JokeTextSchema,
  category: z.string().refine(category => !!category.trim(), 'Category must not be empty.'),
});
export type JokeVariation = z.infer<typeof JokeVariationSchema>;

/**
 * Terminal generation result (NDJSON `result` frame `output`, or JSON body).
 * `jokes` may be shorter than `requestedCount` when fewer candidates pass
 * the quality gates; `model` is the model that produced the candidates.
 */
export const GenerationResultSchema = z.object({
  jokes: z.array(JokeVariationSchema).min(JOKE_GENERATION_LIMITS.minCount).max(JOKE_GENERATION_LIMITS.maxCount),
  model: z.string().min(1),
  requestedCount: z.number().int().min(JOKE_GENERATION_LIMITS.minCount).max(JOKE_GENERATION_LIMITS.maxCount),
});
export type GenerationResult = z.infer<typeof GenerationResultSchema>;

/** Deterministic textual equivalence only; not semantic duplicate detection. */
export function normalizeJokeKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Preserve original text and first occurrence; callers validate input bounds. */
export function mergeUniqueJokeTexts(
  primary: readonly string[],
  secondary: readonly string[],
  cap: number,
): string[] {
  const result: string[] = [];
  const keys = new Set<string>();
  for (const text of [...primary, ...secondary]) {
    if (result.length >= cap) break;
    const key = normalizeJokeKey(text);
    if (!key || keys.has(key)) continue;
    keys.add(key);
    result.push(text);
  }
  return result;
}

const STOPWORDS = new Set(('a an the is are was were be been to of and or in on at for from with it its they theyre them their ' +
  'he hes she his her you your i im my me we our do does did dont doesnt didnt why what how who when where because ' +
  'that this so just never ever not no can cant will would ' +
  // Knock-knock frame: otherwise two short knock-knock jokes always look alike.
  'knock whos there').split(' '));
const NEAR_DUPLICATE_MIN_WORDS = 3;
const NEAR_DUPLICATE_SIMILARITY = 0.6;
/** Jokes that end on the same word need less overlap, but must share this many words that carry the premise. */
const SAME_ENDING_SIMILARITY = 0.3;
const SAME_ENDING_SHARED_WORDS = 2;
/** Stock phrasing: two jokes sharing only these and an ending are different jokes. */
const FRAME_WORDS = new Set(('joke jokes about but tell told ill say said ask asked try tried trying go went get got walk walks walked into ' +
  'then always too many some').split(' '));

/** Normalized key, content words and the last content word, so one text can be compared with many cheaply. */
export type JokeFingerprint = { key: string; words: ReadonlySet<string>; ending: string };

export function jokeFingerprint(text: string): JokeFingerprint {
  const key = normalizeJokeKey(text);
  const words = key.split(' ').filter(word => word && !STOPWORDS.has(word));
  return { key, words: new Set(words), ending: words.at(-1) ?? '' };
}

/** Shared content words over all content words, 0 to 1. */
export function jokeSimilarity(a: JokeFingerprint, b: JokeFingerprint): number {
  let shared = 0;
  for (const word of a.words) if (b.words.has(word)) shared++;
  const total = a.words.size + b.words.size - shared;
  return total ? shared / total : 0;
}

/** Same punchline word on the same premise, with the rest of the setup rewritten. */
function sharesPunchline(a: JokeFingerprint, b: JokeFingerprint, similarity: number): boolean {
  if (a.ending !== b.ending || similarity < SAME_ENDING_SIMILARITY) return false;
  return [...a.words].filter(word => word !== a.ending && b.words.has(word) && !FRAME_WORDS.has(word)).length >= SAME_ENDING_SHARED_WORDS;
}

/** Same joke reworded: content-word overlap, so retold classics match the user's saved copy. */
export function isNearDuplicateJoke(a: string | JokeFingerprint, b: string | JokeFingerprint): boolean {
  const left = typeof a === 'string' ? jokeFingerprint(a) : a;
  const right = typeof b === 'string' ? jokeFingerprint(b) : b;
  if (!left.key || !right.key) return false;
  if (left.key === right.key) return true;
  if (left.words.size < NEAR_DUPLICATE_MIN_WORDS || right.words.size < NEAR_DUPLICATE_MIN_WORDS) return false;
  const similarity = jokeSimilarity(left, right);
  return similarity >= NEAR_DUPLICATE_SIMILARITY || sharesPunchline(left, right, similarity);
}
