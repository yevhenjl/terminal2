"use client";

import { useEffect } from "react";
import { reportFocus } from "./report";

/** Tells the server which symbols are on this page's charts (PRD §3), on every change and every `focus.refreshSec`. */
export function useFocusReport(symbols: readonly string[]): void {
  const key = symbols.join(",");
  useEffect(() => reportFocus(key === "" ? [] : key.split(",")), [key]);
}
