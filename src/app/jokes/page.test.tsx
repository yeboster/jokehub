import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: { user: null as null | { uid: string }, loading: false },
  query: '', router: { push: vi.fn() }, toast: vi.fn(),
  jokes: { fetchJokes: vi.fn(), addJoke: vi.fn(), toggleJokeUsed: vi.fn(), updateJoke: vi.fn(), deleteJoke: vi.fn() },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router, useSearchParams: () => new URLSearchParams(mocks.query) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => <a href={href} {...props}>{children}</a> }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/services/jokeService', () => mocks.jokes);
vi.mock('@/services/categoryService', () => ({ subscribeToUserCategories: () => () => {} }));
vi.mock('@/services/ratingService', () => ({}));
import { JokeProvider, useJokes } from '@/contexts/JokeContext';
import BackToFeedButton from '@/components/joke/BackToFeedButton';
import JokesPage from './page';

let container: HTMLDivElement; let root: Root;
let context: ReturnType<typeof useJokes>;
const capture = (value: typeof context) => { context = value; };
/** Stands in for any page but the feed; the provider stays mounted, as in the root layout. */
function JokePage({ onValue }: { onValue: typeof capture }) { onValue(useJokes()); return <BackToFeedButton />; }
const joke = (id: string, userId = 'u1') => ({ id, text: `Joke ${id}`, category: 'Work', used: false, funnyRate: 0, userId, dateAdded: new Date(0) });
const page = (prefix: string, hasMore: boolean) => ({ jokes: [joke(`${prefix}1`), joke(`${prefix}2`)], lastVisible: { id: prefix }, hasMore, ratingFilterDegraded: false });

async function settle(fn: () => void = () => {}) { await act(async () => { fn(); }); }
const feed = () => settle(() => root.render(<JokeProvider><JokesPage /></JokeProvider>));
const leave = () => settle(() => root.render(<JokeProvider><JokePage onValue={capture} /></JokeProvider>));
const button = (text: string) => [...container.querySelectorAll('button')].find(el => el.textContent?.includes(text));
const shown = () => [...container.querySelectorAll('a[href^="/joke/"]')].map(el => el.getAttribute('href')!.slice('/joke/'.length));
const clickBack = () => settle(() => {
  const link = container.querySelector('a')!;
  link.addEventListener('click', event => event.preventDefault());
  link.click();
});
/** The feed with two pages loaded, left at 900px for a joke's page. */
async function leaveLongFeed() {
  mocks.jokes.fetchJokes.mockResolvedValueOnce(page('a', true)).mockResolvedValueOnce(page('b', true));
  await feed();
  await settle(() => button('Load More')!.click());
  expect(shown()).toEqual(['a1', 'a2', 'b1', 'b2']);
  vi.stubGlobal('scrollY', 900);
  await leave();
  mocks.jokes.fetchJokes.mockClear();
}

