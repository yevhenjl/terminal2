import type { SoundKind } from "./filter";

/** One tone of a sound: frequency in Hz, start and length in seconds from the start of the sound. */
export interface Tone { freq: number; at: number; dur: number }

/**
 * The three signal sounds (PRD §10.4: different for long, short and Impulse) and, lower than them, the three hint
 * sounds (PRD §13.1: different by severity: one, two or three beeps), synthesized with Web Audio so
 * nothing has to be fetched or decoded when a signal arrives: long rises, short falls, Impulse is three quick
 * high beeps. Each lasts under half a second.
 */
export const SOUNDS: Record<SoundKind, Tone[]> = {
  long: [{ freq: 660, at: 0, dur: 0.12 }, { freq: 990, at: 0.14, dur: 0.16 }],
  short: [{ freq: 990, at: 0, dur: 0.12 }, { freq: 660, at: 0.14, dur: 0.16 }],
  impulse: [{ freq: 1320, at: 0, dur: 0.07 }, { freq: 1320, at: 0.1, dur: 0.07 }, { freq: 1320, at: 0.2, dur: 0.07 }],
  // a Price Alert: a bell, two notes struck twice
  alert: [{ freq: 1175, at: 0, dur: 0.09 }, { freq: 880, at: 0.1, dur: 0.09 }, { freq: 1175, at: 0.24, dur: 0.09 }, { freq: 880, at: 0.34, dur: 0.12 }],
  hintInfo: [{ freq: 523, at: 0, dur: 0.08 }],
  hintWarning: [{ freq: 523, at: 0, dur: 0.08 }, { freq: 523, at: 0.13, dur: 0.08 }],
  hintCritical: [{ freq: 392, at: 0, dur: 0.1 }, { freq: 392, at: 0.14, dur: 0.1 }, { freq: 392, at: 0.28, dur: 0.1 }],
};

/** The part of `AudioContext` the player uses, so tests can pass a fake. */
export interface AudioContextLike {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: AudioNode;
  resume(): Promise<void>;
  createOscillator(): OscillatorNode;
  createGain(): GainNode;
}

/**
 * Plays the signal sounds. Browsers let a page play sound only after the user has interacted with it
 * (PRD §13.1), so the audio context is created on the first click or key press (`unlock`); until then
 * `play` stays silent and says so.
 */
export class SoundPlayer {
  private context: AudioContextLike | null = null;

  constructor(private readonly createContext: () => AudioContextLike | null = defaultContext) {}

  /** A context exists and is running: sound can be played now. */
  get unlocked(): boolean {
    return this.context?.state === "running";
  }

  /**
   * Call from every user gesture: the first creates the context, later ones resume it if the browser suspended it
   * (a key press that did not count as a gesture, a background tab in Safari, a changed audio output).
   */
  unlock(): void {
    if (!this.context) this.context = this.createContext();
    if (this.context?.state === "suspended") void this.context.resume().catch(() => {});
  }

  /** Plays one sound at `volume` (0..1). False when nothing could be played (locked, or volume 0). */
  play(kind: SoundKind, volume: number): boolean {
    const ctx = this.context;
    if (!ctx || volume <= 0) return false;
    if (ctx.state !== "running") {
      void ctx.resume().catch(() => {}); // may work if the page still has a recent gesture; this sound is lost
      return false;
    }
    const start = ctx.currentTime + 0.01;
    for (const tone of SOUNDS[kind]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = tone.freq;
      // a short ramp in and out, so the tone does not click
      const t0 = start + tone.at;
      const peak = Math.min(1, volume) * 0.5;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(peak, t0 + 0.01);
      gain.gain.linearRampToValueAtTime(0, t0 + tone.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + tone.dur + 0.02);
    }
    return true;
  }
}

function defaultContext(): AudioContextLike | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return Ctor ? new Ctor() : null;
}
