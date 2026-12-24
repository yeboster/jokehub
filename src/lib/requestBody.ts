/** Enough for every route that takes a joke or an id; generation passes its own limit. */
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

/**
 * Parsed JSON body, or `undefined` when the body is not valid JSON or is larger
 * than `maxBytes`. `request.json()` buffers a body of any size before a schema
 * can reject it. The declared length is only a shortcut: it can be absent or
 * wrong, so the bytes are counted too, and reading stops at the limit.
 */
export async function readJson(request: Request, maxBytes: number = DEFAULT_MAX_BODY_BYTES): Promise<unknown> {
  if (!request.body || Number(request.headers.get('content-length')) > maxBytes) return undefined;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        reader.cancel().catch(() => {});
        return undefined;
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    return undefined;
  }
}
