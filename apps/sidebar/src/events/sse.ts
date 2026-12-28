/**
 * A parser for `text/event-stream` bodies, so the event stream can be read
 * through the generated client (which can send the bearer token and the
 * `Last-Event-ID` header, unlike EventSource).
 */
export interface ServerSentEvent {
  /** Empty for an id-only block, which carries no event but moves the last event id on. */
  event: string;
  /** Only when the block itself has one: what an earlier one said may no longer hold. */
  id?: string;
  data: string;
}

export interface ParseOptions {
  /** Ends the reading, whether or not the stream itself notices. */
  signal?: AbortSignal;
  /** Called whenever anything arrives, comments included. */
  heard?(): void;
}

export async function* parseEventStream(
  stream: ReadableStream<Uint8Array>,
  options: ParseOptions = {},
): AsyncGenerator<ServerSentEvent> {
  const reader = stream.getReader();
  const cancel = (): void => void reader.cancel().catch(() => undefined);
  options.signal?.addEventListener('abort', cancel);
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  let id: string | undefined;
  let data: string[] = [];

  const flush = (): ServerSentEvent | undefined => {
    if (data.length === 0) {
      // Per the specification the id still takes effect; report it as an empty block.
      const out = id !== undefined ? { event: '', data: '', id } : undefined;
      event = '';
      id = undefined;
      return out;
    }
    const out: ServerSentEvent = {
      event: event || 'message',
      data: data.join('\n'),
      ...(id !== undefined ? { id } : {}),
    };
    event = '';
    data = [];
    id = undefined;
    return out;
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      options.heard?.();
      buffer += decoder.decode(value, { stream: !done });
      let newline: number;
      while ((newline = buffer.search(/\r\n|\n|\r/)) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(
          newline + (buffer[newline] === '\r' && buffer[newline + 1] === '\n' ? 2 : 1),
        );
        if (line === '') {
          const out = flush();
          if (out) yield out;
          continue;
        }
        if (line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
        else if (field === 'id' && !value.includes('\0')) id = value;
      }
      if (done) break;
    }
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}
