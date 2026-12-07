/**
 * Optional server-side speech via OpenAI's speech endpoint. Browser voices vary wildly between
 * devices; this gives one consistent, natural voice. Enabled when OPENAI_API_KEY is set.
 */
export const ttsAvailable = () => !!process.env.OPENAI_API_KEY;

export const TTS_VOICES = ["ash", "ballad", "coral", "sage", "verse", "alloy", "echo", "nova", "onyx", "shimmer"];

/** How the voice should perform; gpt-4o-mini-tts takes acting directions. */
const INSTRUCTIONS =
  "Warm, curious, conversational storyteller, like a favorite podcast host chatting with a friend on a road trip. Natural pacing, light enthusiasm, never salesy.";

export async function synthesize(text: string, voice: string, signal: AbortSignal): Promise<Response> {
  return fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.OPENAI_TTS_MODEL ?? "gpt-4o-mini-tts",
      voice: TTS_VOICES.includes(voice) ? voice : "ash",
      input: text,
      instructions: INSTRUCTIONS,
      response_format: "mp3",
    }),
    signal,
  });
}
