/**
 * Keeping a trip on the server (/api/trips), so it can be looked back on: the app starts it, and
 * sends where it's been and where each story was told as it goes. The server keeps the stories
 * themselves when it tells them. A deployment without a database answers 503, and nothing more is
 * sent; a failed send is tried again with the next one, which carries everything so far.
 */
import type { LatLon } from '../shared/geo.ts';
import type { StoryPlayback, TripStart, TripUpdate } from '../shared/types.ts';

export class TripRecord {
  readonly id = crypto.randomUUID();

  /** Whether the server is keeping it: false until it says so, and after it says it can't. */
  private isKept = false;
  /** Resolves once the server has answered the start, so the first story can be kept too. */
  readonly started: Promise<void>;

  constructor(start: Omit<TripStart, 'id'>) {
    this.started = this.send('POST', '/api/trips', { ...start, id: this.id }).then((isAccepted) => {
      this.isKept = isAccepted;
    });
  }

  /** The trip's id, for story requests: only once the server is keeping it. */
  get tripId(): string | undefined {
    return this.isKept ? this.id : undefined;
  }

  /** Sends the trail so far, and every story told, with where; and the end, if it's over. */
  async update(trail: LatLon[], stories: StoryPlayback[], endedAt?: number) {
    await this.started;
    if (!this.isKept) return;

    const update: TripUpdate = { trail, stories, endedAt };
    await this.send('PATCH', `/api/trips/${this.id}`, update);
  }

  private async send(method: string, url: string, body: unknown): Promise<boolean> {
    try {
      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true,
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}
