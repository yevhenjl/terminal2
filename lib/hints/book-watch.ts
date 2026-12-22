import type { BookStatus } from "@/lib/book/book-engine";

/**
 * Since when the shown order book is out of sync, for H16: a book that was live and is not any more, whether it is
 * resyncing or its exchange went away. A book still loading, absent or hidden is not a desync: it shows nothing that
 * could mislead. `key` names the book (symbol and source): a switch starts over.
 */
export class BookWatch {
  private key: string | null = null;
  private wasLive = false;
  private lostAt: number | null = null;

  update(key: string | null, status: BookStatus, now: number): void {
    if (key !== this.key) {
      this.key = key;
      this.wasLive = false;
      this.lostAt = null;
    }
    if (key === null) return;
    if (status === "live") {
      this.wasLive = true;
      this.lostAt = null;
    } else if (this.wasLive) {
      this.lostAt ??= now;
    }
  }

  lostMs(now: number): number | null {
    return this.lostAt === null ? null : now - this.lostAt;
  }
}
