/**
 * Joke Studio batches: the generated jokes a user is reviewing on /add-joke.
 * Kept in `sessionStorage` per uid so a reload or a trip to a saved joke does
 * not lose them. Storage is best-effort: every access is guarded and the page
 * works without it.
 */
import { z } from 'zod';
import { JOKE_GENERATION_LIMITS, JOKE_MODES, mergeUniqueJokeTexts, type JokeMode } from '@/lib/jokeGenerationContract';
import { FeedbackVoteSchema, type FeedbackVote } from '@/lib/tasteProfile';

/** Past this many, batches whose jokes are all saved leave the list, oldest first. */
export const STUDIO_BATCH_LIMIT = 5;
/** Never more than this, unsaved jokes or not: the list is parsed and rendered whole. */
export const STUDIO_BATCH_MAX = 20;

const StudioJokeSchema = z.object({
  id: z.string().min(1),
  jokeText: z.string().min(1),
  category: z.string().min(1),
  status: z.enum(['idle', 'saving', 'saved']),
  savedJokeId: z.string().optional(),
  savedText: z.string().optional(),
  vote: FeedbackVoteSchema.nullable(),
  reason: z.string().optional(),
});
const StudioBatchSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string(),
  topicHint: z.string(),
  mode: z.enum(JOKE_MODES),
  model: z.string(),
  requestId: z.string().nullable(),
  requestedCount: z.number().int(),
  jokes: z.array(StudioJokeSchema),
});

export type StudioJokeStatus = 'idle' | 'saving' | 'saved';
export type StudioJoke = {
  id: string; jokeText: string; category: string; status: StudioJokeStatus;
  savedJokeId?: string;
  /** The text actually saved (an Edit may change it). */
  savedText?: string;
  vote: FeedbackVote | null; reason?: string;
};
export type StudioBatch = {
  id: string; createdAt: string; topicHint: string; mode: JokeMode; model: string;
  /** Server request id, sent with feedback so votes can be traced to a run. */
  requestId: string | null;
  requestedCount: number; jokes: StudioJoke[];
};
export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function studioBatchesKey(uid: string) { return `jokehub:studio-batches:${uid}`; }

export { sessionStorageOrNull } from '@/lib/browserStorage';

/**
 * Ids of cards whose save is still running in this tab. Module-level because a
 * save outlives the page: leaving the studio does not cancel the write.
 */
export const savesInFlight = new Set<string>();

export function readStoredBatches(storage: StorageLike | null, uid: string): StudioBatch[] {
  try {
    const raw = storage?.getItem(studioBatchesKey(uid));
    if (!raw) return [];
    const parsed = z.array(StudioBatchSchema).safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    // After a reload the outcome of an in-flight save is unknown; offering
    // Save again is safer than a card stuck on "Saving". A save this tab still
    // runs will report its outcome, so that card keeps waiting for it.
    return parsed.data.slice(0, STUDIO_BATCH_MAX).map(batch => ({
      ...batch,
      jokes: batch.jokes.map(joke => joke.status === 'saving' && !savesInFlight.has(joke.id) ? { ...joke, status: 'idle' as const } : joke),
    }));
  } catch {
    return [];
  }
}

export function writeStoredBatches(storage: StorageLike | null, uid: string, batches: StudioBatch[]) {
  try { storage?.setItem(studioBatchesKey(uid), JSON.stringify(batches)); } catch { /* best-effort */ }
}

/** Unsaved text in the studio's form. `jokeId` is the generated card it edits, if any. */
const StudioDraftSchema = z.object({ text: z.string(), category: z.string(), source: z.string(), jokeId: z.string().optional() });
export type StudioDraft = z.infer<typeof StudioDraftSchema>;

/** Also the draft's id in `savesInFlight` while the form saves. */
export function studioDraftKey(uid: string) { return `jokehub:studio-draft:${uid}`; }

