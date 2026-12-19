import type { Page } from "@playwright/test";

declare global {
  interface Window {
    __focused: boolean;
    __notifications: { title: string; body: string; tag: string }[];
    __permissionRequests: number;
    __tones: number[];
  }
}

/**
 * Replaces the browser's Notification API, `document.hasFocus()` and Web Audio with recorders before the page
 * loads, so a test sees what would have been shown and played (headless Chromium has neither a notification
 * centre nor speakers, and its focus does not follow the test). The tab starts «not focused»; set
 * `window.__focused` to change that.
 */
export async function installNotifyRecorders(page: Page, permission: NotificationPermission = "default") {
  await page.addInitScript((initial) => {
    window.__focused = false;
    window.__notifications = [];
    window.__permissionRequests = 0;
    window.__tones = [];
    document.hasFocus = () => window.__focused;
    class FakeNotification {
      static permission: NotificationPermission = initial;
      static requestPermission() {
        window.__permissionRequests++;
        FakeNotification.permission = "granted";
        return Promise.resolve(FakeNotification.permission);
      }
      onclick: (() => void) | null = null;
      constructor(title: string, options: { body: string; tag: string }) {
        window.__notifications.push({ title, body: options.body, tag: options.tag });
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true, writable: true });
    const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} });
    class FakeAudioContext {
      currentTime = 0;
      state = "running";
      destination = {};
      resume() { return Promise.resolve(); }
      createOscillator() {
        const frequency = param();
        return { type: "sine", frequency, connect() {}, start: () => window.__tones.push(frequency.value), stop() {} };
      }
      createGain() { return { gain: param(), connect() {} }; }
    }
    Object.defineProperty(window, "AudioContext", { value: FakeAudioContext, configurable: true, writable: true });
  }, permission);
}

/** Titles of the notifications shown so far. */
export const notificationTitles = (page: Page) => page.evaluate(() => window.__notifications.map((n) => n.title));
/** Frequencies of the tones played so far, in order. */
export const tonesPlayed = (page: Page) => page.evaluate(() => [...window.__tones]);
