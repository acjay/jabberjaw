/** Wiring a settings form's inputs to the settings. */
import type { ChangeEvent } from 'react';
import type { Settings } from './store.ts';

/**
 * The entry point: given how to change the settings, a function that makes an input's change
 * handler for one setting, converting the input's text to the value that setting holds.
 */
export function settingSetter(onChange: (changes: Partial<Settings>) => void) {
  return <Key extends keyof Settings>(
      key: Key,
      convert: (value: string) => Settings[Key] = (value) => value as Settings[Key],
    ) =>
    (event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      onChange({ [key]: convert(event.target.value) } as Partial<Settings>);
}
