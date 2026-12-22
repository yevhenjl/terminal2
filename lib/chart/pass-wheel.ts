import type { WheelEvent } from "react";

/** A card over the chart that takes the pointer must not stop the chart from scrolling (PRD §4): the wheel goes on to the canvas under it. */
export function passWheel(e: WheelEvent): void {
  const canvas = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el instanceof HTMLCanvasElement);
  canvas?.dispatchEvent(new globalThis.WheelEvent("wheel", e.nativeEvent));
}
