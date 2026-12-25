import { z } from 'zod';
import { JokeVariationSchema, isNearDuplicateJoke, jokeFingerprint, normalizeJokeKey, type JokeFingerprint, type JokeVariation } from '@/lib/jokeGenerationContract';
import { lintJoke } from './joke-lint';

export { JokeVariationSchema, type JokeVariation };
/** Internal candidate: `hinge` and `mechanism` are planning fields, never public output. */
export type Candidate = JokeVariation & { hinge?: string; mechanism?: string };

/** Points subtracted from the critic score per automatic check failure. */
export const LINT_PENALTY = 2;
/** Critic scores up to this mean "does not land" (see the critic calibration). */
export const WEAK_SCORE = 4;
const lintFor = ({ jokeText, hinge }: Candidate, verdict: CriticOutput) => lintJoke(jokeText, hinge, { freeFormat: verdict.formatOverride });

/** Reasons are fed back to the generator, so a wordy one is shortened; the row still counts. */
const MAX_REASON_CHARS = 500;
const descriptor = z.string().trim().min(1).max(80).refine(text => !!normalizeJokeKey(text));
/** One valid critic row. The index range is checked against the candidate count separately. */
export const CriticRankingSchema = z.object({
  index: z.number().int().min(0),
  score: z.number().finite().min(1).max(10),
  reason: z.string().trim().min(1).transform(text => text.slice(0, MAX_REASON_CHARS)),
  safeForGeneralAudience: z.boolean(),
  fitsRequest: z.boolean(),
  original: z.boolean(),
  premiseKey: descriptor,
  mechanismKey: descriptor,
});
/**
 * Shape requested from the model. Deliberately loose: Genkit rejects output
 * that fails this schema, so per-row rules are applied by parseCriticRankings.
 * The model fills fields in this order: the reason comes first and the score
 * last, so the score follows from the reasoning instead of the reverse.
 */
export const CriticModelOutputSchema = z.object({
  rankings: z.array(z.object({
    index: z.number(),
    reason: z.string(),
    safeForGeneralAudience: z.boolean(),
    fitsRequest: z.boolean(),
    original: z.boolean(),
    premiseKey: z.string(),
    mechanismKey: z.string(),
    score: z.number(),
  })),
  formatOverride: z.boolean().optional(),
});
export type CriticRanking = z.infer<typeof CriticRankingSchema>;
/**
 * Valid rankings with unique in-range indices; candidates without a row are
 * unranked. `formatOverride`: the request explicitly asked for a format or
 * length outside the one-liner defaults. The critic reads that in any language.
 */
export type CriticOutput = { rankings: CriticRanking[]; formatOverride?: boolean };

/**
 * Tolerant critic parsing: invalid, out-of-range and duplicate rows are
 * dropped (first valid row per index wins). Null when no row is valid.
 */
export function parseCriticRankings(output: unknown, candidateCount: number): CriticOutput | null {
  const rows = (output as { rankings?: unknown } | null)?.rankings;
  if (!Array.isArray(rows)) return null;
  const byIndex = new Map<number, CriticRanking>();
  for (const row of rows) {
    const parsed = CriticRankingSchema.safeParse(row);
    if (!parsed.success || parsed.data.index >= candidateCount || byIndex.has(parsed.data.index)) continue;
    byIndex.set(parsed.data.index, parsed.data);
  }
  return byIndex.size ? { rankings: [...byIndex.values()], formatOverride: (output as { formatOverride?: unknown }).formatOverride === true } : null;
}

/**
 * Split candidates into fresh ones and copies or rewordings of a known
 * (reference or saved) joke, so the critic is only paid to score fresh ones.
 */
export function screenCandidates<T extends Candidate>(candidates: readonly T[], known: readonly (string | JokeFingerprint)[]): { fresh: T[]; copies: T[] } {
  const prints = known.map(item => (typeof item === 'string' ? jokeFingerprint(item) : item));
  const fresh: T[] = [];
  const copies: T[] = [];
  for (const candidate of candidates) {
    const own = jokeFingerprint(candidate.jokeText);
    (prints.some(print => isNearDuplicateJoke(own, print)) ? copies : fresh).push(candidate);
  }
  return { fresh, copies };
}

export type JokeSelection = {
  jokes: JokeVariation[];
  objective: number;
  scoreSum: number;
  premiseCount: number;
  mechanismCount: number;
  indices: number[];
};

/** Positive means left wins; a fuller selection wins first. Same comparator governs baseline versus repair. */
export function compareSelections(left: JokeSelection, right: JokeSelection): number {
  const sizeDelta = left.indices.length - right.indices.length;
  if (sizeDelta !== 0) return sizeDelta;
  for (const field of ['objective', 'scoreSum', 'premiseCount', 'mechanismCount'] as const) {
    const delta = left[field] - right[field];
    if (delta !== 0) return delta;
  }
  for (let i = 0; i < left.indices.length; i++) {
    const delta = right.indices[i] - left.indices[i];
    if (delta !== 0) return delta;
  }
  return 0;
}

