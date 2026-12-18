import type { NumberFormatter } from '@noemata/format/format_utils.ts';

/**
 * Format an optional colour-channel value for a tooltip: run numbers through
 * the color formatter when one is set, otherwise stringify. Empty when absent.
 */
export function formatColorValue(value: unknown, formatter: NumberFormatter | null): string {
  if (value === null || value === undefined) {
    return '';
  }
  if ((typeof value === 'number' || typeof value === 'bigint') && formatter) {
    return formatter(Number(value));
  }
  return String(value);
}