beforeEach(async () => {
  vi.resetAllMocks(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('scrollTo', vi.fn());
  vi.spyOn(console, 'error').mockImplementation(() => {});
  sessionStorage.clear();
  mocks.auth.user = { uid: 'u1' }; mocks.query = '';
  mocks.jokes.fetchJokes.mockResolvedValue(page('fresh', false));
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await settle(() => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('coming back to the feed', () => {
  it('keeps the loaded pages and the position, and loads more from there', async () => {
    await leaveLongFeed();
    await clickBack();
    await feed();
    expect(shown()).toEqual(['a1', 'a2', 'b1', 'b2']);
    expect(mocks.jokes.fetchJokes).not.toHaveBeenCalled();
    expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 900 }));
    await settle(() => button('Load More')!.click());
    expect(mocks.jokes.fetchJokes.mock.calls[0][2]).toEqual({ id: 'b' });
    expect(shown()).toEqual(['a1', 'a2', 'b1', 'b2', 'fresh1', 'fresh2']);
  });
  it('restores the position for the browser Back button too', async () => {
    await leaveLongFeed();
    window.history.replaceState(null, '', '/jokes');
    await settle(() => window.dispatchEvent(new PopStateEvent('popstate')));
    await feed();
    expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 900 }));
  });
  it('opens at the top from any other link', async () => {
    await leaveLongFeed();
    await feed();
    expect(shown()).toHaveLength(4);
    expect(window.scrollTo).not.toHaveBeenCalled();
  });
  it.each([
    ['a joke was added', async () => { mocks.jokes.addJoke.mockResolvedValue('new'); await settle(() => { void context.addJoke({ text: 'x', category: 'Work' }); }); }],
    ['the filters differ', async () => { mocks.query = 'search=cat'; }],
    ['the list is old', async () => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60 * 60 * 1000 }); }],
  ])('asks again when %s, without jumping down the page', async (_name, change) => {
    await leaveLongFeed();
    await clickBack();
    await change();
    await feed();
    expect(mocks.jokes.fetchJokes).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual(['fresh1', 'fresh2']);
    expect(window.scrollTo).not.toHaveBeenCalled();
  });
  it('asks again after a failed load', async () => {
    mocks.jokes.fetchJokes.mockRejectedValueOnce(new Error('offline'));
    await feed(); await leave(); await feed();
    expect(shown()).toEqual(['fresh1', 'fresh2']);
  });
  it("never shows one account's collection to the next", async () => {
    mocks.query = 'scope=user';
    await leaveLongFeed();
    mocks.auth.user = { uid: 'u2' };
    await leave();
    expect(context.jokes).toBeNull();
    await feed();
    expect(mocks.jokes.fetchJokes.mock.calls[0][1]).toBe('u2');
    expect(shown()).toEqual(['fresh1', 'fresh2']);
  });
  it.each([
    ['usageStatus=unused', () => context.toggleUsed('b1', false), ['a1', 'a2', 'b2']],
    ['categories=Work', () => context.updateJoke('b1', { category: 'Puns' }), ['a1', 'a2', 'b2']],
    ['search=joke', () => context.updateJoke('b1', { text: 'Something else' }), ['a1', 'a2', 'b2']],
    ['', () => context.updateJoke('b1', { category: 'Puns' }), ['a1', 'a2', 'b1', 'b2']],
    ['', () => context.deleteJoke('a1'), ['a2', 'b1', 'b2']],
  ])('drops only a joke that left the results (%s)', async (query, change, expected) => {
    mocks.query = query;
    await leaveLongFeed();
    await settle(() => { void change(); });
    await feed();
    expect(shown()).toEqual(expected);
    expect(mocks.jokes.fetchJokes).not.toHaveBeenCalled();
  });
  it('asks again when a joke it does not hold may match its filters now', async () => {
    mocks.query = 'usageStatus=unused';
    await leaveLongFeed();
    await settle(() => { void context.toggleUsed('b1', false); });
    await settle(() => { void context.toggleUsed('b1', true); });
    await feed();
    expect(mocks.jokes.fetchJokes).toHaveBeenCalledTimes(1);
  });
});

it('offers Load More again after a page failed to load', async () => {
  mocks.jokes.fetchJokes.mockResolvedValueOnce(page('a', true)).mockRejectedValueOnce(new Error('offline'));
  await feed();
  await settle(() => button('Load More')!.click());
  expect(container.textContent).not.toContain('Showing all');
  await settle(() => button('Load More')!.click());
  expect(shown()).toEqual(['a1', 'a2', 'fresh1', 'fresh2']);
});

it('works when the browser blocks site data', async () => {
  const session = Object.getOwnPropertyDescriptor(window, 'sessionStorage')!;
  Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => { throw new Error('blocked'); } });
  try {
    await feed();
    expect(shown()).toEqual(['fresh1', 'fresh2']);
    await leave();
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/jokes');
  } finally { Object.defineProperty(window, 'sessionStorage', session); }
});

