import { DEFAULTS } from "@/config/defaults";

const { minSpeed, maxSpeed, defaultSpeed } = DEFAULTS.fixtures;

/** Replay speed is a ×1…×20 multiplier (T05); anything else is pulled into that range. */
export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return minSpeed;
  return Math.min(maxSpeed, Math.max(minSpeed, speed));
}

/** The first set (non-empty) candidate, clamped; the default speed when none is set. */
export function resolveSpeed(...candidates: (string | null | undefined)[]): number {
  const chosen = candidates.find((c) => c !== null && c !== undefined && c !== "");
  return chosen === undefined ? defaultSpeed : clampSpeed(Number(chosen));
}

export interface PlayerOptions<T> {
  speed: number;
  onMessage: (entry: T) => void;
  /** Called once, after the last entry has been delivered. */
  onEnd?: () => void;
}

/**
 * Feeds recorded entries (sorted by their offset `t`, ms) to `onMessage` in real time scaled by
 * `speed`. The speed can change while playing: the position in recorded time is kept.
 */
export class Player<T extends { t: number }> {
  private speed: number;
  private index = 0;
  /** Recorded-time position and the wall-clock moment it was measured at. */
  private position = 0;
  private anchor = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;

  constructor(private readonly entries: readonly T[], private readonly opts: PlayerOptions<T>) {
    this.speed = clampSpeed(opts.speed);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.anchor = Date.now();
    this.schedule();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  setSpeed(speed: number): void {
    if (this.running) {
      this.position = this.now();
      this.anchor = Date.now();
    }
    this.speed = clampSpeed(speed);
    if (this.running) this.schedule();
  }

  /** Current position in recorded time, ms. */
  private now(): number {
    return this.position + (Date.now() - this.anchor) * this.speed;
  }

  private schedule(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const next = this.entries[this.index];
    if (next === undefined) {
      this.running = false;
      this.opts.onEnd?.();
      return;
    }
    const wait = Math.max(0, (next.t - this.now()) / this.speed);
    this.timer = setTimeout(() => this.deliverDue(), wait);
  }

  private deliverDue(): void {
    this.timer = null;
    // A timer may fire a hair early or late; deliver everything whose offset has been reached
    const now = this.now() + 1e-6;
    while (this.running && this.index < this.entries.length && this.entries[this.index].t <= now) {
      this.opts.onMessage(this.entries[this.index++]);
    }
    if (this.running) this.schedule();
  }
}
