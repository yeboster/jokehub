import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  toast: vi.fn(), getJokeById: vi.fn(), addJoke: vi.fn(), importJokes: vi.fn(), updateJoke: vi.fn(), subscribe: vi.fn(), fetchAllRatings: vi.fn(),
  auth: { user: null as null | { uid: string }, loading: false },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('./AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/services/jokeService', () => ({ getJokeById: mocks.getJokeById, addJoke: mocks.addJoke, importJokes: mocks.importJokes, updateJoke: mocks.updateJoke }));
vi.mock('@/services/categoryService', () => ({ subscribeToUserCategories: mocks.subscribe }));
vi.mock('@/services/ratingService', () => ({ fetchAllRatingsForJoke: mocks.fetchAllRatings }));
import { JokeProvider, useJokes } from './JokeContext';

let container: HTMLDivElement; let root: Root;
let context: ReturnType<typeof useJokes>;
const capture = (value: ReturnType<typeof useJokes>) => { context = value; };
function Capture({ onValue }: { onValue: typeof capture }) { onValue(useJokes()); return null; }

beforeEach(async () => {
  vi.resetAllMocks(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.auth.user = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  container = document.createElement('div'); document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<JokeProvider><Capture onValue={capture} /></JokeProvider>); });
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('getJokeById', () => {
  it('returns null for a missing joke without a toast', async () => {
    mocks.getJokeById.mockResolvedValue(null);
    await expect(context.getJokeById('j1')).resolves.toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
  });
  it('rethrows a failed read without a toast, so the page can tell it from a missing joke', async () => {
    const failure = new Error('offline');
    mocks.getJokeById.mockRejectedValue(failure);
    await expect(context.getJokeById('j1')).rejects.toBe(failure);
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});

describe('fetchAllRatingsForJoke', () => {
  it('returns null on a failed read, so the page can tell it from a joke without ratings', async () => {
    mocks.fetchAllRatings.mockRejectedValue(new Error('offline'));
    await expect(context.fetchAllRatingsForJoke('j1')).resolves.toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't load the ratings" }));
  });
});

describe('category casing', () => {
  const user = { uid: 'u1' };
  beforeEach(async () => {
    mocks.auth.user = user;
    mocks.subscribe.mockImplementation((_uid: string, onUpdate: (categories: unknown[]) => void) => {
      onUpdate([{ id: 'c1', name: 'Animals', userId: 'u1' }, { id: 'c2', name: 'animals', userId: 'u1' }]);
      return () => {};
    });
    await act(async () => { root.render(<JokeProvider><Capture onValue={capture} /></JokeProvider>); });
  });
  it.each([
    ['an existing category in other casing', ' ANIMALS ', 'Animals'],
    ['a new category', 'Space', 'Space'],
  ])('saves a joke under %s', async (_name, given, saved) => {
    mocks.addJoke.mockResolvedValue('j1');
    await act(async () => { await context.addJoke({ text: 'A joke', category: given, source: 'AI Assistant' }); });
    expect(mocks.addJoke).toHaveBeenCalledWith({ text: 'A joke', category: saved, source: 'AI Assistant' }, 'u1');
  });
  it('imports rows under the existing casing, and new names under the first casing in the file', async () => {
    await act(async () => { await context.importJokes(['animals', 'Space', 'SPACE'].map(category => ({ text: category, category, funnyRate: 0 }))); });
    expect(mocks.importJokes.mock.calls[0][0].map((joke: { category: string }) => joke.category)).toEqual(['Animals', 'Space', 'Space']);
  });
  it('updates a joke under the existing casing and leaves other updates alone', async () => {
    await act(async () => { await context.updateJoke('j1', { category: 'animals' }); });
    await act(async () => { await context.updateJoke('j1', { source: 'Me' }); });
    expect(mocks.updateJoke.mock.calls.map(([, data]) => data)).toEqual([{ category: 'Animals' }, { source: 'Me' }]);
  });
});
