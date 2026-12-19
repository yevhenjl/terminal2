// Chart time is UTC seconds; only the labels are local (PRD §5, «Отображение»): data is never shifted.
const dateTime = new Intl.DateTimeFormat("ru-RU", {
  day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
});
const hourMinute = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", hour12: false });
const day = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit" });

/** Crosshair label: local date and time of a UTC-seconds timestamp. */
export const formatCrosshairTime = (utcSeconds: number): string => dateTime.format(utcSeconds * 1000);

/** Axis tick label: local time of day within a day, the date at a day boundary. */
export function formatTickMark(utcSeconds: number, isDayBoundary: boolean): string {
  return (isDayBoundary ? day : hourMinute).format(utcSeconds * 1000);
}
