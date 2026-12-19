"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { tickersEvent } from "@/lib/screener/events";
import { fetchAssetList } from "./api-client";
import { AssetStore } from "./asset-store";

/**
 * Rows of the asset list: start-up numbers from `/api/symbols`, then the server's `snapshot` and
 * `tickers` events over SSE (PRD §3, §10.5). EventSource reconnects on its own; each reconnect
 * brings a fresh snapshot.
 */
export function useAssetFeed() {
  const [store] = useState(() => new AssetStore());
  const [precision, setPrecision] = useState<Record<string, number>>({});
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchAssetList(controller.signal)
      .then((list) => {
        setPrecision(list.precision);
        store.seed(list.seed);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("asset list unavailable:", error);
        setLoadError(true);
      });
    return () => controller.abort();
  }, [store]);

  useEffect(() => {
    const source = new EventSource("/api/stream");
    const handle = (apply: (event: ReturnType<typeof tickersEvent.parse>) => void) => (message: MessageEvent) => {
      try {
        apply(tickersEvent.parse(JSON.parse(String(message.data))));
      } catch (error) {
        console.warn("stream: invalid event skipped:", error);
      }
    };
    source.addEventListener("snapshot", handle((e) => store.applySnapshot(e)));
    source.addEventListener("tickers", handle((e) => store.applyTickers(e)));
    source.onopen = () => store.setConnected(true);
    source.onerror = () => store.setConnected(false);
    return () => {
      source.close();
      store.setConnected(false);
    };
  }, [store]);

  const rows = useSyncExternalStore(store.subscribe, store.getRows, store.getRows);
  const connected = useSyncExternalStore(store.subscribe, store.getConnected, store.getConnected);
  return { rows, connected, precision, loadError };
}
