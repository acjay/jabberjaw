/**
 * Optional server-side speech via OpenAI's speech endpoint. Browser voices vary wildly between
 * devices; this gives one consistent, natural voice. Enabled when OPENAI_API_KEY is set.
 */
import { env } from 'cloudflare:workers';

/** Whether server speech is set up: the app offers it only then. */
export const isTtsAvailable = () => !!env.OPENAI_API_KEY;

/** The voices the app offers. An unknown one falls back to the first. */
export const TTS_VOICES: [string, ...string[]] = [
  'ash',
  'ballad',
  'coral',
  'sage',
  'verse',
  'alloy',
  'echo',
  'nova',
  'onyx',
  'shimmer',
];

/** How the voice should perform; gpt-4o-mini-tts takes acting directions. */
export const INSTRUCTIONS =
  'Warm, curious, conversational storyteller, like a favorite podcast host chatting with a friend on a road trip. Natural pacing, light enthusiasm, never salesy.';

/**
 * About what a minute of speech costs: OpenAI prices gpt-4o-mini-tts by tokens, which it estimates
 * at $0.015 a minute (https://platform.openai.com/docs/pricing). The speech endpoint doesn't say
 * how many tokens a call used, so costs are estimated from the words, at this many a minute.
 */
const USD_PER_MINUTE = 0.015;
const WORDS_PER_MINUTE = 150;

/** About what speaking some text costs, at list prices. */
export function speechCostUsd(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return (words / WORDS_PER_MINUTE) * USD_PER_MINUTE;
}

/** Only a voice the app offers; an unknown one falls back to the first. */
export const knownVoice = (voice: string) => (TTS_VOICES.includes(voice) ? voice : TTS_VOICES[0]);

/**
 * The entry point: speak one chunk of a story in the chosen voice. Answers OpenAI's MP3 response as is. */
export async function synthesize(text: string, voice: string): Promise<Response> {
  // OpenAI's speech endpoint (https://platform.openai.com/docs/api-reference/audio/createSpeech):
  // the text spoken in the voice, as MP3.
  return fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: env.OPENAI_TTS_MODEL,
      voice: knownVoice(voice),
      input: text,
      instructions: INSTRUCTIONS,
      response_format: 'mp3',
    }),
  });
}
