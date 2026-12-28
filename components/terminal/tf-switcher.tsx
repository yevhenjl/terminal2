import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { TIMEFRAMES } from "@/lib/chart/timeframes";
import type { TF } from "@/lib/types";

export interface TfSwitcherProps {
  tf: TF;
  onChange: (tf: TF) => void;
}

/** The timeframe of the chart as a drop-down menu; its hotkeys 1–5 (PRD §4) stand beside the options. */
export function TfSwitcher({ tf, onChange }: TfSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>("[aria-checked=true]")?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // The keys the menu takes do not reach the window: there the arrows move along the asset list and Esc closes panels
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.stopPropagation();
      e.preventDefault();
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? [])];
      const at = items.indexOf(document.activeElement as HTMLElement);
      items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (e.key === "Tab" || /^[1-9]$/.test(e.key)) {
      setOpen(false); // a digit goes on to the window, which switches the timeframe
    }
  };

  return (
    <div ref={rootRef} className="relative" onKeyDown={onKeyDown} data-testid="tf-switcher">
      <button
        ref={triggerRef} type="button" onClick={() => setOpen(!open)}
        aria-haspopup="menu" aria-expanded={open} aria-label={`Таймфрейм: ${tf}`} title="Таймфрейм (1–5)"
        className="flex items-center gap-0.5 rounded-md border border-input px-1.5 py-0.5 text-xs font-medium hover:bg-accent"
        data-testid="tf-current"
      >
        {/* as wide as the longest option, so a switch does not move the rest of the header */}
        <span className="min-w-6 text-left">{tf}</span>
        <ChevronDown className="size-3 text-muted-foreground" aria-hidden />
      </button>
      {open && (
        <div
          ref={menuRef} role="menu" aria-label="Таймфрейм"
          className="absolute top-full left-0 z-30 mt-1 flex w-20 flex-col rounded-md border border-border bg-background p-1 shadow-lg"
          data-testid="tf-menu"
        >
          {TIMEFRAMES.map((option, i) => (
            <button
              key={option} type="button" role="menuitemradio" aria-checked={tf === option} tabIndex={-1}
              onClick={(e) => {
                setOpen(false);
                if (e.detail === 0) triggerRef.current?.focus(); // picked with Enter or Space
                if (option !== tf) onChange(option);
              }}
              className={`flex items-center justify-between rounded px-2 py-1 text-xs font-medium outline-none hover:bg-accent focus-visible:bg-accent ${
                tf === option ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground focus-visible:text-foreground"
              }`}
              data-testid={`tf-${option}`}
            >
              {option}
              <kbd className="font-sans text-[10px] font-normal text-muted-foreground">{i + 1}</kbd>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
