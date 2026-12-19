"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Settings } from "@/lib/types";
import { fetchSettings, saveSettings } from "./client";
import { defaultSettings } from "./schema";

export interface UseSettings {
  /** Null until the first answer from the server. */
  settings: Settings | null;
  /** The server could not be read: `settings` holds the defaults and edits may not stick. */
  loadFailed: boolean;
  /** Reason the last save was refused, or null. */
  saveError: string | null;
  /** Shows the change at once and saves it; saves go out one at a time, in order. */
  update: (patch: Partial<Settings>) => void;
}

/** The server settings (PRD §3: the single source of truth) as React state. */
export function useSettings(): UseSettings {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const current = useRef<Settings | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    const abort = new AbortController();
    fetchSettings(abort.signal).then(
      (loaded) => { current.current = loaded; setSettings(loaded); },
      () => {
        if (abort.signal.aborted) return;
        current.current = defaultSettings();
        setSettings(current.current);
        setLoadFailed(true);
      },
    );
    return () => abort.abort();
  }, []);

  const update = useCallback((patch: Partial<Settings>) => {
    const before = current.current;
    if (!before) return;
    const previous: Partial<Settings> = {};
    for (const key of Object.keys(patch) as (keyof Settings)[]) Object.assign(previous, { [key]: before[key] });
    current.current = { ...before, ...patch };
    setSettings(current.current);
    setSaveError(null);

    queue.current = queue.current.then(() => saveSettings(patch)).catch((error: unknown) => {
      // The server refused or is unreachable: put back what was shown before, but only for keys that a later
      // edit has not changed again (that edit is still queued and decides what the server ends up holding)
      if (current.current) {
        const restore: Partial<Settings> = {};
        for (const key of Object.keys(patch) as (keyof Settings)[]) {
          if (JSON.stringify(current.current[key]) === JSON.stringify(patch[key])) Object.assign(restore, { [key]: previous[key] });
        }
        current.current = { ...current.current, ...restore };
        setSettings(current.current);
      }
      setSaveError(error instanceof Error ? error.message : String(error));
    });
  }, []);

  return { settings, loadFailed, saveError, update };
}
