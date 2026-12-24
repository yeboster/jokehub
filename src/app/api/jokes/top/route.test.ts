// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), top: vi.fn() }));
vi.mock('@/lib/auth', () => ({ verifyApiToken: mocks.auth }));
vi.mock('@/services/server/topJokes', () => ({ fetchTopJokes: mocks.top }));
import { GET } from './route';

const get = (query = '') => GET(new NextRequest(`http://localhost/api/jokes/top${query}`));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.auth.mockResolvedValue({ success: true, userId: 'api-user', via: 'api-token' });
  mocks.top.mockResolvedValue([{ id: 'j1', text: 'A joke' }]);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('GET /api/jokes/top', () => {
  it('returns the jokes with the query that was applied', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jokes: [{ id: 'j1', text: 'A joke' }], query: { limit: 10, minRating: 4 }, count: 1 });
  });
  it.each([
    ['?limit=abc&minRating=x', { limit: 10, minRating: 4 }],
    ['?limit=100000&minRating=9', { limit: 50, minRating: 5 }],
    ['?limit=-3&minRating=-1', { limit: 1, minRating: 0 }],
    ['?limit=5&minRating=4.5', { limit: 5, minRating: 4.5 }],
  ])('clamps %s', async (query, applied) => {
    await get(query);
    expect(mocks.top).toHaveBeenCalledWith(applied);
  });
  it('refuses a caller without the service token before reading', async () => {
    mocks.auth.mockResolvedValue({ success: false, status: 401, error: 'Invalid token' });
    const res = await get();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Invalid token' });
    expect(mocks.top).not.toHaveBeenCalled();
  });
  it('names a missing index without returning the Firestore message', async () => {
    mocks.top.mockRejectedValue(new Error('9 FAILED_PRECONDITION: The query requires an index: https://console.firebase.google.com/project/SECRET'));
    const res = await get();
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).toContain('Firestore index required');
    expect(body).not.toContain('SECRET');
  });
  it.each([['an Error', new Error('SECRET credentials')], ['a non-Error value', null]])('hides the details of %s', async (_name, thrown) => {
    mocks.top.mockRejectedValue(thrown);
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Could not load the top jokes.' });
  });
});
