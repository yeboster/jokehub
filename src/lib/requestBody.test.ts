// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_MAX_BODY_BYTES, readJson } from './requestBody';

const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request('http://localhost/api', { method: 'POST', body, headers, duplex: 'half' } as RequestInit);

/** A 1 MiB body with no declared length, sent in 1 KiB chunks as it is read. */
function longBody() {
  const cancelled = vi.fn();
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= 1024 * 1024) return controller.close();
      sent += 1024;
      controller.enqueue(new Uint8Array(1024).fill(32));
    },
    cancel: cancelled,
  });
  return { stream, cancelled, sent: () => sent };
}

describe('readJson', () => {
  it('parses JSON, keeping multi-byte characters split over chunks intact', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ text: 'Café 😀' }));
    const chunked = new ReadableStream<Uint8Array>({
      start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); },
    });
    expect(await readJson(post(chunked))).toEqual({ text: 'Café 😀' });
  });

  it.each([['malformed JSON', '{nope'], ['an empty body', ''], ['no body', null]])('returns undefined for %s', async (_name, body) => {
    expect(await readJson(post(body))).toBeUndefined();
  });

  it('accepts a body of exactly the limit and refuses one byte more', async () => {
    const body = (size: number) => JSON.stringify('x'.repeat(size - 2));
    expect(await readJson(post(body(100)), 100)).toBe('x'.repeat(98));
    expect(await readJson(post(body(101)), 100)).toBeUndefined();
  });

  it('refuses a declared oversized body without reading it', async () => {
    const { stream, sent } = longBody();
    expect(await readJson(post(stream, { 'content-length': String(DEFAULT_MAX_BODY_BYTES + 1) }))).toBeUndefined();
    expect(sent()).toBeLessThanOrEqual(1024);
  });

  it('stops reading an undeclared body once it passes the limit', async () => {
    const { stream, cancelled, sent } = longBody();
    expect(await readJson(post(stream), 10_000)).toBeUndefined();
    expect(sent()).toBeLessThan(20_000);
    expect(cancelled).toHaveBeenCalled();
  });
});
