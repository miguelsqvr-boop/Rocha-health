import { formatMonthYear } from "./format";

export interface DateLabel {
  text: string;
  x: number;
  anchor: "start" | "middle" | "end";
}

/** Average width of a character of an 11px label, rounded up. */
const CHAR = 6.5;
const GAP = 10;

/**
 * Labels under a time axis of this width, for these dates (in order, x from 0
 * to width). Dates too close to be written side by side share one label:
 * "Oct – Nov 26", "Dec 24 – Feb 25".
 */
export function dateLabels(ticks: { date: string; x: number }[], width: number): DateLabel[] {
  let groups = ticks.map((t) => [t]);
  for (;;) {
    const labels = groups.map((group) => place(group, width));
    const clash = labels.findIndex((label, i) => i > 0 && label.left < labels[i - 1].right + GAP);
    if (clash < 0) return labels.map(({ text, x, anchor }) => ({ text, x, anchor }));
    groups = [...groups.slice(0, clash - 1), [...groups[clash - 1], ...groups[clash]], ...groups.slice(clash + 1)];
  }
}

function place(group: { date: string; x: number }[], width: number): DateLabel & { left: number; right: number } {
  const text = rangeText(formatMonthYear(group[0].date), formatMonthYear(group.at(-1)!.date));
  const size = text.length * CHAR;
  const middle = (group[0].x + group.at(-1)!.x) / 2;
  // Kept inside the chart: a label at either end starts or stops there.
  if (middle - size / 2 < 0) return { text, x: 0, anchor: "start", left: 0, right: size };
  if (middle + size / 2 > width) return { text, x: width, anchor: "end", left: width - size, right: width };
  return { text, x: middle, anchor: "middle", left: middle - size / 2, right: middle + size / 2 };
}

/** The year is written once when both ends share it. */
function rangeText(from: string, to: string): string {
  if (from === to) return to;
  const year = to.slice(to.lastIndexOf(" "));
  return `${from.endsWith(year) ? from.slice(0, -year.length) : from} – ${to}`;
}
