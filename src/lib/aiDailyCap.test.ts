// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** One document with optimistic concurrency: a transaction whose read went stale runs again. */
const store = vi.hoisted(() => ({ data: undefined as Record<string, unknown> | undefined, version: 0, path: '', transactions: 0 }));
vi.mock('@/lib/admin', () => ({
  adminDb: {
    collection: (collection: string) => ({ doc: (id: string) => ({ path: `${collection}/${id}` }) }),
    runTransaction: async (run: (tx: unknown) => Promise<unknown>) => {
      store.transactions++;
      for (;;) {
        const readVersion = store.version;
        let write: Record<string, unknown> | undefined;
        const result = await run({
          get: async (ref: { path: string }) => { store.path = ref.path; const data = store.data; await Promise.resolve(); return { data: () => data }; },
          set: (_ref: unknown, data: Record<string, unknown>) => { write = data; },
        });
        if (store.version !== readVersion) continue;
        if (write) { store.data = write; store.version++; }
        return result;
      }
    },
  },
}));
import { aiDailyCapResponse } from './aiDailyCap';

beforeEach(() => {
  Object.assign(store, { data: undefined, version: 0, path: '', transactions: 0 });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-25T22:00:00.000Z'));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('aiDailyCapResponse', () => {
  it.each([['unset', undefined], ['empty', ''], ['blank', '  ']])('is off and never touches Firestore when the variable is %s', async (_name, value) => {
    vi.stubEnv('JOKEHUB_AI_DAILY_LIMIT', value);
    expect(await aiDailyCapResponse()).toBeNull();
    expect(store.transactions).toBe(0);
  });

  it('lets exactly the configured number of simultaneous requests through', async () => {
    vi.stubEnv('JOKEHUB_AI_DAILY_LIMIT', '3');
    const answers = await Promise.all(Array.from({ length: 10 }, () => aiDailyCapResponse()));
    expect(answers.filter(answer => answer === null)).toHaveLength(3);
    expect(store.data).toEqual({ day: '2026-12-25', count: 3 });
  });

  it('answers a refused request with a clear 429 that says when to come back', async () => {
    vi.stubEnv('JOKEHUB_AI_DAILY_LIMIT', '0');
    const response = await aiDailyCapResponse({ 'x-request-id': 'r1' });
    expect(response?.status).toBe(429);
    expect(response?.headers.get('Retry-After')).toBe('7200');
    expect(response?.headers.get('x-request-id')).toBe('r1');
    expect(await response?.json()).toEqual({
      error: 'Jokehub has reached its AI limit for today. It resets at midnight UTC.', code: 'AI_DAILY_LIMIT',
    });
  });

  it('starts again at midnight UTC', async () => {
    vi.stubEnv('JOKEHUB_AI_DAILY_LIMIT', '1');
    expect(await aiDailyCapResponse()).toBeNull();
    expect((await aiDailyCapResponse())?.status).toBe(429);
    vi.setSystemTime(new Date('2026-12-26T00:00:00.000Z'));
    expect(await aiDailyCapResponse()).toBeNull();
    expect(store.data).toEqual({ day: '2026-12-26', count: 1 });
  });

  // A typo must not silently remove the cap the owner asked for.
  it.each(['abc', '-1', '1.5', '1e3'])('refuses to run uncapped on the invalid limit %j', async value => {
    vi.stubEnv('JOKEHUB_AI_DAILY_LIMIT', value);
    await expect(aiDailyCapResponse()).rejects.toThrow('JOKEHUB_AI_DAILY_LIMIT');
    expect(store.transactions).toBe(0);
  });
});
