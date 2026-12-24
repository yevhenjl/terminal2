"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useServerStream } from "@/lib/stream/use-server-stream";
import { fetchAssetList } from "./api-client";

/**
 * Rows of the asset list: start-up numbers from `/api/symbols`, then the server's `snapshot` and
 * `tickers` events from the page's shared `/api/stream` connection (PRD §3, §10.5).
 */
export function useAssetFeed() {
  const { assets: store } = useServerStream();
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

  const rows = useSyncExternalStore(store.subscribe, store.getRows, store.getRows);
  const connected = useSyncExternalStore(store.subscribe, store.getConnected, store.getConnected);
  const lateSec = useSyncExternalStore(store.subscribe, store.getLateSec, store.getLateSec);
  return { rows, connected, lateSec, precision, loadError };
}
