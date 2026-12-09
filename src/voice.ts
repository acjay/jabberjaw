/** How the narrator speaks: the settings it takes (see narrator.ts). */

/** "browser": the device's own voices. "server": OpenAI voices, via /api/tts. */
export type Engine = 'browser' | 'server';

export type VoiceSettings = {
  engine: Engine;
  browserVoice?: string;
  rate: number;
  serverVoice: string;
};
