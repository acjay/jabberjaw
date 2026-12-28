/**
 * What each person may spend: `overLimit` says why they can't have more new stories or speech today,
 * and `charge` keeps what a story or its speech cost them. Both need the database (history.ts):
 * without it there's no limit and nothing is kept.
 */
import { isHistoryAvailable, recordCharge, spentToday } from './history.ts';
import { dailyLimitUsd, type Person } from './identity.ts';

/**
 * Why the person can't have more new stories or speech today, or undefined when they can: they've
 * spent their daily limit. Admins have none.
 */
export async function overLimit(person: Person): Promise<string | undefined> {
  const limit = dailyLimitUsd();
  if (person.isAdmin || limit === undefined || !isHistoryAvailable()) return undefined;

  const spent = await spentToday(person.id);
  if (spent < limit) return undefined;

  return `You've used up today's $${limit.toFixed(2)} of stories. More after midnight UTC.`;
}

/** Keeps what a person's story or speech cost, after the answer's gone, without holding it up. */
export function charge(
  keep: (work: Promise<unknown>) => void,
  person: Person,
  kind: 'story' | 'speech',
  costUsd: number,
) {
  if (!isHistoryAvailable()) return;

  keep(recordCharge(person.id, kind, costUsd).catch((error) => console.error('[history] charge', error)));
}