/** Null while the draft is being saved: showing it again would invite a second save. */
export function readStoredDraft(storage: StorageLike | null, uid: string): StudioDraft | null {
  const key = studioDraftKey(uid);
  if (savesInFlight.has(key)) return null;
  try {
    const raw = storage?.getItem(key);
    const parsed = raw ? StudioDraftSchema.safeParse(JSON.parse(raw)) : null;
    return parsed?.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A blank draft removes the stored one. */
export function writeStoredDraft(storage: StorageLike | null, uid: string, draft: StudioDraft) {
  try {
    if (draft.text.trim() || draft.category.trim() || draft.source.trim()) storage?.setItem(studioDraftKey(uid), JSON.stringify(draft));
    else storage?.removeItem(studioDraftKey(uid));
  } catch { /* best-effort */ }
}

/** The assistant's controls, except the model, which is remembered across visits. */
const StudioSettingsSchema = z.object({
  topicHint: z.string().max(JOKE_GENERATION_LIMITS.topicHintChars),
  mode: z.enum(JOKE_MODES),
  count: z.union([z.literal(3), z.literal(5)]),
  temperature: z.number().min(0).max(2),
  useTasteProfile: z.boolean(),
});
export type StudioSettings = z.infer<typeof StudioSettingsSchema>;
export const DEFAULT_STUDIO_SETTINGS: StudioSettings = { topicHint: '', mode: 'original', count: 3, temperature: 0.8, useTasteProfile: true };

export function studioSettingsKey(uid: string) { return `jokehub:studio-settings:${uid}`; }

export function readStoredSettings(storage: StorageLike | null, uid: string): StudioSettings {
  try {
    const parsed = StudioSettingsSchema.safeParse(JSON.parse(storage?.getItem(studioSettingsKey(uid)) ?? 'null'));
    return parsed.success ? parsed.data : DEFAULT_STUDIO_SETTINGS;
  } catch {
    return DEFAULT_STUDIO_SETTINGS;
  }
}

export function writeStoredSettings(storage: StorageLike | null, uid: string, settings: StudioSettings) {
  try { storage?.setItem(studioSettingsKey(uid), JSON.stringify(settings)); } catch { /* best-effort */ }
}

/** Sign-out: drop every account's batches, form drafts and settings kept in this tab. */
export function clearAllStoredBatches(storage: Pick<Storage, 'key' | 'length' | 'removeItem'> | null) {
  try {
    if (!storage) return;
    const prefixes = [studioBatchesKey(''), studioDraftKey(''), studioSettingsKey('')];
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key && prefixes.some(prefix => key.startsWith(prefix))) keys.push(key);
    }
    keys.forEach(key => storage.removeItem(key));
  } catch { /* best-effort */ }
}

export function prependBatch(batches: StudioBatch[], batch: StudioBatch): StudioBatch[] {
  let extra = batches.length + 1 - STUDIO_BATCH_LIMIT;
  const kept = batches
    .reduceRight<StudioBatch[]>((newer, entry) => {
      if (extra > 0 && entry.jokes.every(joke => joke.status === 'saved')) { extra--; return newer; }
      return [entry, ...newer];
    }, []);
  return [batch, ...kept].slice(0, STUDIO_BATCH_MAX);
}

/** Whether the next batch would push out one with unsaved jokes. */
export function isBatchListFull(batches: StudioBatch[]): boolean {
  return batches.length >= STUDIO_BATCH_MAX && batches.every(batch => batch.jokes.some(joke => joke.status !== 'saved'));
}

/** Puts a removed batch back where it was: newest first. */
export function restoreBatch(batches: StudioBatch[], batch: StudioBatch): StudioBatch[] {
  if (batches.some(entry => entry.id === batch.id)) return batches;
  const older = batches.findIndex(entry => entry.createdAt <= batch.createdAt);
  return older === -1 ? [...batches, batch] : [...batches.slice(0, older), batch, ...batches.slice(older)];
}

/** Generated texts from the session's batches, newest first, for `recentGeneratedJokes`. */
export function recentGeneratedHistory(batches: StudioBatch[]): string[] {
  return mergeUniqueJokeTexts(
    batches.flatMap(batch => batch.jokes.map(joke => joke.jokeText)),
    [],
    JOKE_GENERATION_LIMITS.recentGeneratedJokes,
  );
}

/** Why a batch is short, or null when it is full. One sentence for the toast and the batch. */
export function shortBatchNotice(returned: number, requested: number): string | null {
  if (returned >= requested) return null;
  return `Only ${returned} of ${requested} passed the quality check, so the weaker ones were left out.`;
}

let idCounter = 0;
export function studioId(prefix: string) {
  idCounter = (idCounter + 1) % Number.MAX_SAFE_INTEGER;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
