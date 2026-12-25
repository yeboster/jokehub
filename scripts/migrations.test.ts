// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import migrateOwnerRatings from '../migrations/001-owner-ratings-to-joke-ratings';
import migrateKeywords from '../migrations/002-add-keywords-to-jokes';

type Data = Record<string, unknown>;

/** The few Firestore calls the migrations make, with the real limits on write batches. */
function fakeFirestore(seed: Record<string, Record<string, Data>>) {
  const collections = new Map(Object.entries(seed).map(([name, docs]) => [name, new Map(Object.entries(docs))]));
  const docsOf = (name: string) => collections.get(name) ?? collections.set(name, new Map()).get(name)!;
  const update = (docs: Map<string, Data>, id: string, data: Data) => {
    if (!docs.has(id)) throw new Error(`No document to update: ${id}`);
    docs.set(id, { ...docs.get(id), ...data });
  };
  const collection = (name: string) => {
    const docs = docsOf(name);
    const ref = (id: string) => ({
      id,
      set: async (data: Data) => { docs.set(id, data); },
      update: async (data: Data) => update(docs, id, data),
      apply: (data: Data) => update(docs, id, data),
    });
    const query = (filters: [string, unknown][], max = Infinity) => ({
      where: (field: string, _op: string, value: unknown) => {
        if (value === undefined) throw new Error(`Value for "${field}" is undefined`);
        return query([...filters, [field, value]], max);
      },
      limit: (count: number) => query(filters, count),
      get: async () => {
        const found = [...docs].filter(([, data]) => filters.every(([field, value]) => data[field] === value)).slice(0, max);
        return { empty: !found.length, size: found.length, docs: found.map(([id, data]) => ({ id, ref: ref(id), data: () => data })) };
      },
    });
    return { ...query([]), doc: ref, add: async (data: Data) => { docs.set(`auto-${docs.size}`, data); } };
  };
  const batch = () => {
    const writes: (() => void)[] = [];
    let committed = false;
    return {
      update: (target: { apply(data: Data): void }, data: Data) => {
        if (committed) throw new Error('Cannot modify a WriteBatch that has been committed.');
        writes.push(() => target.apply(data));
      },
      commit: async () => {
        if (committed) throw new Error('Cannot modify a WriteBatch that has been committed.');
        if (writes.length > 500) throw new Error('Too many writes in one batch.');
        committed = true;
        writes.forEach(write => write());
      },
    };
  };
  return { db: { collection, batch } as unknown as Firestore, docsOf };
}

beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); });

describe('001 owner ratings', () => {
  it('stores the owner rating where the app looks for it, with totals the app can continue from', async () => {
    const { db, docsOf } = fakeFirestore({
      jokes: { j1: { userId: 'owner', funnyRate: 4 } },
      jokeRatings: { j1_other: { jokeId: 'j1', userId: 'other', stars: 5 } },
    });
    await migrateOwnerRatings(db);
    expect(docsOf('jokeRatings').get('j1_owner')).toMatchObject({ jokeId: 'j1', userId: 'owner', stars: 4, comment: null });
    expect(docsOf('jokes').get('j1')).toMatchObject({ averageRating: 4.5, ratingCount: 2, ratingSum: 9 });
  });
  it('keeps a rating the owner already gave', async () => {
    const { db, docsOf } = fakeFirestore({
      jokes: { j1: { userId: 'owner', funnyRate: 4 } },
      jokeRatings: { legacy: { jokeId: 'j1', userId: 'owner', stars: 2 } },
    });
    await migrateOwnerRatings(db);
    expect([...docsOf('jokeRatings').keys()]).toEqual(['legacy']);
    expect(docsOf('jokes').get('j1')).toMatchObject({ averageRating: 2, ratingCount: 1, ratingSum: 2 });
  });
  it('skips jokes without an owner rating or an owner instead of stopping', async () => {
    const { db, docsOf } = fakeFirestore({
      jokes: { unrated: { userId: 'owner', funnyRate: 0 }, orphan: { funnyRate: 3 }, j1: { userId: 'owner', funnyRate: 5 } },
    });
    await migrateOwnerRatings(db);
    expect([...docsOf('jokeRatings').keys()]).toEqual(['j1_owner']);
    expect(docsOf('jokes').get('orphan')).toEqual({ funnyRate: 3 });
  });
  it('does nothing on an empty database', async () => {
    const { db, docsOf } = fakeFirestore({});
    await migrateOwnerRatings(db);
    expect(docsOf('jokeRatings').size).toBe(0);
  });
});

describe('002 keywords', () => {
  it.each([0, 1, 499, 500, 1200])('adds keywords to all of %i jokes', async count => {
    const jokes = Object.fromEntries(Array.from({ length: count }, (_, i) => [`j${i}`, { text: 'Why, a FAKE noodle?' }]));
    const { db, docsOf } = fakeFirestore({ jokes });
    await migrateKeywords(db);
    const migrated = [...docsOf('jokes').values()];
    expect(migrated).toHaveLength(count);
    for (const joke of migrated) expect(joke.keywords).toEqual(['why', 'fake', 'noodle']);
  });
  it('leaves jokes alone that have keywords already or no text', async () => {
    const { db, docsOf } = fakeFirestore({ jokes: { done: { text: 'A joke', keywords: ['kept'] }, empty: { category: 'Work' } } });
    await migrateKeywords(db);
    expect(docsOf('jokes').get('done')).toEqual({ text: 'A joke', keywords: ['kept'] });
    expect(docsOf('jokes').get('empty')).toEqual({ category: 'Work' });
  });
});
