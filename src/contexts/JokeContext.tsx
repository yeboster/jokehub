
"use client";

import type { Joke, Category, UserRating } from '@/lib/types';
import type React from 'react';
import { createContext, useContext, useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from './AuthContext';
import * as jokeService from '@/services/jokeService';
import * as categoryService from '@/services/categoryService';
import * as ratingService from '@/services/ratingService';
import { DEFAULT_FILTERS, filtersEqual, hasActiveFilters, stillMatchesFilters } from '@/lib/jokeFilters';
import { reuseCasing } from '@/lib/text';
import type { QueryDocumentSnapshot } from 'firebase/firestore';

export type FilterParams = jokeService.FilterParams;

/** How long a list stays good enough to show again without asking the server. */
const HELD_LIST_MAX_AGE_MS = 15 * 60 * 1000;

interface JokeContextProps {
  jokes: Joke[] | null;
  /**
   * The filter set `jokes` was fetched for, or null before any fetch has
   * landed. The provider lives in the root layout, so `jokes` survives a
   * client-side navigation: a page compares this against its own filters to
   * tell "my results" from "the previous page's results, still in state".
   */
  loadedFilters: FilterParams | null;
  /**
   * Why the last initial fetch failed, or null. Separate from `jokes`, which
   * the failing fetch sets to `[]` so the page stops painting skeletons: an
   * empty list and a failed load look identical from the outside, and the
   * pages were reporting a network failure as "no jokes match your filters".
   *
   * Only initial fetches set it. A failed "load more" keeps the pages the user
   * already has and is reported by the error toast alone.
   */
  jokesError: string | null;
  categories: Category[] | null;
  hasMoreJokes: boolean;
  loadingInitialJokes: boolean;
  loadingMoreJokes: boolean;
  loadingCategories: boolean;
  /** Resolves to the new joke's id. Announces failures only; the caller announces success. */
  addJoke: (newJokeData: { text: string; category: string; source?: string; funnyRate?: number }) => Promise<string | undefined>;
  importJokes: (importedJokesData: Omit<Joke, 'id' | 'used' | 'dateAdded' | 'userId'>[]) => Promise<void>;
  toggleUsed: (id: string, currentUsedStatus: boolean) => Promise<void>;
  getJokeById: (jokeId: string) => Promise<Joke | null>;
  updateJoke: (jokeId: string, updatedData: Partial<Omit<Joke, 'id' | 'dateAdded' | 'userId' | 'keywords'>>) => Promise<void>;
  deleteJoke: (jokeId: string) => Promise<void>;
  loadJokesWithFilters: (filters: FilterParams) => Promise<void>;
  /**
   * For a page being opened: keeps the held list, with every page already
   * loaded, when it still answers `filters` for this user. Returns false when
   * it does not, and the caller has to load.
   */
  resumeJokes: (filters: FilterParams) => boolean;
  loadMoreFilteredJokes: () => Promise<void>;
  submitUserRating: (
    jokeId: string,
    stars: number,
    comment?: string
  ) => Promise<ratingService.RatingAggregates | undefined>;
  /** Null when the read failed (already announced); an empty list means no ratings. */
  fetchAllRatingsForJoke: (jokeId: string) => Promise<UserRating[] | null>;
}

const JokeContext = createContext<JokeContextProps | undefined>(undefined);

export const JokeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [jokes, setJokes] = useState<Joke[] | null>(null);
  const [loadedFilters, setLoadedFilters] = useState<FilterParams | null>(null);
  const [jokesError, setJokesError] = useState<string | null>(null);
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [loadingInitialJokes, setLoadingInitialJokes] = useState<boolean>(true);
  const [loadingMoreJokes, setLoadingMoreJokes] = useState<boolean>(false);
  const [loadingCategories, setLoadingCategories] = useState<boolean>(true);
  const [hasMoreJokes, setHasMoreJokes] = useState<boolean>(true);

  const lastVisibleJokeDocRef = useRef<QueryDocumentSnapshot | null>(null);
  const activeFiltersRef = useRef<FilterParams>(DEFAULT_FILTERS);
  /**
   * Monotonic id for joke fetches. Every `fetchJokesInternal` call claims the
   * next id; once it resolves it applies its result only if it is still the
   * newest request. Without this, a slow response from an old filter set can
   * land after a newer one and overwrite it.
   */
  const jokeRequestIdRef = useRef(0);
  /**
   * Newest request id per fetch kind. The loading flags are per-kind, so each
   * one must be cleared by the newest request of *its own* kind — otherwise a
   * superseded fetch can leave its spinner stuck on forever.
   */
  const newestRequestByKindRef = useRef<{ initial: number; more: number }>({ initial: 0, more: 0 });
  /**
   * Whether the "the rating filter is running on the client" notice has been
   * given. Once per provider lifetime: the condition holds for every page of
   * every rating-filtered fetch until the index is deployed, and a toast per
   * page would be noise about something the user cannot act on.
   */
  const ratingDegradeNoticeShownRef = useRef(false);

  /** What `jokes` answers, for `resumeJokes`. Null while loading, after a failure, or once out of date. */
  const heldListRef = useRef<{ filters: FilterParams; uid: string | undefined; loadedAt: number } | null>(null);
  const latestJokesRef = useRef(jokes);
  useLayoutEffect(() => {
    latestJokesRef.current = jokes;
  }, [jokes]);

  const { toast } = useToast();
  const { user, loading: authLoading } = useAuth();

  // A personal list goes with its owner. The pages refetch on their own when
  // the user changes; this covers the list held while another page is open.
  useEffect(() => {
    const held = heldListRef.current;
    if (authLoading || held?.filters.scope !== 'user' || held.uid === user?.uid) return;
    heldListRef.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- drops data that belongs to the previous auth state, as the categories effect below does.
    setJokes(null);
    setLoadedFilters(null);
  }, [authLoading, user]);

  useEffect(() => {
    if (authLoading) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset categories to null while waiting for auth state, so consumers can distinguish "loading" from "loaded with []".
      setCategories(null);
      setLoadingCategories(true);
      return;
    }
    if (!user) {
      // No authenticated user -> no user-scoped categories to subscribe to.
      // Explicit empty state when signed out; distinct from "still loading".
      setCategories([]);
      setLoadingCategories(false);
      return;
    }
    // Drop the previous user's categories while the new subscription loads —
    // otherwise a user switch briefly shows the old account's category list as
    // if it were loaded.
    setCategories(null);
    setLoadingCategories(true);
    const unsubscribe = categoryService.subscribeToUserCategories(
      user.uid,
      (newCategories) => {
        setCategories(newCategories);
        setLoadingCategories(false);
      },
      (error) => {
        console.error('Error in category subscription (JokeContext):', error);
        toast({ title: "Couldn't load your categories", description: error.message, variant: 'destructive' });
        setCategories([]);
        setLoadingCategories(false);
      }
    );
    return () => unsubscribe();
  }, [authLoading, user, toast]);

  const fetchJokesInternal = useCallback(async (filters: FilterParams, isLoadMore: boolean) => {
    const requestId = ++jokeRequestIdRef.current;
    const kind = isLoadMore ? 'more' : 'initial';
    newestRequestByKindRef.current[kind] = requestId;
    const isStale = () => requestId !== jokeRequestIdRef.current;
    const ownsLoadingFlag = () => newestRequestByKindRef.current[kind] === requestId;
    if (!isLoadMore) heldListRef.current = null;

    if (filters.scope === 'user' && !user) {
      setJokes([]);
      if (!isLoadMore) setLoadedFilters(filters);
      // Not a failure: an empty list is the correct answer for a signed-out
      // visitor asking for their own jokes, so a previous failure's message
      // must not survive into it.
      if (!isLoadMore) setJokesError(null);
      setHasMoreJokes(false);
      if (isLoadMore) setLoadingMoreJokes(false); else setLoadingInitialJokes(false);
      return;
    }

    if (isLoadMore) {
      setLoadingMoreJokes(true);
    } else {
      // Deliberately keeps the current `jokes` in place. Blanking them to null
      // made `jokes === null` mean both "never loaded" and "reloading", so the
      // pages' first-paint spinner fired on every filter change and tore down
      // the whole page. Consumers render their loading state off
      // `loadingInitialJokes`; `jokes === null` now means "no list yet" only.
      //
      // Cleared at the start of the attempt, so a retry does not render the
      // previous failure over its own in-flight skeletons.
      setJokesError(null);
      setLoadingInitialJokes(true);
      lastVisibleJokeDocRef.current = null;
    }

    try {
      const {
        jokes: newJokes,
        lastVisible,
        hasMore: newHasMore,
        ratingFilterDegraded,
      } = await jokeService.fetchJokes(
        filters,
        user?.uid,
        isLoadMore ? lastVisibleJokeDocRef.current : undefined
      );

      // A newer fetch started while this one was in flight — drop the result
      // rather than clobbering the newer filter set's jokes/cursor.
      if (isStale()) return;

      // Not a failure — the jokes below are real and the band was applied, so
      // this stays out of `jokesError`, which the feed reads as "we could not
      // load anything". A polite toast (the variant decides sensitivity; see
      // the conventions block in use-toast) says the one thing the user would
      // otherwise find puzzling: pages that come back short.
      if (ratingFilterDegraded && !ratingDegradeNoticeShownRef.current) {
        ratingDegradeNoticeShownRef.current = true;
        toast({
          title: 'Rating filter limited',
          description: 'Pages may come back short while this filter runs without its index.',
        });
      }

      if (isLoadMore) {
        setJokes((prevJokes) => (prevJokes ? [...prevJokes, ...newJokes] : newJokes));
      } else {
        setJokes(newJokes);
        // Stamped with the result, not at request time, so it always describes
        // the list currently in `jokes` — and only the newest request gets here.
        setLoadedFilters(filters);
        setJokesError(null);
        heldListRef.current = { filters, uid: user?.uid, loadedAt: Date.now() };
      }

      lastVisibleJokeDocRef.current = lastVisible;
      setHasMoreJokes(newHasMore);
    } catch (error) {
      if (isStale()) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Firestore errors surface via `.message`/`.code`; unknown narrows too aggressively for the toast branch.
      const err = error as any;
      console.error('Error fetching jokes (JokeContext):', err);
      toast({ title: "Couldn't load jokes", description: err.message || 'Please try again.', variant: 'destructive' });
      if (!isLoadMore) {
        setJokes([]);
        setLoadedFilters(filters);
        // `setLoadedFilters` above stays exactly where it was — it is what
        // stops a failed fetch painting skeletons forever. This records *why*
        // the now-empty list is empty, which `jokes: []` alone cannot say.
        setJokesError(err.message || 'Could not load jokes.');
        // Not after a failed "load more": there are more jokes, and the button
        // is the way to try again.
        setHasMoreJokes(false);
      }
    } finally {
      // A stale response must not clear the spinner belonging to the fetch
      // that superseded it.
      if (ownsLoadingFlag()) {
        if (isLoadMore) setLoadingMoreJokes(false);
        else setLoadingInitialJokes(false);
      }
    }
  }, [user, toast]);

  const loadJokesWithFilters = useCallback(
    async (filters: FilterParams) => {
      activeFiltersRef.current = filters; 
      await fetchJokesInternal(filters, false); 
    },
    [fetchJokesInternal] 
  );
  
  const resumeJokes = useCallback((filters: FilterParams) => {
    const held = heldListRef.current;
    return !!held
      && !!latestJokesRef.current?.length
      && filtersEqual(held.filters, filters)
      && (filters.scope !== 'user' || held.uid === user?.uid)
      && Date.now() - held.loadedAt < HELD_LIST_MAX_AGE_MS;
  }, [user]);

  /** Applies a saved change to the held list, and drops the joke if it left the results. */
  const patchHeldJoke = useCallback((jokeId: string, changes: Partial<Joke>) => {
    const filters = activeFiltersRef.current;
    if (!latestJokesRef.current?.some((j) => j.id === jokeId)) {
      // It may match the filters now, and only the server knows where it goes.
      if (hasActiveFilters({ ...filters, scope: DEFAULT_FILTERS.scope })) heldListRef.current = null;
      return;
    }
    const keep = stillMatchesFilters(changes, filters);
    setJokes((prevJokes) => prevJokes && (keep
      ? prevJokes.map((j) => (j.id === jokeId ? { ...j, ...changes } : j))
      : prevJokes.filter((j) => j.id !== jokeId)));
  }, []);

  const loadMoreFilteredJokes = useCallback(async () => {
    if (!hasMoreJokes || loadingMoreJokes) return; 
    await fetchJokesInternal(activeFiltersRef.current, true);
  }, [fetchJokesInternal, hasMoreJokes, loadingMoreJokes]); 


  // Fetching is page-owned: each page calls `loadJokesWithFilters` with exactly
  // the query it renders (see /jokes and the home page). The provider
  // deliberately has no auto-fetch effect — it used to race every consumer's
  // own fetch and made the detail/edit pages pay for a list they never show.

  const handleApiCall = useCallback(
    async <T,>(
      apiCall: () => Promise<T>,
      // `null` means "this caller announces its own success" — see the
      // conventions block in `use-toast.ts`. Exactly one layer announces.
      success: { title: string; description: string } | null
    ): Promise<T | undefined> => {
      if (!user) {
        toast({
          title: 'Sign in required',
          description: 'Log in to do that.',
          variant: 'destructive',
        });
        return undefined;
      }
      try {
        const result = await apiCall();
        if (success) {
          toast(success);
        }
        return result;
      } catch (error) {
        // A non-Error throw (a string, a rejected value) must not turn into a
        // second TypeError here and mask the original failure.
        const message = error instanceof Error ? error.message : String(error);
        console.error('API call error (JokeContext):', error);
        // These two stay silent here — the callers surface them in context
        // (form validation for the category, the rules error for permissions).
        if (!(message.includes('Category name cannot be empty') || message.includes('permission denied'))) {
          toast({ title: 'Something went wrong', description: message || 'Please try again.', variant: 'destructive' });
        }
        throw error;
      }
    },
    [user, toast]
  );

  // Every write goes through `reuseCasing` against these: generated jokes and
  // CSV rows bring their own category names, which the combobox never sees.
  // Same source and order as `useUserCategories`, so both pick the same casing.
  const knownCategories = useMemo(() => (categories ?? []).map((category) => category.name), [categories]);

  // No list reload: the mounted page owns its list. A brand-new joke can't be
  // spliced into a filtered, paginated list without re-running the query
  // (nothing here knows whether it matches the active filters), so the held
  // list is marked out of date and /jokes asks again. No success toast either: the add page stays put and
  // announces the save itself, with a link to the new joke.
  const addJoke = useCallback(
    async (newJokeData: { text: string; category: string; source?: string; funnyRate?: number }) => {
       if (!user) throw new Error("User not authenticated for adding joke.");
       const id = await handleApiCall(
         () => jokeService.addJoke({ ...newJokeData, category: reuseCasing(newJokeData.category, knownCategories) }, user.uid),
         null
       );
       heldListRef.current = null;
       return id;
    },
    [handleApiCall, user, knownCategories]
  );

  const importJokes = useCallback(
    async (importedJokesData: Omit<Joke, 'id' | 'used' | 'dateAdded' | 'userId'>[]) => {
      if (!user) throw new Error("User not authenticated for importing jokes.");
      // Names new to the user follow the first casing in the file.
      const known = [...knownCategories];
      const jokesToImport = importedJokesData.map((joke) => {
        const category = reuseCasing(joke.category, known);
        if (!known.includes(category)) known.push(category);
        return { ...joke, category };
      });
      // No success toast and no list reload: csv-import owns the reporting
      // (its per-row accounting toast names imported vs. skipped rows, which a
      // bare "Processed N jokes." would pre-empt and contradict), and /manage
      // renders no joke list to refresh.
      // A failed import may still have written some rows.
      heldListRef.current = null;
      await handleApiCall(() => jokeService.importJokes(jokesToImport, user.uid), null);
      heldListRef.current = null;
    },
    [handleApiCall, user, knownCategories]
  );

  const toggleUsed = useCallback(
    async (id: string, currentUsedStatus: boolean) => { 
      if (!user) throw new Error("User not authenticated for toggling joke status.");
      await handleApiCall(
        () => jokeService.toggleJokeUsed(id, user.uid),
        { title: 'Joke updated', description: currentUsedStatus ? 'Marked as unused.' : 'Marked as used.' }
      );
      patchHeldJoke(id, { used: !currentUsedStatus });
    },
    [handleApiCall, patchHeldJoke, user]
  );

  const getJokeById = useCallback(
    // `null` means the joke does not exist. A failed read is rethrown, not
    // turned into `null`, so the calling page can show its own failure copy
    // instead of "not found", and only that page shows a toast.
    async (jokeId: string): Promise<Joke | null> => {
      try {
        return await jokeService.getJokeById(jokeId);
      } catch (error) {
        console.error('Error in getJokeById (JokeContext):', error);
        throw error;
      }
    },
    []
  );
  
  const updateJoke = useCallback(
    async (jokeId: string, changes: Partial<Omit<Joke, 'id' | 'dateAdded' | 'userId' | 'keywords'>>) => {
      if (!user) throw new Error("User not authenticated for updating joke.");
      const updatedData = changes.category === undefined
        ? changes
        : { ...changes, category: reuseCasing(changes.category, knownCategories) };
      await handleApiCall(
        () => jokeService.updateJoke(jokeId, updatedData, user.uid),
        { title: 'Joke saved', description: 'Your changes are live.' }
      );
      // Patch the one joke that changed instead of refetching the whole list
      // (as `toggleUsed` does).
      patchHeldJoke(jokeId, updatedData);
    },
    [handleApiCall, patchHeldJoke, user, knownCategories]
  );

  const deleteJoke = useCallback(
    async (jokeId: string) => {
        if (!user) throw new Error("User not authenticated for deleting a joke.");
        await handleApiCall(
          () => jokeService.deleteJoke(jokeId, user.uid),
          { title: 'Joke deleted', description: 'It and its ratings are gone.' }
        );
        setJokes((prevJokes) => (prevJokes ? prevJokes.filter((j) => j.id !== jokeId) : null));
    },
    [handleApiCall, user]
  );

  const submitUserRating = useCallback(
    async (jokeId: string, stars: number, comment?: string) => {
      if (!user) throw new Error("User not authenticated for submitting rating.");
      // No list reload: the rating transaction returns the new aggregates, so
      // the one joke that changed is patched in place (as `toggleUsed` does)
      // and the caller can apply the same values to its own copy.
      const aggregates = await handleApiCall(
        () => ratingService.submitUserRating(jokeId, stars, user.uid, comment),
        // `null`: the detail page distinguishes a new rating from an updated
        // one and the context cannot.
        null
      );
      if (aggregates) {
        patchHeldJoke(jokeId, aggregates);
      }
      return aggregates;
    },
    [handleApiCall, patchHeldJoke, user]
  );

  const fetchAllRatingsForJoke = useCallback(
    async (jokeId: string): Promise<UserRating[] | null> => {
      try {
        return await ratingService.fetchAllRatingsForJoke(jokeId);
      } catch (error) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- collection-group queries surface heterogeneous Firestore error shapes; unknown loses the log/console access pattern.
            const err = error as any;
            console.error('Error fetching all ratings in context:', err);
            toast({ title: "Couldn't load the ratings", description: 'Please try again.', variant: 'destructive' });
            return null;
          }
    },
    [toast]
  );

  const value: JokeContextProps = {
    jokes,
    loadedFilters,
    jokesError,
    categories,
    hasMoreJokes,
    loadingInitialJokes,
    loadingMoreJokes,
    loadingCategories,
    addJoke,
    importJokes,
    toggleUsed,
    getJokeById,
    updateJoke,
    deleteJoke,
    loadJokesWithFilters,
    resumeJokes,
    loadMoreFilteredJokes,
    submitUserRating,
    fetchAllRatingsForJoke,
  };

  return <JokeContext.Provider value={value}>{children}</JokeContext.Provider>;
};

export const useJokes = (): JokeContextProps => {
  const context = useContext(JokeContext);
  if (context === undefined) {
    throw new Error('useJokes must be used within a JokeProvider');
  }
  return context;
};

    
