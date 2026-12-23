/**
 * Single source of truth for the Google AI models offered in the app.
 *
 * Catalog checked against Google's model, pricing and deprecation pages on
 * 2026-12-23: Gemini Helium (stable since 2026-12-18) is the newest text model
 * with free input and output on the free tier; Gemini 4 Carbon and Neon are
 * paid only. 3.8/3.6 Flash and 3.5/3.1 Flash-Lite are stable. 3.7 Flash and
 * 3.5 Flash are no longer listed (the endpoint auto-routes them) and
 * 2.5 Flash is deprecated, so they are accepted only as legacy aliases.
 * Any `gemini-*` id is forwarded by `@genkit-ai/google-genai`, so ids the
 * installed plugin does not list still resolve.
 *
 * Gemma 4 (31B and 26B-A4B) is served by the same Gemini API key and plugin;
 * Google's pricing page lists it as free of charge on the free tier. The
 * plugin's Gemma config schema caps temperature at 1, so it gets maxTemperature.
 */
export type ThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';

export type GeminiModelInfo = {
  id: string;
  label: string;
  description: string;
  /**
   * Sent as `thinkingConfig.thinkingLevel`. Only set where it is known to be
   * supported; Flash-Lite models already work without it.
   */
  thinkingLevel?: ThinkingLevel;
  /** Upper bound applied to the requested temperature for this model only. */
  maxTemperature?: number;
};

export const GEMINI_MODEL_CATALOG = [
  { id: 'googleai/gemini-helium', label: 'Gemini Helium', description: 'Newest and smartest free model (default)', thinkingLevel: 'LOW' },
  { id: 'googleai/gemini-3.6-flash', label: 'Gemini 3.6 Flash', description: 'Best balance of wit and speed', thinkingLevel: 'LOW' },
  { id: 'googleai/gemini-3.8-flash', label: 'Gemini 3.8 Flash', description: 'Strong backup; can be busier', thinkingLevel: 'LOW' },
  { id: 'googleai/gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', description: 'Fastest and most reliable' },
  { id: 'googleai/gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite', description: 'Backup model; retires May 2027' },
  { id: 'googleai/gemma-4-31b-it', label: 'Gemma 4 31B', description: 'Free open model, larger', maxTemperature: 1 },
  { id: 'googleai/gemma-4-26b-a4b-it', label: 'Gemma 4 26B', description: 'Free open model, lighter (4B active)', maxTemperature: 1 },
] as const satisfies readonly GeminiModelInfo[];

export const GEMINI_MODELS = [
  'googleai/gemini-helium',
  'googleai/gemini-3.6-flash',
  'googleai/gemini-3.8-flash',
  'googleai/gemini-3.5-flash-lite',
  'googleai/gemini-3.1-flash-lite',
  'googleai/gemma-4-31b-it',
  'googleai/gemma-4-26b-a4b-it',
] as const satisfies readonly (typeof GEMINI_MODEL_CATALOG)[number]['id'][];

export type GeminiModel = (typeof GEMINI_MODELS)[number];

export const GEMINI_MODEL_LABELS: Record<GeminiModel, string> = Object.fromEntries(
  GEMINI_MODEL_CATALOG.map(model => [model.id, model.label]),
) as Record<GeminiModel, string>;

/**
 * Used for both joke generation and the critic that reviews the candidates.
 * The owner asked for the newest free-tier model on 2026-12-23.
 */
export const DEFAULT_GENERATE_MODEL: GeminiModel = 'googleai/gemini-helium';

/** Cheap, reliable model for explain-style follow-up calls. */
export const EXPLAIN_MODEL: GeminiModel = 'googleai/gemini-3.5-flash-lite';

/** Retired or routed ids that API callers may still send. */
export const LEGACY_MODEL_ALIASES: Readonly<Record<string, GeminiModel>> = {
  'googleai/gemini-3.7-flash': 'googleai/gemini-3.8-flash',
  'googleai/gemini-3.5-flash': 'googleai/gemini-3.6-flash',
  'googleai/gemini-2.5-flash': 'googleai/gemini-3.5-flash-lite',
};

/**
 * Order tried after the selected model fails: a strong model first, then
 * Flash-Lite as the reliable last resort. Helium is only reached when one of
 * the first two is itself the selected model.
 */
export const FALLBACK_ORDER: readonly GeminiModel[] = [
  'googleai/gemini-3.8-flash',
  'googleai/gemini-3.5-flash-lite',
  'googleai/gemini-helium',
];

export const MAX_MODEL_CHAIN = 3;

export function isGeminiModel(value: unknown): value is GeminiModel {
  return typeof value === 'string' && (GEMINI_MODELS as readonly string[]).includes(value);
}

/** Catalog id, or a legacy alias mapped to its replacement; otherwise null. */
export function resolveModelId(value: unknown): GeminiModel | null {
  if (isGeminiModel(value)) return value;
  if (typeof value === 'string' && Object.hasOwn(LEGACY_MODEL_ALIASES, value)) return LEGACY_MODEL_ALIASES[value];
  return null;
}

export function getModelInfo(model: GeminiModel): (typeof GEMINI_MODEL_CATALOG)[number] {
  return GEMINI_MODEL_CATALOG.find(entry => entry.id === model)!;
}

/** Selected model first, then the fallback order without duplicates, capped. */
export function modelChain(selected: GeminiModel): GeminiModel[] {
  return [selected, ...FALLBACK_ORDER.filter(model => model !== selected)].slice(0, MAX_MODEL_CHAIN);
}
