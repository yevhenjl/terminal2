/** Presses that closed a menu on the chart: such a press is not also the click that something else on the chart waits for. */
const presses = new WeakSet<Event>();

export const markDismissPress = (e: Event): void => { presses.add(e); };
export const isDismissPress = (e: Event): boolean => presses.has(e);
