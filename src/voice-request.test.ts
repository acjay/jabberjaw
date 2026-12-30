import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AndroidApp, NATIVE_EVENT } from './native.ts';
import { canHearRequests, hearRequest } from './voice-request.ts';

/** A stand-in for the browser's window: something to dispatch events on, and maybe the Android app. */
type FakeWindow = EventTarget & { JabberjawAndroid?: Partial<AndroidApp> };

const page = () => (globalThis as unknown as { window: FakeWindow }).window;

function sendFromApp(detail: unknown) {
  page().dispatchEvent(new CustomEvent(NATIVE_EVENT, { detail }));
}

beforeEach(() => {
  vi.stubGlobal('window', new EventTarget() as FakeWindow);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('hearing requests in the Android app', () => {
  it('cannot with a bridge older than version 2', () => {
    page().JabberjawAndroid = { version: () => 1 };
    expect(canHearRequests()).toBe(false);
  });

  it("asks the app to listen, and resolves with what it heard for this request's id", async () => {
    const hear = vi.fn();
    page().JabberjawAndroid = { version: () => 2, hearRequest: hear };
    expect(canHearRequests()).toBe(true);

    const heard = hearRequest();
    const [id] = hear.mock.calls[0];
    sendFromApp({ type: 'heard', id: 'another request', text: 'not this' });
    sendFromApp({ type: 'heard', id, text: 'more about old factories' });

    await expect(heard).resolves.toBe('more about old factories');
  });

  it("rejects with the app's sentence when it heard nothing", async () => {
    const hear = vi.fn();
    page().JabberjawAndroid = { version: () => 2, hearRequest: hear };

    const heard = hearRequest();
    sendFromApp({ type: 'heardError', id: hear.mock.calls[0][0], message: "I didn't hear anything. Try again." });

    await expect(heard).rejects.toThrow("I didn't hear anything.");
  });
});