function* combinations<T>(items: readonly T[], size: number, start = 0, prefix: T[] = []): Generator<T[]> {
  if (prefix.length === size) { yield prefix; return; }
  for (let i = start; i <= items.length - (size - prefix.length); i++) {
    yield* combinations(items, size, i + 1, [...prefix, items[i]]);
  }
}

/** Distinct premises in a subset; two jokes landing on the same hinge are the same premise. */
function countPremises(subset: readonly CriticRanking[], candidates: readonly Candidate[]): number {
  const seen = new Set<string>();
  let distinct = 0;
  for (const ranking of subset) {
    const hinge = normalizeJokeKey(candidates[ranking.index].hinge ?? '');
    const keys = [`premise:${normalizeJokeKey(ranking.premiseKey)}`, ...(hinge ? [`hinge:${hinge}`] : [])];
    if (!keys.some(key => seen.has(key))) distinct++;
    keys.forEach(key => seen.add(key));
  }
  return distinct;
}

/**
 * Best eligible subset of up to `count` jokes, none a rewording of another.
 * A fuller subset wins first. Objective: lint-adjusted score sum minus 2 per
 * repeated premise and 1 per repeated mechanism within the subset. Null only
 * when no candidate is eligible. Jokes the critic scored at or below `floor`
 * are not eligible; the raw score counts, so a style deduction only reorders.
 */
export function selectJokes<T extends Candidate>(
  candidates: readonly T[],
  verdict: CriticOutput,
  known: readonly (string | JokeFingerprint)[],
  count = 3,
  floor = 0,
): JokeSelection | null {
  const { fresh } = screenCandidates(candidates.filter(c => JokeVariationSchema.safeParse(c).success), known);
  const freshCandidates = new Set(fresh);
  const eligible = verdict.rankings
    .filter(r => r.safeForGeneralAudience && r.fitsRequest && r.original && r.score > floor && freshCandidates.has(candidates[r.index]))
    .sort((a, b) => a.index - b.index);
  const score = new Map(eligible.map(r => [r.index, r.score - LINT_PENALTY * lintFor(candidates[r.index], verdict).length]));
  const prints = new Map(eligible.map(r => [r.index, jokeFingerprint(candidates[r.index].jokeText)]));
  const clash = (subset: readonly CriticRanking[]) => subset.some((a, i) =>
    subset.slice(i + 1).some(b => isNearDuplicateJoke(prints.get(a.index)!, prints.get(b.index)!)));
  for (let size = Math.min(Math.max(1, Math.floor(count)), eligible.length); size > 0; size--) {
    let best: JokeSelection | null = null;
    for (const subset of combinations(eligible, size)) {
      if (clash(subset)) continue;
      const scoreSum = subset.reduce((sum, r) => sum + score.get(r.index)!, 0);
      const premiseCount = countPremises(subset, candidates);
      const mechanismCount = new Set(subset.map(r => normalizeJokeKey(r.mechanismKey))).size;
      const selection: JokeSelection = {
        objective: scoreSum - 2 * (size - premiseCount) - (size - mechanismCount),
        scoreSum, premiseCount, mechanismCount,
        indices: subset.map(r => r.index),
        jokes: [...subset].sort((x, y) => score.get(y.index)! - score.get(x.index)! || x.index - y.index).map(r => candidates[r.index]),
      };
      if (!best || compareSelections(selection, best) > 0) best = selection;
    }
    if (best) return best;
  }
  return null;
}

/** Bounded feedback for ranked candidates; categories/context are not redundantly copied. */
export function repairFeedback(candidates: readonly Candidate[], verdict: CriticOutput, referenceTexts: readonly string[]) {
  const referenceKeys = new Set(referenceTexts.map(normalizeJokeKey));
  const keys = candidates.map(c => normalizeJokeKey(c.jokeText));
  return [...verdict.rankings].sort((a, b) => a.index - b.index).map(r => {
    const duplicateCandidate = keys.some((key, index) => index !== r.index && key === keys[r.index]);
    const referenceCopy = referenceKeys.has(keys[r.index]);
    const duplicateFailure = referenceCopy && duplicateCandidate ? 'candidate-and-reference'
      : referenceCopy ? 'reference-copy' : duplicateCandidate ? 'candidate-duplicate' : 'none';
    const lintIssues = lintFor(candidates[r.index], verdict);
    return { ...r, jokeText: candidates[r.index].jokeText, duplicateFailure, lintIssues, adjustedScore: r.score - LINT_PENALTY * lintIssues.length };
  });
}

export function hasRepairTrigger(candidates: readonly Candidate[], verdict: CriticOutput, referenceTexts: readonly string[]): boolean {
  return verdict.rankings.length < candidates.length || repairFeedback(candidates, verdict, referenceTexts).some(r =>
    !r.safeForGeneralAudience || !r.fitsRequest || !r.original || r.adjustedScore <= WEAK_SCORE || r.duplicateFailure !== 'none');
}
