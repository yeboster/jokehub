/**
 * @fileOverview AI flow for explaining a joke.
 *
 * - explainJoke - A function that generates an explanation for a given joke and returns it as a stream.
 */
import { ai } from '@/ai/ai-instance';
import { EXPLAIN_MODEL } from '@/ai/models';

export type ExplainJokeInput = {
  jokeText: string;
};

const systemInstruction = `You are a senior comedian trying to explain the jokes to the audience. Your tone should be insightful, a bit world-weary but still passionate about the craft of comedy.

Break down the joke's structure, identify the pun or the source of the humor, and explain why it works (or why it's a "groaner"). Keep the explanation concise, like a quick, witty aside during a comedy show. Do not just repeat the joke. Start directly with the explanation.`;

/**
 * Generates an explanation for a joke and returns it as a stream. Cancelling
 * the stream aborts the model call, so an answer nobody reads is not paid for.
 */
export async function explainJoke(input: ExplainJokeInput): Promise<ReadableStream<Uint8Array>> {
  const call = new AbortController();
  const { stream } = ai.generateStream({
    model: EXPLAIN_MODEL,
    system: systemInstruction,
    prompt: `Explain this joke: "${input.jokeText}"`,
    abortSignal: call.signal,
  });

  // Pipe the Genkit stream to a standard ReadableStream
  const readableStream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      for await (const chunk of stream) {
        if (chunk.content) {
          controller.enqueue(encoder.encode(chunk.text));
        }
      }
      controller.close();
    },
    cancel(reason) {
      call.abort(reason);
    },
  });

  return readableStream;
}
