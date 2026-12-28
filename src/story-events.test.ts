import { describe, expect, it } from 'vitest';
import { readEvents } from './story-events.ts';

const stream = (text: string) => new Response(text).body!;

describe('readEvents', () => {
  it('reads each line as an event', async () => {
    const events = [];
    const lines = '{"type":"title","title":"The bridge"}\n{"type":"text","delta":"Once"}\n{"type":"done"}\n';
    for await (const event of readEvents(stream(lines), new AbortController().signal)) events.push(event);

    expect(events).toEqual([{ type: 'title', title: 'The bridge' }, { type: 'text', delta: 'Once' }, { type: 'done' }]);
  });

  it('skips event types from a newer Worker', async () => {
    const events = [];
    const lines = '{"type":"sparkles","count":3}\n{"type":"done"}\n';
    for await (const event of readEvents(stream(lines), new AbortController().signal)) events.push(event);

    expect(events).toEqual([{ type: 'done' }]);
  });

  it("fails on a known event that doesn't fit", async () => {
    const read = async () => {
      for await (const _event of readEvents(stream('{"type":"text","delta":3}\n'), new AbortController().signal));
    };

    await expect(read()).rejects.toThrow(/delta/);
  });
});
