/**
 * Listener requests: turns what a listener asked for on a trip ("more about old factories", "fewer
 * people") into a `ListenerPreference` that the ranking and the storyteller use for the rest of the
 * trip.
 *
 * The entry point is `interpretRequest`. It asks Claude once per request, with the trip's
 * preference so far, for the whole updated preference as structured JSON, and a short sentence for
 * the narrator to say back. Throws if the Worker has no key, or Claude does not give a usable answer.
 *
 * ## Design
 *
 * A request can be about how stories are told, which only the storyteller's prompt can act on, or
 * about what they are about, which only the ranking can act on: the subject is chosen before Claude
 * sees anything. So the answer has both: a note for the prompt, and weights and topics for the
 * ranking (server/select.ts). Turning the request into those once, rather than handing the raw
 * request to every later call, keeps each story's ranking free and instant.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { env } from 'cloudflare:workers';
import { z } from 'zod';
import { storyModel } from '../shared/models.ts';
import { MAX_REQUESTS } from '../shared/schemas.ts';
import {
  CANDIDATE_KINDS,
  NO_PREFERENCE,
  type CandidateKind,
  type ListenerPreference,
  type PreferenceAnswer,
} from '../shared/types.ts';
import { describeKey } from './keys.ts';
import { defaultStoryConfig } from './story.ts';
import { readUsage } from './usage.ts';

/** The smallest and largest multiplier a kind of subject can get: low enough to all but rule it out, not to zero. */
const KIND_WEIGHT_RANGE = { min: 0.05, max: 5 };

/** The most topics kept to favor, and to avoid, and the longest each can be; and the longest note. */
const MAX_TOPICS = 12;
const MAX_TOPIC_CHARACTERS = 80;
const MAX_NOTE_CHARACTERS = 1000;

/** What Claude is asked to answer with: the whole preference after the request, and what to say back. */
const InterpretationSchema = z.object({
  note: z.string(),
  kindWeights: z.object(
    Object.fromEntries(CANDIDATE_KINDS.map((kind) => [kind, z.number()])) as Record<CandidateKind, z.ZodNumber>,
  ),
  favor: z.array(z.string()),
  avoid: z.array(z.string()),
  acknowledgement: z.string(),
});

const SYSTEM_PROMPT = `You configure Jabberjaw, an app that tells short spoken stories, like a podcast, about the places a listener passes by car or on foot. The listener has just asked for something about the stories they want to hear for the rest of the trip. Turn their request into settings for the app.

Before each story, the app ranks nearby subjects and picks one. Subjects come in these kinds:
- wikipedia: a nearby place or thing with a Wikipedia article: a building, a bridge, a park, a company, a former factory, a station, a historic site.
- road: the road they are on.
- neighborhood, town, county, state: the area they are in.
- person: a notable contemporary person connected to the town or neighborhood.
- geography: a river, lake, bay, wetland, peak, ridge or valley being passed.

The settings:
- kindWeights: a multiplier on each kind's score. 1 leaves a kind as it is; 2 to 3 means "more of these"; 0.3 means "fewer"; 0.05 means "none of these". Give all eight kinds.
- favor and avoid: short lowercase words or phrases that appear in the title or the one-line Wikipedia description of subjects the listener wants more or less of, such as "factory", "plant", "railroad", "church", "stadium", "redevelopment", "former". Give several likely variants, because matching is by plain text. Leave a list empty when nothing applies.
- note: one or two sentences to the storyteller about how to tell the stories or what to bring out in them, for example "Bring out what each place used to be and how it has been redeveloped." Empty when the request is only about which subjects to pick.
- acknowledgement: one short spoken sentence confirming what will change, starting with "Got it" or "Sure", for example "Got it: more about what used to be here, and fewer people." No more than about fifteen words.

You are given the settings from the listener's earlier requests on this trip. Return the complete settings after this request: keep what still applies, change what the new request changes, and go back to neutral (every weight 1, empty lists and note) if they ask to go back to normal. If the request is not about which stories to tell or how, keep the settings as they are, and say in the acknowledgement what you can do instead.`;

