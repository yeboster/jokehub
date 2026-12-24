import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Joke, UserRating } from '@/lib/types';

const mocks = vi.hoisted(() => ({
  getJokeById: vi.fn(), fetchAllRatingsForJoke: vi.fn(), submitUserRating: vi.fn(), toggleUsed: vi.fn(), toast: vi.fn(),
}));
// Stable objects: the page's load effect depends on them.
const stable = vi.hoisted(() => ({ auth: { user: { uid: 'u1' }, loading: false }, toaster: {} as { toast: unknown } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => stable.auth }));
vi.mock('@/contexts/JokeContext', () => ({ useJokes: () => mocks }));
vi.mock('@/services/ratingService', () => ({ ratingDocId: (jokeId: string, uid: string) => `${jokeId}_${uid}` }));
vi.mock('next/navigation', () => ({ useParams: () => ({ jokeId: 'j1' }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => Object.assign(stable.toaster, { toast: mocks.toast }) }));
import JokeShowPage from './page';

let container: HTMLDivElement; let root: Root;
const joke: Joke = { id: 'j1', userId: 'u2', text: 'A joke', category: 'Work', used: false, funnyRate: 0, dateAdded: new Date(0), averageRating: 4, ratingCount: 1 };
const ownRating: UserRating = { id: 'j1_u1', jokeId: 'j1', userId: 'u1', stars: 4, comment: 'My earlier comment', createdAt: new Date(0), updatedAt: new Date(0) };

async function flush() { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); }); }
const comment = () => container.querySelector<HTMLTextAreaElement>('#user-rating-comment');
const button = (name: string) => [...container.querySelectorAll('button')].find(node => node.textContent?.includes(name));

beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  mocks.getJokeById.mockResolvedValue(joke);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe('ratings that fail to load', () => {
  it('offers a retry instead of a blank form that would overwrite the saved rating', async () => {
    mocks.fetchAllRatingsForJoke.mockResolvedValueOnce(null).mockResolvedValueOnce([ownRating]);
    await act(async () => root.render(<JokeShowPage />));
    await flush();
    expect(container.textContent).toContain('A joke');
    expect(comment()).toBeNull();
    expect(container.textContent).not.toContain('No community feedback yet');

    const retry = button('Try again')!;
    retry.focus();
    await act(async () => retry.click());
    await flush();
    expect(comment()?.value).toBe('My earlier comment');
    expect(button('Update Rating')).toBeDefined();
    expect(mocks.getJokeById).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(document.body);
  });
  it('still shows an empty form when the joke has no ratings', async () => {
    mocks.fetchAllRatingsForJoke.mockResolvedValue([]);
    await act(async () => root.render(<JokeShowPage />));
    await flush();
    expect(comment()?.value).toBe('');
    expect(container.textContent).toContain('No community feedback yet');
  });
});
