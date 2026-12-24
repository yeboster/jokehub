// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { prepare, validateCapture } from './core';
import { captureFlow, type FlowModules, type FlowOptions } from './flow';
import { rateBlind } from './rate';
import type { Requests } from './types';

const MODEL = 'googleai/gemini-helium';
const requests: Requests = { schemaVersion: 1, cases: [
  { caseId: 'one', dimensions: ['test'], input: { topicHint: 'trains', count: 3 } },
  { caseId: 'two', dimensions: ['test'], input: { topicHint: 'cats', count: 3, libraryJokes: ['Saved'] } },
] };
const options: FlowOptions = { variantId: 'new', revision: 'a'.repeat(40), model: MODEL, temperature: 1.1, maxModelCalls: 10, kind: 'live' };
const jokes = (n: number) => Array.from({ length: n }, (_, i) => ({ jokeText: `Joke ${i}`, category: 'Work' }));

/** Stand-in for a checkout: a flow that makes `calls` model calls through its own ai instance. */
function checkout(calls = 2, returned = 3, models: string[] = [MODEL]) {
  const generate = vi.fn(async (request: unknown) => { void request; return { usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }; });
  const ai = { generate } as unknown as FlowModules['ai'];
  const generateJoke = vi.fn(async () => {
    for (let i = 0; i < calls; i++) await ai.generate({ model: models[i % models.length], system: 'SYSTEM', prompt: `PROMPT ${i}` });
    return { jokes: jokes(returned), model: MODEL, requestedCount: 3 };
  });
  return { modules: { ai, generateJoke, resetModelHealth: vi.fn() }, generate, generateJoke };
}

describe('captureFlow', () => {
  it('runs every case through the checkout, counts calls and tokens, and yields a capture prepare accepts', async () => {
    const { modules, generate, generateJoke } = checkout();
    const { capture, prompts } = await captureFlow(requests, options, modules);
    expect(generateJoke).toHaveBeenNthCalledWith(2, { topicHint: 'cats', count: 3, libraryJokes: ['Saved'], model: MODEL, temperature: 1.1 });
    expect(capture.records.map(r => r.status)).toEqual(['success', 'success']);
    expect(capture.records[0].telemetry).toMatchObject({ modelCalls: 2, inputTokens: 20, outputTokens: 10, totalTokens: 30 });
    expect(prompts).toHaveLength(4);
    expect(prompts[0]).toEqual({ caseId: 'one', model: MODEL, system: 'SYSTEM', prompt: 'PROMPT 0' });
    expect(modules.ai.generate).toBe(generate); // The counter is removed afterwards.
    expect(modules.resetModelHealth).toHaveBeenCalledTimes(2);
    expect(validateCapture(requests, capture)).toEqual(capture);
  });
  it('stops at the call budget: no further model call, and unfinished cases are failures', async () => {
    const { modules, generate } = checkout();
    const { capture } = await captureFlow(requests, { ...options, maxModelCalls: 3 }, modules);
    expect(generate).toHaveBeenCalledTimes(3);
    expect(capture.records[0].status).toBe('success');
    expect(capture.records[1]).toMatchObject({ status: 'failure', errorCode: 'MODEL_BUDGET_EXHAUSTED' });
  });
  it('rejects a case answered by a backup model, which would not compare like with like', async () => {
    const { modules } = checkout(2, 3, [MODEL, 'googleai/gemini-3.8-flash']);
    const { capture } = await captureFlow(requests, options, modules);
    expect(capture.records[0]).toMatchObject({ status: 'failure', errorCode: 'BACKUP_MODEL_USED' });
  });
  it('keeps a flow error as a sanitized failure and unknown tokens as unknown', async () => {
    const { modules, generate } = checkout();
    generate.mockRejectedValue(new Error('PRIVATE provider detail'));
    const { capture } = await captureFlow(requests, options, modules);
    expect(capture.records[0]).toMatchObject({ status: 'failure', errorCode: 'GENERATION_FAILED', telemetry: { modelCalls: 1, inputTokens: null } });
    expect(JSON.stringify(capture)).not.toContain('PRIVATE');
  });
  it('aborts when the flow bypasses the counter, because the budget would not hold', async () => {
    const { modules, generateJoke } = checkout(0);
    await expect(captureFlow(requests, options, modules)).rejects.toThrow('not counted');
    expect(generateJoke).toHaveBeenCalledTimes(1);
  });
  it('a dry run never reaches the real model and is marked as a mock', async () => {
    const { modules, generate } = checkout();
    const { capture } = await captureFlow(requests, { ...options, kind: 'mock' }, modules);
    expect(generate).not.toHaveBeenCalled();
    expect(capture.captureKind).toBe('mock');
  });
});

describe('batch size rules', () => {
  const capture = async (returned: number) => (await captureFlow(requests, options, checkout(2, returned).modules)).capture;
  it('accepts a partial batch when the request has a count, and never more than the count', async () => {
    expect((await capture(2)).records[0].status).toBe('success');
    expect((await capture(4)).records[0]).toMatchObject({ status: 'failure', errorCode: 'INVALID_OUTPUT' });
  });
  it('still requires exactly three without a count', async () => {
    const strict: Requests = { schemaVersion: 1, cases: [{ caseId: 'one', dimensions: ['test'], input: {} }] };
    const { capture: short } = await captureFlow(strict, options, checkout(2, 2).modules);
    expect(short.records[0]).toMatchObject({ status: 'failure', errorCode: 'INVALID_OUTPUT' });
  });
});

describe('rateBlind', () => {
  const packet = async (oldCalls = 2) => {
    const old = (await captureFlow(requests, { ...options, variantId: 'old', maxModelCalls: oldCalls }, checkout().modules)).capture;
    const next = (await captureFlow(requests, options, checkout().modules)).capture;
    return prepare(requests, old, next, 'seed').blind;
  };
  const answers = (...values: string[]) => vi.fn(async () => values.shift() ?? 'q');
  it('collects one preference per case, asks again on a typo, and never reveals the variant', async () => {
    const shown: string[] = [];
    const ratings = await rateBlind(await packet(10), 'me', answers('x', 'a', 'tighter', 't', ''), line => shown.push(line));
    expect(ratings).toMatchObject({ ratingKind: 'human', rows: [{ raterId: 'me', preference: 'A', reason: 'tighter' }, { preference: 'tie' }] });
    expect(ratings.rows[1]).not.toHaveProperty('reason');
    expect(shown.join('\n')).toContain('Joke 0');
    expect(shown.join('\n')).not.toMatch(/\bold\b|\bnew\b/);
  });
  it('marks a case with a failed side unrateable without asking, and q keeps what was rated', async () => {
    const ask = answers('q');
    const ratings = await rateBlind(await packet(2), 'me', ask, () => {});
    expect(ratings.rows.every(row => row.preference === 'unrateable')).toBe(true);
    expect(ask.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
