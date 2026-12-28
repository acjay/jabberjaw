import { describe, expect, it } from 'vitest';
import type { StoredStory, StoredTrip } from '../shared/types.ts';
import { tripsAsMarkdown } from './export.ts';

const story = (overrides: Partial<StoredStory>): StoredStory => ({
  id: 'story-0001',
  tripId: 'trip-0001',
  createdAt: 0,
  isPlayed: true,
  number: 1,
  startedAt: 1_000,
  startedPos: { lat: 40.5, lon: -74.4 },
  endedAt: 61_000,
  endedPos: { lat: 40.51, lon: -74.41 },
  subject: { id: 'wiki:1', name: 'Bixby Creek Bridge', kind: 'wikipedia', description: 'Bridge in California' },
  title: 'The Bridge That Almost Wasn’t',
  text: 'Before the bridge opened in 1932, the trip was a long inland detour.',
  placeLine: 'Driving south on Cabrillo Highway',
  prompt: 'Tell a story about the bridge.',
  request: { position: { lat: 40.5, lon: -74.4 }, mode: 'driving' } as StoredStory['request'],
  ...overrides,
});

const trip: StoredTrip = {
  id: 'trip-0001',
  startedAt: Date.UTC(2026, 11, 12, 9),
  endedAt: Date.UTC(2026, 11, 12, 9, 30),
  source: 'trip',
  mode: 'driving',
  label: 'Metuchen to North Brunswick',
  storyCount: 1,
  costUsd: 0.012,
  speechCostUsd: 0.003,
  feedback: { rating: 'good', note: 'Good pacing.', updatedAt: 0 },
  trail: [],
  stories: [
    story({ id: 'story-0002', isPlayed: false, number: undefined, title: 'Unheard', startedPos: undefined }),
    story({ feedback: { rating: 'bad', note: 'Missed the old plant.\nMore history, please.', updatedAt: 0 } }),
  ],
};

describe('tripsAsMarkdown', () => {
  const markdown = tripsAsMarkdown([trip]);

  it('has the trip, its costs and its feedback', () => {
    expect(markdown).toContain('## Metuchen to North Brunswick');
    expect(markdown).toContain('for 30 min');
    expect(markdown).toContain('$0.0120 for Claude, about $0.0030 for speech');
    expect(markdown).toContain('> **The trip:** 👍 Good pacing.');
  });

  it('lists told stories first, then dropped ones, with feedback quoted line by line', () => {
    expect(markdown.indexOf('### 1. The Bridge')).toBeLessThan(markdown.indexOf('### Dropped: Unheard'));
    expect(markdown).toContain('> **Feedback:** 👎 Missed the old plant.\n> More history, please.');
    expect(markdown).toContain('from 40.50000,-74.40000 to 40.51000,-74.41000, 60 s');
    expect(markdown).toContain('```text\nTell a story about the bridge.\n````');
  });
});
