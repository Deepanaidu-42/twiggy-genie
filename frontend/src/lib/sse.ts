import type { GenieSseEvent } from "../types/api";

export interface RawSseMessage {
  event: string;
  data: string;
}

/**
 * Incremental Server-Sent Events parser that safely handles arbitrary TCP chunk
 * boundaries, CRLF/LF line endings, comments, and multi-line `data:` fields.
 */
export class SseChunkParser {
  private buffer = "";

  push(chunk: string): RawSseMessage[] {
    this.buffer += chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const messages: RawSseMessage[] = [];

    let delimiterIdx = this.buffer.indexOf("\n\n");
    while (delimiterIdx !== -1) {
      const rawBlock = this.buffer.slice(0, delimiterIdx);
      this.buffer = this.buffer.slice(delimiterIdx + 2);

      const parsed = parseSseBlock(rawBlock);
      if (parsed) {
        messages.push(parsed);
      }
      delimiterIdx = this.buffer.indexOf("\n\n");
    }

    return messages;
  }

  flush(): RawSseMessage[] {
    if (this.buffer.trim().length === 0) {
      this.buffer = "";
      return [];
    }
    const parsed = parseSseBlock(this.buffer);
    this.buffer = "";
    return parsed ? [parsed] : [];
  }
}

function parseSseBlock(block: string): RawSseMessage | null {
  const lines = block.split("\n");
  let event = "message";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    const colonIdx = line.indexOf(":");
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }

    if (field === "event") {
      event = value.trim();
    } else if (field === "data") {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0) {
    return null;
  }
  return { event, data: dataLines.join("\n") };
}

export function parseGenieSseMessage(raw: RawSseMessage): GenieSseEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw.data);
    return {
      event: raw.event,
      data: parsed,
    } as GenieSseEvent;
  } catch {
    return null;
  }
}

export async function consumeSseStream(
  response: Response,
  onEvent: (event: GenieSseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) {
    throw new Error("Streaming response body is empty.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const parser = new SseChunkParser();

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel();
        return;
      }
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const rawMsg of parser.push(chunk)) {
        const evt = parseGenieSseMessage(rawMsg);
        if (evt) onEvent(evt);
      }
    }
    const tail = decoder.decode();
    if (tail) {
      for (const rawMsg of parser.push(tail)) {
        const evt = parseGenieSseMessage(rawMsg);
        if (evt) onEvent(evt);
      }
    }
    for (const rawMsg of parser.flush()) {
      const evt = parseGenieSseMessage(rawMsg);
      if (evt) onEvent(evt);
    }
  } finally {
    reader.releaseLock();
  }
}
