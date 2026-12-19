import type { Settings, Signal } from "@/lib/types";
import { notificationText, shouldNotify, soundKind } from "./filter";
import type { SoundPlayer } from "./sounds";

export type Permission = NotificationPermission | "unsupported";

/** The browser surface the notifier uses; `browserEnv()` in the page, fakes in tests. */
export interface NotifyEnv {
  /** The tab has the focus: then the trader sees the screen and gets no browser notification. */
  hasFocus(): boolean;
  permission(): Permission;
  /** Shows a notification; `onClick` runs when the trader clicks it. */
  show(title: string, options: { body: string; tag: string; onClick: () => void }): void;
}

export interface NotifyOutcome { sound: boolean; notification: boolean }

/** How many signal ids are remembered to drop repeats. */
const SEEN_MAX = 500;

/**
 * Turns new Signals from the stream into a sound and, when the tab is not focused, a browser notification
 * (PRD §13.1). Settings and favorites are read on every signal, so a change in the gear applies at once.
 */
export class SignalNotifier {
  private readonly seen = new Set<string>();

  constructor(
    private readonly env: NotifyEnv,
    private readonly player: Pick<SoundPlayer, "play">,
    private readonly current: () => { notify: Settings["notify"]; favorites: readonly string[] },
    private readonly onOpen: (signal: Signal) => void,
  ) {}

  handle(signal: Signal): NotifyOutcome {
    const none = { sound: false, notification: false };
    // the same Signal again (another stream connection, a repeated event) is not news
    if (this.seen.has(signal.id)) return none;
    this.seen.add(signal.id);
    if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.values().next().value!);

    const { notify, favorites } = this.current();
    if (!shouldNotify(signal, notify, favorites)) return none;

    const sound = notify.sound && this.player.play(soundKind(signal), notify.volume);
    let notification = false;
    if (notify.browser && !this.env.hasFocus() && this.env.permission() === "granted") {
      const { title, body } = notificationText(signal);
      this.env.show(title, { body, tag: signal.id, onClick: () => this.onOpen(signal) });
      notification = true;
    }
    return { sound, notification };
  }
}

/** The real browser: `document.hasFocus()` and the Notification API. */
export function browserEnv(): NotifyEnv {
  return {
    hasFocus: () => document.hasFocus(),
    permission: notificationPermission,
    show: (title, { body, tag, onClick }) => {
      try {
        const n = new Notification(title, { body, tag });
        n.onclick = () => {
          window.focus();
          onClick();
          n.close();
        };
      } catch (error) {
        // e.g. Chrome on Android allows notifications only from a service worker
        console.warn("notify: notification not shown:", error);
      }
    },
  };
}

export function notificationPermission(): Permission {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

/** Asks for the permission; only ever called from the button in the gear panel (PRD §13.1), never on load. */
export async function requestNotificationPermission(): Promise<Permission> {
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.requestPermission();
}
