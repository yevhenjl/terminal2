import { useSyncExternalStore } from "react";
import { formatUsdt } from "@/lib/book/bins";
import type { BookFrame } from "@/lib/book/order-book";

export type ShownBook = Pick<BookFrame, "symbol" | "walls">;

let current: ShownBook | null = null;
const listeners = new Set<() => void>();
const keyOf = (book: ShownBook | null) =>
  (book ? `${book.symbol}|${book.walls.map((w) => `${w.side}${w.from}:${w.confirmed}:${formatUsdt(w.usdt)}`).join(",")}` : "");

/** The Walls of the shown order book for the plan card, set with every book frame; its readers re-render only when a Wall changed. */
export function setBookWalls(book: ShownBook | null): void {
  if (keyOf(book) === keyOf(current)) return;
  current = book;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Null while the order book strip is off or its book is not live. */
export const useBookWalls = (): ShownBook | null => useSyncExternalStore(subscribe, () => current, () => null);
