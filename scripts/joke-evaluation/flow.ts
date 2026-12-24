/**
 * Captures the real generation flow of one checkout. The caller loads the
 * modules from that checkout (see `capture-flow` in cli.ts), so old and new
 * code run unchanged, each in its own process.
 */
import { performance } from 'node:perf_hooks';
import { digest } from './core';
import { UNKNOWN_TELEMETRY, captureSchema, outputFits, outputSchema, requestsSchema, type Capture, type CaptureRecord, type Input, type Telemetry } from './types';

type ModelRequest = { model?: unknown; system?: unknown; prompt?: unknown; output?: { schema?: { safeParse?: (value: unknown) => { success: boolean } } } };
type Generate = (request: ModelRequest) => Promise<unknown>;
export type FlowModules = {
  ai: { generate: Generate };
  generateJoke: (input: Input) => Promise<{ jokes: Array<{ jokeText: string; category: string }>; model: string }>;
  /** Clears the model cool-down, so one failure does not send later cases to a backup model. */
  resetModelHealth?: () => void;
};
export type FlowOptions = {
  variantId: string; revision: string; model: Capture['model']; temperature: number;
  /** Hard cap over the whole capture; every attempt counts, failed ones included. */
  maxModelCalls: number;
  /** `mock` is a dry run: canned answers, no model call. */
  kind: 'live' | 'mock';
  pauseMs?: number;
};
export type CapturedPrompt = { caseId: string; model: string; system: string; prompt: string };

/** Canned answers for a dry run: enough distinct jokes, all accepted. */
function dryAnswer(request: ModelRequest): unknown {
  const wantsRankings = request.output?.schema?.safeParse?.({ rankings: [] }).success === true;
  const numbers = Array.from({ length: 10 }, (_, index) => index);
  return { output: wantsRankings
    ? { rankings: numbers.map(index => ({ index, score: 8, reason: 'Dry run', safeForGeneralAudience: true, fitsRequest: true, original: true, premiseKey: `premise ${index}`, mechanismKey: `mechanism ${index}` })) }
    : { jokes: numbers.map(index => ({ hinge: `ending ${index}`, jokeText: `Dry run ${index}`, category: 'Test' })) } };
}

const tokens = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null);
const add = (total: number | null, value: number | null) => (total === null || value === null ? null : total + value);

export async function captureFlow(rawRequests: unknown, options: FlowOptions, modules: FlowModules): Promise<{ capture: Capture; prompts: CapturedPrompt[] }> {
  const requests = requestsSchema.parse(rawRequests);
  const live = options.kind === 'live';
  const base = captureSchema.parse({
    schemaVersion: 1, variantId: options.variantId, sourceCommit: options.revision, fixtureHash: digest(requests),
    model: options.model, temperature: options.temperature, captureKind: options.kind, adapterVersion: 'flow-v1',
    telemetryDefinition: { tokenSource: 'genkit usage', latencySource: 'wall clock around the flow' }, records: [],
  });
  const prompts: CapturedPrompt[] = [];
  const records: CaptureRecord[] = [];
  const original = modules.ai.generate;
  let totalCalls = 0;
  try {
    for (const item of requests.cases) {
      const input: Input = { ...item.input, model: options.model, temperature: options.temperature };
      if ((item.input.model ?? options.model) !== options.model || (item.input.temperature ?? options.temperature) !== options.temperature) throw new Error('Effective settings mismatch');
      const usage = { inputTokens: 0 as number | null, outputTokens: 0 as number | null, totalTokens: 0 as number | null };
      let calls = 0, exhausted = false, backup = false;
      modules.ai.generate = async request => {
        if (totalCalls >= options.maxModelCalls) { exhausted = true; throw new Error('Model budget exhausted'); }
        // Charged before the call, so a failed attempt counts too.
        calls++; totalCalls++;
        if (request.model !== options.model) backup = true;
        prompts.push({ caseId: item.caseId, model: String(request.model), system: String(request.system ?? ''), prompt: String(request.prompt ?? '') });
        let response: unknown;
        try { response = live ? await original.call(modules.ai, request) : dryAnswer(request); }
        finally {
          const reported = (response as { usage?: Record<string, unknown> } | undefined)?.usage;
          for (const field of ['inputTokens', 'outputTokens', 'totalTokens'] as const) usage[field] = add(usage[field], tokens(reported?.[field]));
        }
        return response;
      };
      let output: unknown, failure: string | undefined;
      const started = performance.now();
      modules.resetModelHealth?.();
      if (totalCalls >= options.maxModelCalls) exhausted = true;
      else try { output = { jokes: (await modules.generateJoke(structuredClone(input))).jokes }; } catch { failure = 'GENERATION_FAILED'; }
      const latencyMs = performance.now() - started;
      if (!calls && !exhausted) throw new Error('Model calls were not counted: the flow uses another ai instance');
      const telemetry: Telemetry = calls ? { ...usage, modelCalls: calls, latencyMs } : { ...UNKNOWN_TELEMETRY, modelCalls: 0 };
      const parsed = outputSchema.safeParse(output);
      if (exhausted) failure = 'MODEL_BUDGET_EXHAUSTED';
      else if (backup) failure = 'BACKUP_MODEL_USED';
      else if (!failure && (!parsed.success || !outputFits(input, parsed.data))) failure = 'INVALID_OUTPUT';
      const record = { caseId: item.caseId, inputHash: digest(input), telemetry };
      records.push(failure || !parsed.success ? { ...record, status: 'failure', errorCode: failure ?? 'INVALID_OUTPUT' } : { ...record, status: 'success', output: parsed.data });
      if (options.pauseMs && !exhausted) await new Promise(resolve => setTimeout(resolve, options.pauseMs));
    }
  } finally { modules.ai.generate = original; }
  return { capture: captureSchema.parse({ ...base, records }), prompts };
}