/**
 * The entry point: the trip's preference after the listener's `request`, starting from `current`,
 * with a sentence to say back and what the call cost. Throws when the Worker has no key, Claude
 * turns the key down, or Claude's answer cannot be used.
 */
export async function interpretRequest(
  request: string,
  current: ListenerPreference = NO_PREFERENCE,
): Promise<PreferenceAnswer> {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) throw new Error(`The Worker's ANTHROPIC_API_KEY ${describeKey(env.ANTHROPIC_API_KEY)}.`);

  const client = new Anthropic({ apiKey });
  const { model } = defaultStoryConfig();
  const effort = 'low' as const;
  const startedAt = Date.now();

  // Claude's Messages API with structured output (https://platform.claude.com/docs/en/build-with-claude/structured-outputs):
  // the updated settings as JSON matching InterpretationSchema. Low effort: this is a short,
  // simple job, and the listener is waiting to hear it was understood.
  const answer = await client.beta.messages.parse({
    model,
    max_tokens: 4000,
    output_config: { effort, format: betaZodOutputFormat(InterpretationSchema) },
    ...(storyModel(model)?.canFallBack === false
      ? {}
      : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: [
          `Settings so far: ${JSON.stringify(withoutRequests(current))}`,
          `Earlier requests on this trip: ${current.requests.length ? current.requests.map((earlier) => `"${earlier}"`).join('; ') : 'none'}`,
          `The listener's new request: "${request}"`,
        ].join('\n'),
      },
    ],
  });

  const usage = readUsage(answer, { model, effort }, { msTotal: Date.now() - startedAt });
  if (answer.stop_reason !== 'end_turn' || !answer.parsed_output) {
    throw new Error(`Claude did not give usable settings (${answer.stop_reason}).`);
  }

  const { acknowledgement, ...settings } = answer.parsed_output;
  const preference = tidy(settings, [...current.requests, request].slice(-MAX_REQUESTS));
  return {
    // Back to the usual stories: the earlier requests no longer apply either.
    preference: isNeutral(preference) ? NO_PREFERENCE : preference,
    acknowledgement: acknowledgement.trim() || 'Got it.',
    usage,
  };
}

/** Whether a preference changes nothing: every kind weighed as usual, nothing favored or avoided, and no note. */
export function isNeutral(preference: ListenerPreference): boolean {
  return (
    !preference.note &&
    !preference.favor.length &&
    !preference.avoid.length &&
    CANDIDATE_KINDS.every((kind) => preference.kindWeights[kind] === 1)
  );
}

/** The settings without the listener's own words, which are given separately. */
function withoutRequests(preference: ListenerPreference): Omit<ListenerPreference, 'requests'> {
  const { requests: _requests, ...settings } = preference;
  return settings;
}

/** Claude's settings, kept within bounds: weights in range, topics trimmed, lowercased, and without repeats. */
function tidy(settings: Omit<ListenerPreference, 'requests'>, requests: string[]): ListenerPreference {
  const kindWeights = Object.fromEntries(
    CANDIDATE_KINDS.map((kind) => {
      const weight = settings.kindWeights[kind];
      const bounded = Number.isFinite(weight) ? weight : 1;
      return [kind, Math.min(KIND_WEIGHT_RANGE.max, Math.max(KIND_WEIGHT_RANGE.min, bounded))];
    }),
  ) as Record<CandidateKind, number>;
  const topics = (terms: string[]) =>
    [...new Set(terms.map((term) => term.trim().toLowerCase().slice(0, MAX_TOPIC_CHARACTERS)).filter(Boolean))].slice(
      0,
      MAX_TOPICS,
    );

  return {
    requests,
    note: settings.note.trim().slice(0, MAX_NOTE_CHARACTERS),
    kindWeights,
    favor: topics(settings.favor),
    avoid: topics(settings.avoid),
  };
}
