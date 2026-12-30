import { beforeEach, describe, expect, it } from 'vitest';
import { loadHistory, loadSettings, saveSettings } from './store.ts';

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
      tripFrom: { kind: 'point', lat: 36.6002, lon: -121.8947 },
      tripTo: { kind: 'point', lat: 36.2704, lon: -121.8081 },
      tripMode: 'driving',
    });
  });

  it('turns a saved fixed route into its preset trip while Live', () => {
    save({ source: 'gps', testSource: 'lower-manhattan' });
    expect(loadSettings()).toMatchObject({ source: 'gps', testSource: 'trip', tripMode: 'walking' });
  });

  it('keeps a spot or a trip as they were saved', () => {
    const metuchen = { kind: 'named', name: 'Metuchen' };
    save({ source: 'trip', testSource: 'trip', tripFrom: metuchen, tripTo: { kind: 'named', name: 'Edison' } });
    expect(loadSettings()).toMatchObject({ source: 'trip', testSource: 'trip', tripFrom: metuchen });

    save({ source: 'gps', testSource: 'spot' });
    expect(loadSettings()).toMatchObject({ source: 'gps', testSource: 'spot' });
  });

  it('reads places and headings saved as text by earlier versions', () => {
    save({ spot: '40.5435, -74.3632', spotHeading: '90', tripFrom: 'Metuchen', tripTo: '' });
    expect(loadSettings()).toMatchObject({
      spot: { kind: 'point', lat: 40.5435, lon: -74.3632 },
      spotHeading: 90,
      tripFrom: { kind: 'named', name: 'Metuchen' },
      tripTo: null,
    });
  });

  it("gives a setting that can't be read its default, and keeps the rest", () => {
    save({ spotHeading: 17, rate: 'fast', length: 'epic', spot: { kind: 'point', lat: 95, lon: 0 }, gap: 6 });
    expect(loadSettings()).toMatchObject({ spotHeading: null, rate: 1, length: 'medium', spot: null, gap: 6 });
  });

  it('reads "wait for movement" saved under its old name', () => {
    save({ waitForMovement: false });
    expect(loadSettings()).toMatchObject({ shouldWaitForMovement: false });
    save({ waitForMovement: false, shouldWaitForMovement: true });
    expect(loadSettings()).toMatchObject({ shouldWaitForMovement: true });
  });

  it("tells stories in OpenAI's ash voice by default", () => {
    expect(loadSettings()).toMatchObject({ engine: 'server', serverVoice: 'ash' });
  });

  it("moves settings saved when the device's voice was the default to the OpenAI voice", () => {
    save({ engine: 'browser', serverVoice: 'ash' });
    expect(loadSettings()).toMatchObject({ engine: 'server' });
  });

  it('keeps a device voice that was picked by name, or picked since the OpenAI voice became the default', () => {
    save({ engine: 'browser', browserVoice: 'Samantha' });
    expect(loadSettings()).toMatchObject({ engine: 'browser', browserVoice: 'Samantha' });

    saveSettings({ ...loadSettings(), engine: 'browser', browserVoice: undefined });
    expect(loadSettings()).toMatchObject({ engine: 'browser' });
  });
});

describe('loadHistory', () => {
  it('keeps the readable entries and drops the rest', () => {
    const told = { subjectId: 'wiki:1', subjectName: 'Bridge', title: 'The bridge', at: 1 };
    localStorage.setItem('jj.history', JSON.stringify([told, { subjectId: 2 }]));

    expect(loadHistory()).toEqual([told]);
  });
});
