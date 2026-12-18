import { ChartTooltip, type ChartTooltipRow } from '../util/chart_tooltip.tsx';
import { CursorTooltip } from '../util/cursor_tooltip.tsx';

export interface FlameTooltipProps {
  clientX: number;
  clientY: number;
  label: string;
  /** Swatch colour of the frame. */
  color: string;
  /** Formatted total and its share of the root. */
  total: string;
  /** Formatted self value and its share of the root. */
  self: string;
  /** Share of the zoomed frame, shown while zoomed. */
  ofFocus?: string;
  /** The formatted `color` reading, such as the frame type. */
  colorValue?: string;
  /** The `detail` reading, such as `file:line`. */
  detail?: string;
}

/** Shows a frame's label, values, and optional details beside the pointer. */
export function FlameTooltip({
  clientX,
  clientY,
  label,
  color,
  total,
  self,
  ofFocus,
  colorValue,
  detail,
}: FlameTooltipProps) {
  const rows: ChartTooltipRow[] = [
    { key: 'Total', value: total, color, emphasized: true },
    { key: 'Self', value: self },
  ];
  if (ofFocus !== undefined) {
    rows.push({ key: 'Of zoom', value: ofFocus });
  }
  if (colorValue !== undefined && colorValue !== '') {
    rows.push({ key: '', value: colorValue, muted: true });
  }
  return (
    <CursorTooltip clientX={clientX} clientY={clientY}>
      <ChartTooltip
        header={label}
        rows={rows}
        {...(detail !== undefined && detail !== '' && { footer: detail })}
      />
    </CursorTooltip>
  );
}
