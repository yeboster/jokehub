// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), collection: vi.fn(), set: vi.fn(), addCategory: vi.fn(), categories: vi.fn(), where: vi.fn(), transaction: vi.fn() }));
vi.mock('@/lib/auth', () => ({ verifyApiToken: mocks.auth }));
vi.mock('@/lib/admin', () => ({ adminDb: { collection: mocks.collection, runTransaction: mocks.transaction } }));
vi.mock('firebase-admin/firestore', () => ({ FieldValue: { serverTimestamp: () => 'now' } }));
import { POST } from './route';

const request = (body: string) => new NextRequest('http://localhost/api/jokes/add', { method: 'POST', body });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubEnv('JOKEHUB_JARVIS_USER_ID', 'jarvis');
  mocks.auth.mockResolvedValue({ success: true, userId: 'api-user', via: 'api-token' });
  // Documents are written through the transaction only.
  mocks.collection.mockImplementation((name: string) => ({ doc: () => ({ id: 'new-id', collection: name }), where: mocks.where }));
  mocks.where.mockReturnValue('own categories');
  mocks.categories.mockReturnValue([]);
  mocks.transaction.mockImplementation(async (run: (tx: unknown) => unknown) => run({
    get: async () => ({ docs: mocks.categories().map((data: unknown) => ({ data: () => data })) }),
    set: (ref: { collection: string }, data: unknown) => (ref.collection === 'categories' ? mocks.addCategory : mocks.set)(data),
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('POST /api/jokes/add', () => {
  it('rejects a body that is not valid JSON with 400 and writes nothing', async () => {
    const res = await POST(request('{not json'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid input' });
    expect(mocks.set).not.toHaveBeenCalled();
  });
  it('rejects an oversized body with 400 and writes nothing', async () => {
    const res = await POST(request(JSON.stringify({ text: 'x'.repeat(70_000), category: 'Work' })));
    expect(res.status).toBe(400);
    expect(mocks.set).not.toHaveBeenCalled();
  });
  it('never returns internal error text to the caller', async () => {
    mocks.transaction.mockRejectedValue(new Error('SECRET project path'));
    const res = await POST(request(JSON.stringify({ text: 'A joke', category: 'Work' })));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Could not add the joke.' });
  });
  it.each([['text', { text: ' \n', category: 'Work' }], ['category', { text: 'A joke', category: '  ' }]])('rejects a blank %s', async (_field, body) => {
    expect((await POST(request(JSON.stringify(body)))).status).toBe(400);
    expect(mocks.set).not.toHaveBeenCalled();
  });
  it('stores trimmed values, so the category matches the feed filter', async () => {
    await POST(request(JSON.stringify({ text: ' A joke\n', category: ' Work ', source: '  ' })));
    expect(mocks.set).toHaveBeenCalledWith(expect.objectContaining({ text: 'A joke', category: 'Work', source: 'Jarvis AI' }));
  });
  it('creates the joke from a valid body', async () => {
    const res = await POST(request(JSON.stringify({ text: 'A joke', category: 'Work' })));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 'new-id', text: 'A joke', category: 'Work' });
    expect(mocks.set).toHaveBeenCalledWith(expect.objectContaining({ userId: 'jarvis', text: 'A joke', source: 'Jarvis AI' }));
  });
  it('creates the category for the joke owner, so it shows up in their category list', async () => {
    mocks.categories.mockReturnValue([{ name: 'Animals', userId: 'jarvis' }]);
    await POST(request(JSON.stringify({ text: 'A joke', category: ' Work ' })));
    expect(mocks.where).toHaveBeenCalledWith('userId', '==', 'jarvis');
    expect(mocks.addCategory.mock.calls).toEqual([[{ name: 'Work', userId: 'jarvis' }]]);
  });
  it('saves under the existing category when only casing differs, and adds no second one', async () => {
    mocks.categories.mockReturnValue([{ name: 42 }, { name: 'Work', userId: 'jarvis' }]);
    const res = await POST(request(JSON.stringify({ text: 'A joke', category: 'work' })));
    expect(mocks.addCategory).not.toHaveBeenCalled();
    expect(mocks.set).toHaveBeenCalledWith(expect.objectContaining({ category: 'Work' }));
    expect(await res.json()).toMatchObject({ category: 'Work' });
  });
});
