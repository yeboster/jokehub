// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const aiMock = vi.hoisted(() => ({ generateStream: vi.fn() }));
vi.mock('@/ai/ai-instance', () => ({ ai: aiMock }));
import { explainJoke } from './explain-joke-flow';

type Request = { abortSignal: AbortSignal };
const chunk = (text: string) => ({ content: [{ text }], text });

beforeEach(() => vi.resetAllMocks());

describe('explainJoke', () => {
  it('streams the model text and leaves a finished call alone', async () => {
    aiMock.generateStream.mockReturnValue({ stream: (async function* () { yield chunk('Two '); yield chunk('meanings.'); })() });
    await expect(new Response(await explainJoke({ jokeText: 'A joke' })).text()).resolves.toBe('Two meanings.');
    expect((aiMock.generateStream.mock.calls[0][0] as Request).abortSignal.aborted).toBe(false);
  });
  it('aborts the billable model call when the reader cancels', async () => {
    aiMock.generateStream.mockImplementation(({ abortSignal }: Request) => ({
      stream: (async function* () {
        yield chunk('Two ');
        await new Promise((_, reject) => abortSignal.addEventListener('abort', () => reject(abortSignal.reason)));
      })(),
    }));
    const reader = (await explainJoke({ jokeText: 'A joke' })).getReader();
    await reader.read();
    await reader.cancel('client left');
    expect((aiMock.generateStream.mock.calls[0][0] as Request).abortSignal.aborted).toBe(true);
  });
});
