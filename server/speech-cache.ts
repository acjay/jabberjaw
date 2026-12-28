/**
 * Spoken audio, kept in R2 (the `AUDIO` binding in wrangler.jsonc), so the same words in the same
 * voice are paid for once: a story played again, from past trips, costs nothing more.
 *
 * `speak` is the entry point: the audio from the bucket if it's there, otherwise from OpenAI
 * (tts.ts), kept for next time. It returns undefined when OpenAI fails, or with `onlySaved` when
 * the audio wasn't kept before. A bucket that fails is
 * logged and passed over, so speech still works without it.
 */
import { env } from 'cloudflare:workers';
import { INSTRUCTIONS, knownVoice, synthesize } from './tts.ts';

function bucket(): R2Bucket | undefined {
  return (env as { AUDIO?: R2Bucket }).AUDIO;
}

export type Speech = { audio: ArrayBuffer | ReadableStream; isCached: boolean; voice: string; model: string };

/**
 * Speaks some text, from the bucket when it can. `keep` is given the write to the bucket, to
 * finish after the answer is sent (the request's `waitUntil`).
 */
export async function speak(
  text: string,
  requestedVoice: string,
  keep: (write: Promise<unknown>) => void,
  { onlySaved = false } = {},
): Promise<Speech | undefined> {
  const voice = knownVoice(requestedVoice);
  const model = env.OPENAI_TTS_MODEL;
  const store = bucket();
  const key = await audioKey(text, voice, model);

  try {
    const saved = await store?.get(key);
    if (saved) return { audio: saved.body, isCached: true, voice, model };
  } catch (error) {
    console.error('[speech-cache] read', error);
  }

  if (onlySaved) return undefined;

  const upstream = await synthesize(text, voice);
  if (!upstream.ok) {
    console.error('[tts]', upstream.status, await upstream.text());
    return undefined;
  }

  const audio = await upstream.arrayBuffer();
  if (store) {
    keep(
      store
        .put(key, audio, { httpMetadata: { contentType: 'audio/mpeg' }, customMetadata: { voice, model } })
        .catch((error) => console.error('[speech-cache] write', error)),
    );
  }

  return { audio, isCached: false, voice, model };
}

/**
 * Where some speech is kept: a hash of everything that shapes it, so a change to the voice, the
 * model or the acting directions makes new audio rather than reusing the old.
 */
async function audioKey(text: string, voice: string, model: string): Promise<string> {
  const shape = JSON.stringify([model, voice, INSTRUCTIONS, text]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(shape));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `speech/${hex}.mp3`;
}
