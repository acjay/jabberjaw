import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AndroidApp, NATIVE_EVENT, onNativeEvent, sleep } from './native.ts';

/** A stand-in for the browser's window: something to dispatch events on, and maybe the Android app. */
type FakeWindow = EventTarget & { JabberjawAndroid?: Partial<AndroidApp> };

/** The stand-in window, once a test has put it in place. */
const page = () => (globalThis as unknown as { window: FakeWindow }).window;

/** Sends an event as the Android app does. */
function sendFromApp(detail: unknown) {
  page().dispatchEvent(new CustomEvent(NATIVE_EVENT, { detail }));
}

beforeEach(() => {
  vi.stubGlobal('window', new EventTarget() as FakeWindow);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('onNativeEvent', () => {
  it('hands on the events it can read, and skips the rest', () => {
    const received: unknown[] = [];
    const stop = onNativeEvent((event) => received.push(event));

    sendFromApp({ type: 'fix', lat: 40.5, lon: -74.3, speed: 12, time: 1000 });
    sendFromApp({ type: 'control', action: 'skip' });
    sendFromApp({ type: 'somethingNewer', value: 1 });
    sendFromApp({ type: 'fix', lat: 'not a number', lon: 0, time: 0 });

    stop();
    sendFromApp({ type: 'control', action: 'stop' });

    expect(received).toEqual([
      { type: 'fix', lat: 40.5, lon: -74.3, speed: 12, time: 1000 },
      { type: 'control', action: 'skip' },
    ]);
  });
});

describe('sleep', () => {
  it("uses the page's own timer outside the Android app", async () => {
    vi.useFakeTimers();
    let isDone = false;
    const waiting = sleep(4000, new AbortController().signal).then(() => (isDone = true));

    await vi.advanceTimersByTimeAsync(3999);
    expect(isDone).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(isDone).toBe(true);
  });

  it("waits for the Android app's timer inside it", async () => {
    const setTimer = vi.fn();
    page().JabberjawAndroid = { setTimer, clearTimer: vi.fn() };
    let isDone = false;
    const waiting = sleep(4000, new AbortController().signal).then(() => (isDone = true));

    expect(setTimer).toHaveBeenCalledWith(expect.any(String), 4000);
    const [id] = setTimer.mock.calls[0];
    sendFromApp({ type: 'timer', id: 'some other timer' });
    await Promise.resolve();
    expect(isDone).toBe(false);

    sendFromApp({ type: 'timer', id });
    await waiting;
    expect(isDone).toBe(true);
  });

  it("cancels the Android app's timer when aborted", async () => {
    const clearTimer = vi.fn();
    page().JabberjawAndroid = { setTimer: vi.fn(), clearTimer };
    const abort = new AbortController();
    const waiting = sleep(60_000, abort.signal);

    abort.abort();
    await waiting;
    expect(clearTimer).toHaveBeenCalledOnce();
  });
});
