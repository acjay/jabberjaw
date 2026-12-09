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

  it('turns a fixed route saved before the Live/Test switch into its preset trip', () => {
    save({ source: 'pch' });
    expect(loadSettings()).toMatchObject({
      source: 'trip',
      testSource: 'trip',
      tripFrom: '36.60020, -121.89470',
      tripTo: '36.27040, -121.80810',
      tripMode: 'driving',
    });
  });

  it('turns a saved fixed route into its preset trip while Live', () => {
    save({ source: 'gps', testSource: 'lower-manhattan' });
    expect(loadSettings()).toMatchObject({ source: 'gps', testSource: 'trip', tripMode: 'walking' });
  });

  it('keeps a spot or a trip as they were saved', () => {
    save({ source: 'trip', testSource: 'trip', tripFrom: 'Metuchen', tripTo: 'Edison' });
    expect(loadSettings()).toMatchObject({ source: 'trip', testSource: 'trip', tripFrom: 'Metuchen' });

    save({ source: 'gps', testSource: 'spot' });
    expect(loadSettings()).toMatchObject({ source: 'gps', testSource: 'spot' });
  });
});
