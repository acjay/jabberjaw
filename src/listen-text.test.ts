import { describe, expect, it } from 'vitest';

import { spokenText } from './listen-text.ts';

const SUBJECT = 'Subject: Bixby Creek Bridge (wiki:1), score 2.30: size 2.99\nGrounded in: 1203 characters\n\n';

describe('spokenText', () => {
  it('waits for the subject lines to end', () => {
    expect(spokenText('Subject: Bixby Creek')).toBeUndefined();
    expect(spokenText(SUBJECT)).toBeUndefined();
  });

  it('waits for a title to arrive whole, then speaks it as a sentence', () => {
    expect(spokenText(SUBJECT + '━━━━ The Bridge')).toBeUndefined();
    expect(spokenText(SUBJECT + "━━━━ The Bridge That Almost Wasn't ━━━━\n\nBefore the")).toBe(
      "The Bridge That Almost Wasn't.\n\nBefore the",
    );
  });

  it("doesn't speak the line saying what the story cost", () => {
    const story = `${SUBJECT}━━━━ The Bridge ━━━━\n\nIt stood anyway.\n\n[Cost: Opus 5.5, low effort: 900 tokens in]\n`;

    expect(spokenText(story)).toBe('The Bridge.\n\nIt stood anyway.\n');
  });

  it('speaks a story without a title from its start', () => {
    expect(spokenText(SUBJECT + 'Before the bridge')).toBe('Before the bridge');
  });

  it('only grows as more arrives', () => {
    const whole = SUBJECT + "━━━━ The Bridge That Almost Wasn't ━━━━\n\nBefore the bridge opened in 1932.";
    let previous = '';

    for (let length = 0; length <= whole.length; length++) {
      const spoken = spokenText(whole.slice(0, length));
      if (spoken === undefined) continue;

      expect(spoken.startsWith(previous)).toBe(true);
      previous = spoken;
    }

    expect(previous).toBe("The Bridge That Almost Wasn't.\n\nBefore the bridge opened in 1932.");
  });
});
