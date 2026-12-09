import { beforeEach, describe, expect, it } from 'vitest';
import { loadSettings } from './store.ts';

const saved = new Map<string, string>();
globalThis.localStorage = {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => void saved.set(key, value),
} as Storage;

const save = (settings: object) => saved.set('jj.settings', JSON.stringify(settings));

describe('loadSettings', () => {
  beforeEach(() => saved.clear());

  it('starts Live, going back to a spot for Test', () => {
    expect(loadSettings()).toMatchObject({ source: 'gps', testSource: 'spot' });
  });

  it('keeps a test source saved before the Live/Test switch, for Test to go back to', () => {
    save({ source: 'pch' });
    expect(loadSettings()).toMatchObject({ source: 'pch', testSource: 'pch' });
  });

  it('keeps the saved test source while Live', () => {
    save({ source: 'gps', testSource: 'route66' });
    expect(loadSettings()).toMatchObject({ source: 'gps', testSource: 'route66' });
  });
});
