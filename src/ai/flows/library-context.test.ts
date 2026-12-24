// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { closestLibraryJokes, libraryForPrompt, prepareLibrary } from './library-context';

const cat = 'My cat runs a small business. Mostly mouse pads.';
const bread = 'The baker quit. He was tired of making so little dough.';
const train = 'Trains hate gossip. They always lose track.';
const library = prepareLibrary([train, bread, cat]);

describe('libraryForPrompt', () => {
  it('original mode with a topic lists only saved jokes about that topic', () => {
    expect(libraryForPrompt(library, 'original', 'jokes about cats')).toEqual([cat]);
    expect(libraryForPrompt(library, 'original', 'submarine')).toEqual([]);
  });
  it('ignores request words such as "jokes" that say nothing about the subject', () => {
    expect(libraryForPrompt(prepareLibrary(['A joke walks home.']), 'original', 'funny jokes about bread')).toEqual([]);
  });
  it.each([undefined, '', '  '])('original mode without a topic (%j) lists a bounded newest-first sample', topic => {
    const many = prepareLibrary(Array.from({ length: 100 }, (_, i) => `Saved ${i}`));
    const listed = libraryForPrompt(many, 'original', topic);
    expect(listed).toHaveLength(40);
    expect(listed[0]).toBe('Saved 0');
  });
  it('classic mode still lists the whole library', () => {
    const many = prepareLibrary(Array.from({ length: 100 }, (_, i) => `Saved ${i}`));
    expect(libraryForPrompt(many, 'classic', 'cats')).toHaveLength(100);
  });
});

describe('closestLibraryJokes', () => {
  it('finds a saved joke with the same punchline word even when the wording differs', () => {
    expect(closestLibraryJokes([{ jokeText: 'Why did the pizza chef resign? Not enough dough.', category: 'Food', hinge: 'dough' }], library)).toEqual([bread]);
  });
  it('finds similar wording without a hinge, and nothing for unrelated candidates', () => {
    expect(closestLibraryJokes([{ jokeText: 'Trains never gossip because they lose track.', category: 'Work' }], library)).toEqual([train]);
    expect(closestLibraryJokes([{ jokeText: 'Submarines have deep thoughts.', category: 'Work', hinge: 'deep thoughts' }], library)).toEqual([]);
  });
  it('lists each saved joke once and at most two per candidate', () => {
    const doughs = prepareLibrary(Array.from({ length: 5 }, (_, i) => `Baker number${i} needs dough`));
    const candidate = { jokeText: 'Need dough', category: 'Food', hinge: 'dough' };
    expect(closestLibraryJokes([candidate, candidate], doughs)).toHaveLength(2);
  });
});
