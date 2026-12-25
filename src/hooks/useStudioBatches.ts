"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  prependBatch, readStoredBatches, restoreBatch as putBack, sessionStorageOrNull, writeStoredBatches,
  type StudioBatch, type StudioJoke,
} from '@/lib/studioBatches';

type UpdateJokes = (matches: (joke: StudioJoke) => boolean, update: (joke: StudioJoke) => StudioJoke) => void;

/** The mounted studio's updater per uid, for saves that outlive the studio that started them. */
const mountedUpdaters = new Map<string, UpdateJokes>();

function applyUpdate(batches: StudioBatch[], ...[matches, update]: Parameters<UpdateJokes>) {
  return batches.map(batch => batch.jokes.some(matches)
    ? { ...batch, jokes: batch.jokes.map(joke => matches(joke) ? update(joke) : joke) }
    : batch);
}

/**
 * The session's generated batches for one uid, newest first, mirrored to
 * `sessionStorage`. Mount it under a uid-keyed parent: the initial read
 * happens once. Updates made after unmount reach the studio mounted since, or
 * else the stored batches, so a finished save is never forgotten.
 */
export function useStudioBatches(uid: string) {
  const [batches, setBatches] = useState<StudioBatch[]>(() => readStoredBatches(sessionStorageOrNull(), uid));
  // Handlers read the latest committed list without re-subscribing.
  const latest = useRef(batches);
  useLayoutEffect(() => {
    latest.current = batches;
  }, [batches]);

  useEffect(() => {
    writeStoredBatches(sessionStorageOrNull(), uid, batches);
  }, [uid, batches]);

  const addBatch = useCallback((batch: StudioBatch) => {
    setBatches(previous => prependBatch(previous, batch));
  }, []);

  const removeBatch = useCallback((batchId: string) => {
    setBatches(previous => previous.filter(batch => batch.id !== batchId));
  }, []);

  const restoreBatch = useCallback((batch: StudioBatch) => {
    setBatches(previous => putBack(previous, batch));
  }, []);

  const updateMounted = useCallback<UpdateJokes>((matches, update) => {
    setBatches(previous => applyUpdate(previous, matches, update));
  }, []);

  useLayoutEffect(() => {
    mountedUpdaters.set(uid, updateMounted);
    return () => { if (mountedUpdaters.get(uid) === updateMounted) mountedUpdaters.delete(uid); };
  }, [uid, updateMounted]);

  const updateJokes = useCallback<UpdateJokes>((matches, update) => {
    const mounted = mountedUpdaters.get(uid);
    if (mounted) { mounted(matches, update); return; }
    const storage = sessionStorageOrNull();
    const stored = readStoredBatches(storage, uid);
    // Nothing stored (signed out, blocked storage): do not write batches back.
    if (stored.length > 0) writeStoredBatches(storage, uid, applyUpdate(stored, matches, update));
  }, [uid]);

  const updateJoke = useCallback((jokeId: string, update: (joke: StudioJoke) => StudioJoke) => {
    updateJokes(joke => joke.id === jokeId, update);
  }, [updateJokes]);

  const findJoke = useCallback((jokeId: string) => {
    for (const batch of latest.current) {
      const joke = batch.jokes.find(entry => entry.id === jokeId);
      if (joke) return { batch, joke };
    }
    return null;
  }, []);

  return { batches, addBatch, removeBatch, restoreBatch, updateJoke, updateJokes, findJoke };
}
