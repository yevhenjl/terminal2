import type { Severity } from "@/lib/types";

/** Severity colours of PRD §11.1 (grey-blue, yellow, red) and their names, shared by cards, markers and the history. */
export const SEVERITY_STYLE: Record<Severity, { color: string; label: string }> = {
  info: { color: "#7e9bc0", label: "Инфо" },
  warning: { color: "#f0b90b", label: "Внимание" },
  critical: { color: "#ff4d4f", label: "Критично" },
};
