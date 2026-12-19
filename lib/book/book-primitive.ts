import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import { barFraction, type BookScale } from "./bins";
import type { BookFrame, BookStatus } from "./book-engine";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const STRIP = DEFAULTS.book.strip;

/** What the strip says instead of bars, or null while the book is live. */
export function statusText(status: BookStatus): string | null {
  switch (status) {
    case "live": return null;
    case "idle":
    case "loading": return "Стакан Bybit: загрузка";
    case "resyncing": return "Стакан Bybit: пересборка";
    case "absent": return "Стакан Bybit: символа нет на Bybit";
    case "unavailable": return "Стакан Bybit: нет данных";
  }
}

/**
 * The order book strip of PRD §6 as a series primitive on the candles: a horizontal histogram along the right
 * edge of the main pane, bids green and asks red, each bar's y from `priceToCoordinate`, so zoom and scroll move it
 * with the price scale; the snapshot's coverage bounds dashed. It draws the last frame it was given; frames come
 * at most every `book.strip.redrawMs`.
 */
export class BookStripPrimitive implements ISeriesPrimitive<Time> {
  private params: SeriesAttachedParameter<Time> | null = null;
  private frame: BookFrame | null = null;
  private status: BookStatus = "idle";
  private shown = true;
  private scale: BookScale = STRIP.scale;
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    this.views = [{ renderer: () => (this.shown ? { draw: (target) => this.draw(target) } : null) }];
  }

  attached(params: SeriesAttachedParameter<Time>): void {
    this.params = params;
  }

  detached(): void {
    this.params = null;
  }

  setFrame(frame: BookFrame | null): void {
    this.frame = frame;
    if (frame) this.status = frame.status;
    this.params?.requestUpdate();
  }

  setStatus(status: BookStatus): void {
    if (status === this.status) return;
    this.status = status;
    this.params?.requestUpdate();
  }

  setShown(shown: boolean): void {
    if (shown === this.shown) return;
    this.shown = shown;
    this.params?.requestUpdate();
  }

  setScale(scale: BookScale): void {
    if (scale === this.scale) return;
    this.scale = scale;
    this.params?.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {}

  private y(price: number): number | null {
    return this.params?.series.priceToCoordinate(price) ?? null;
  }

  private draw(target: Target): void {
    const frame = this.frame;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const right = mediaSize.width;
      const width = Math.min(STRIP.widthPx, right);
      const left = right - width;
      const text = statusText(this.status);
      if (text) {
        ctx.globalAlpha = 0.8;
        ctx.fillStyle = STRIP.colors.coverage;
        ctx.font = "10px sans-serif";
        ctx.textAlign = "right";
        ctx.textBaseline = "top";
        ctx.fillText(text, right - 4, 4);
      }
      if (!frame || this.status !== "live") {
        ctx.globalAlpha = 1;
        return;
      }
      ctx.globalAlpha = STRIP.alpha;
      for (const bin of frame.bins) {
        const yTop = this.y(bin.to);
        const yBottom = this.y(bin.from);
        if (yTop === null || yBottom === null) continue;
        const top = Math.min(yTop, yBottom);
        const span = Math.abs(yBottom - yTop);
        // a 1 px gap between bins once they are tall enough to spare it
        const height = Math.max(1, span > 2 ? span - 1 : span);
        if (top > mediaSize.height || top + height < 0) continue;
        // the larger side first, so a bin around the price that holds both shows both
        const sides: [number, string][] = [[bin.bidUsdt, STRIP.colors.bid], [bin.askUsdt, STRIP.colors.ask]];
        sides.sort((a, b) => b[0] - a[0]);
        for (const [usdt, color] of sides) {
          const w = barFraction(usdt, frame.maxUsdt, this.scale) * width;
          if (w <= 0) continue;
          ctx.fillStyle = color;
          ctx.fillRect(right - w, top, w, height);
        }
      }
      // past the snapshot's farthest levels the book is unknown: the emptiness there is not «no orders»
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = STRIP.colors.coverage;
      ctx.lineWidth = 1;
      ctx.setLineDash([...STRIP.coverageDash]);
      for (const price of [frame.coverage.bid, frame.coverage.ask]) {
        const y = price === null ? null : this.y(price);
        if (y === null || y < 0 || y > mediaSize.height) continue;
        ctx.beginPath();
        ctx.moveTo(left, Math.round(y) + 0.5);
        ctx.lineTo(right, Math.round(y) + 0.5);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    });
  }
}
