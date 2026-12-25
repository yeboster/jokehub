import { describe, it, expect } from 'vitest';

import { parseCSV } from '@/lib/csv';

/** The fields of a one-row file. */
const parseCSVLine = (line: string) => parseCSV(line)[0].values;

describe('parseCSV, one row', () => {
  it('splits a plain unquoted line on commas', () => {
    expect(parseCSVLine('text,category,funnyRate')).toEqual(['text', 'category', 'funnyRate']);
  });

  it('returns a single field when there is no comma', () => {
    expect(parseCSVLine('just one field')).toEqual(['just one field']);
  });

  it('preserves empty fields between commas', () => {
    expect(parseCSVLine('a,,b')).toEqual(['a', '', 'b']);
  });

  it('preserves leading and trailing empty fields', () => {
    expect(parseCSVLine(',a,')).toEqual(['', 'a', '']);
    expect(parseCSVLine(',,')).toEqual(['', '', '']);
  });

  it('keeps commas that sit inside a quoted field', () => {
    expect(parseCSVLine('"Knock, knock",Puns')).toEqual(['Knock, knock', 'Puns']);
  });

  it('strips the surrounding quotes from a quoted field', () => {
    expect(parseCSVLine('"quoted","also quoted"')).toEqual(['quoted', 'also quoted']);
  });

  it('treats a doubled quote inside a quoted field as one literal quote', () => {
    expect(parseCSVLine('"He said ""hi"" loudly",Puns')).toEqual(['He said "hi" loudly', 'Puns']);
  });

  it('handles a field that is only an escaped quote pair', () => {
    expect(parseCSVLine('""""')).toEqual(['"']);
  });

  it('reads an empty quoted field as an empty string', () => {
    expect(parseCSVLine('a,"",b')).toEqual(['a', '', 'b']);
  });

  it.each([
    ['a"b",c', ['a"b"', 'c']],
    ['He said "hi" to me,Puns', ['He said "hi" to me', 'Puns']],
    ['A 6" nail walks into a bar,Puns', ['A 6" nail walks into a bar', 'Puns']],
  ])('keeps quotes that do not open the field: %s', (line, expected) => {
    expect(parseCSVLine(line)).toEqual(expected);
  });

  it('opens a quoted field after leading spaces', () => {
    expect(parseCSVLine('a, "b, c"')).toEqual(['a', 'b, c']);
  });

  it('keeps whitespace verbatim — trimming is the caller\'s job', () => {
    expect(parseCSVLine(' a , b ')).toEqual([' a ', ' b ']);
    expect(parseCSVLine('" padded ",b')).toEqual([' padded ', 'b']);
  });

  it('keeps text that follows a closing quote in the same field', () => {
    expect(parseCSVLine('"quoted"tail,b')).toEqual(['quotedtail', 'b']);
  });

  it('tolerates an unterminated quote by returning the rest of the line as one field', () => {
    expect(parseCSVLine('"unterminated,still one field')).toEqual(['unterminated,still one field']);
  });

  it('handles many fields with mixed quoting', () => {
    expect(parseCSVLine('Why, hello,"Puns, plural",4,"src ""x"""')).toEqual([
      'Why',
      ' hello',
      'Puns, plural',
      '4',
      'src "x"',
    ]);
  });

  it('keeps a semicolon or tab as ordinary content', () => {
    expect(parseCSVLine('a;b\tc,d')).toEqual(['a;b\tc', 'd']);
  });
});

describe('parseCSV, rows', () => {
  const rows = (text: string) => parseCSV(text).map(({ values, lineNumber }) => [lineNumber, ...values]);

  it('keeps line breaks inside a quoted field and numbers rows by their first line', () => {
    expect(rows('text,category\n"Knock, knock.\n\nWho\'s ""there""?",Puns\nNext,Work\n')).toEqual([
      [1, 'text', 'category'],
      [2, 'Knock, knock.\n\nWho\'s "there"?', 'Puns'],
      [5, 'Next', 'Work'],
    ]);
  });

  it.each([['\r\n'], ['\r']])('reads %j line endings', (eol) => {
    expect(rows(['text,category', `"one${eol}two",Puns`, 'Next,Work'].join(eol))).toEqual([
      [1, 'text', 'category'], [2, 'one\ntwo', 'Puns'], [4, 'Next', 'Work'],
    ]);
  });

  it('skips blank lines without losing count', () => {
    expect(rows('\na,b\n  \n,\n')).toEqual([[2, 'a', 'b'], [4, '', '']]);
    expect(rows('')).toEqual([]);
  });

  it.each([
    ['nothing closes it', '"oops,Puns\nGood,Work', [[1, 'oops,Puns'], [2, 'Good', 'Work']]],
    ['the next quote opens another field', '"oops,Puns\n"Good, one",Work', [[1, 'oops,Puns'], [2, 'Good, one', 'Work']]],
  ])('ends a damaged field at its own line when %s', (_name, text, expected) => {
    expect(rows(text)).toEqual(expected);
  });

  it('stays fast on a large file, damaged or one long field', () => {
    const started = performance.now();
    expect(parseCSV('"oops,Puns\n'.repeat(20_000))).toHaveLength(20_000);
    expect(parseCSV(`"${'line\n'.repeat(200_000)}",Puns`)).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
