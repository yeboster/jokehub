// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), rate: vi.fn(), explain: vi.fn(), doc: vi.fn(), get: vi.fn(), txGet: vi.fn(), update: vi.fn(), cap: vi.fn(),
}));
vi.mock('@/ai/flows/explain-joke-flow', () => ({ explainJoke: mocks.explain }));
vi.mock('@/lib/auth', () => ({ verifyRequestAuth: mocks.auth }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rate, rateLimitKeyFor: () => 'key' }));
vi.mock('@/lib/aiDailyCap', () => ({ aiDailyCapResponse: mocks.cap }));
vi.mock('@/lib/admin', () => ({
  adminDb: {
    collection: () => ({ doc: mocks.doc }),
    runTransaction: (run: (tx: unknown) => unknown) => run({ get: mocks.txGet, update: (_ref: unknown, data: unknown) => mocks.update(data) }),
  },
}));
import { POST, maxDuration } from './route';

const request = (body: string, signal?: AbortSignal) =>
  new NextRequest('http://localhost/api/explain-joke', { method: 'POST', body, signal });
const explain = () => POST(request(JSON.stringify({ jokeId: 'j1' })));
const snapshot = (text: unknown, exists = true) => ({ exists, get: (field: string) => (field === 'text' ? text : undefined) });
const bytes = (text: string) => new TextEncoder().encode(text);

/** A flow stream the test feeds by hand; `cancelled` records the reason it was stopped. */
function manualSource() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const cancelled = vi.fn();
  const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; }, cancel: cancelled });
  mocks.explain.mockResolvedValue(stream);
  return { send: (text: string) => controller.enqueue(bytes(text)), end: () => controller.close(), fail: (e: Error) => controller.error(e), cancelled };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.auth.mockResolvedValue({ success: true, userId: 'u1', via: 'id-token' });
  mocks.rate.mockReturnValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.cap.mockResolvedValue(null);
  mocks.doc.mockReturnValue({ get: mocks.get });
  mocks.get.mockResolvedValue(snapshot('A joke'));
  mocks.txGet.mockResolvedValue(snapshot('A joke'));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('POST /api/explain-joke', () => {
  it('streams the explanation of the stored text and saves it', async () => {
    const source = manualSource();
    const res = await explain();
    source.send('It is '); source.send('a pun.'); source.end();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('It is a pun.');
    expect(mocks.explain.mock.calls[0][0]).toEqual({ jokeText: 'A joke' });
    expect(mocks.update).toHaveBeenCalledWith({ explanation: 'It is a pun.' });
  });

  it.each([
    ['rejected credentials', () => mocks.auth.mockResolvedValue({ success: false, status: 401, error: 'Invalid' }), 401],
    ['a spent rate limit', () => mocks.rate.mockReturnValue({ allowed: false, retryAfterSeconds: 9 }), 429],
    ['a missing joke', () => mocks.get.mockResolvedValue(snapshot(undefined, false)), 404],
    ['a joke without text', () => mocks.get.mockResolvedValue(snapshot('  ')), 422],
  ])('answers %s without calling the model', async (_name, arrange, status) => {
    arrange();
    expect((await explain()).status).toBe(status);
    expect(mocks.explain).not.toHaveBeenCalled();
    // Only requests that reach the model count towards the daily cap.
    expect(mocks.cap).not.toHaveBeenCalled();
  });

  it.each(['id-token', 'api-token'])('applies the daily AI cap to %s callers', async via => {
    mocks.auth.mockResolvedValue({ success: true, userId: 'u1', via });
    const capped = Response.json({ error: 'cap' }, { status: 429 });
    mocks.cap.mockResolvedValue(capped);
    expect(await explain()).toBe(capped);
    expect(mocks.explain).not.toHaveBeenCalled();
  });

  it('does not call the model when the cap cannot be checked', async () => {
    mocks.cap.mockRejectedValue(new Error('SECRET firestore'));
    const res = await explain();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to get joke explanation.' });
    expect(mocks.explain).not.toHaveBeenCalled();
  });

  it.each([
    ['malformed JSON', '{not json'],
    ['a missing id', '{}'],
    ['an id that is a path', JSON.stringify({ jokeId: 'j1/private/doc' })],
  ])('rejects %s with 400 before reading Firestore', async (_name, body) => {
    const res = await POST(request(body));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Invalid input');
    expect(mocks.doc).not.toHaveBeenCalled();
  });

  it('never returns internal error text to the caller', async () => {
    mocks.get.mockRejectedValue(new Error('SECRET project-id credentials path'));
    const res = await explain();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to get joke explanation.' });
  });

  it('stops the model stream and saves nothing when the reader disconnects', async () => {
    const source = manualSource();
    const res = await explain();
    const reader = res.body!.getReader();
    source.send('Half an expl');
    await reader.read();
    await reader.cancel();
    await vi.waitFor(() => expect(source.cancelled).toHaveBeenCalled());
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('does not call the model for a request that is already aborted', async () => {
    const controller = new AbortController();
    mocks.get.mockImplementation(async () => { controller.abort(); return snapshot('A joke'); });
    await POST(request(JSON.stringify({ jokeId: 'j1' }), controller.signal));
    expect(mocks.explain).not.toHaveBeenCalled();
  });

  it('ends a stalled explanation before the platform limit, without saving it', async () => {
    vi.useFakeTimers();
    const source = manualSource();
    const res = await explain();
    source.send('Half');
    const outcome = res.text().then(() => 'completed', () => 'failed');
    await vi.advanceTimersByTimeAsync(maxDuration * 1000);
    expect(await Promise.race([outcome, Promise.resolve('hanging')])).toBe('failed');
    expect(source.cancelled).toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fails the stream and saves nothing when the model fails midway', async () => {
    const source = manualSource();
    const res = await explain();
    source.send('Half');
    source.fail(new Error('provider'));
    await expect(res.text()).rejects.toThrow();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each([
    ['was edited', snapshot('A different joke')],
    ['was deleted', snapshot(undefined, false)],
  ])('does not save the explanation when the joke %s meanwhile', async (_name, current) => {
    mocks.txGet.mockResolvedValue(current);
    const source = manualSource();
    const res = await explain();
    source.send('It is a pun.'); source.end();
    expect(await res.text()).toBe('It is a pun.');
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('still completes the response when saving fails', async () => {
    mocks.txGet.mockRejectedValue(new Error('unavailable'));
    const source = manualSource();
    const res = await explain();
    source.send('It is a pun.'); source.end();
    expect(await res.text()).toBe('It is a pun.');
  });
});
