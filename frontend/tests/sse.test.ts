import { describe, expect, it } from "vitest";
import { consumeSseStream, SseChunkParser } from "../src/lib/sse";
import type { GenieSseEvent } from "../src/types/api";

describe("SSE parser and stream consumer", () => {
  it("parses events split across arbitrary chunk boundaries and CRLF endings", () => {
    const parser = new SseChunkParser();
    const out = [
      ...parser.push(": heartbeat\r\nevent: text_del"),
      ...parser.push('ta\r\ndata: {"text":"Hello "}\r\n\r\n'),
      ...parser.push('event: text_delta\ndata: {"text":"Genie"}\n\n'),
      ...parser.flush(),
    ];
    expect(out).toEqual([
      { event: "text_delta", data: '{"text":"Hello "}' },
      { event: "text_delta", data: '{"text":"Genie"}' },
    ]);
  });

  it("consumes ReadableStream SSE events cleanly and skips malformed JSON", async () => {
    const encoder = new TextEncoder();
    const payload = [
      'event: tools_discovered\ndata: {"tools":["search_restaurants"],"count":1}\n\n',
      'event: bad\ndata: {not-json}\n\n',
      'event: done\ndata: {"conversationId":"c1","assistantMessageId":"m1","toolCallCount":0,"finishedReason":"completed","durationMs":12}\n\n',
    ].join("");

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(payload.slice(0, 28)));
        controller.enqueue(encoder.encode(payload.slice(28)));
        controller.close();
      },
    });

    const received: GenieSseEvent[] = [];
    await consumeSseStream(new Response(stream), (evt) => received.push(evt));

    expect(received).toHaveLength(2);
    expect(received[0]?.event).toBe("tools_discovered");
    expect(received[1]?.event).toBe("done");
  });
});
