import { Type, type DataType } from '@uwdata/flechette';

/**
 * How a colour channel's values scale: `numeric` ramps over them (a continuous
 * or binned scale), `categorical` gives each distinct value its own colour.
 * Inferred once in the reducer so every renderer downstream agrees.
 */
export type ColorChannelKind = 'numeric' | 'categorical';

/**
 * Infer a channel's kind from its readings: numeric when every non-null value
 * is a number (and at least one exists), categorical otherwise — including the
 * all-null column, which has nothing to ramp over.
 */
export function inferColorChannelKind(values: Iterable<unknown>): ColorChannelKind {
  let sawNumber = false;
  for (const value of values) {
    if (value === null || value === undefined) {
      continue;
    }
    if (typeof value === 'number' || typeof value === 'bigint') {
      sawNumber = true;
      continue;
    }
    return 'categorical';
  }
  return sawNumber ? 'numeric' : 'categorical';
}

/**
 * A channel's kind from its column's Arrow type, read without the cells:
 * numeric for integers, floats, and decimals (also dictionary-encoded), and
 * categorical for every other type.
 */
export function colorChannelKindOfType(type: DataType): ColorChannelKind {
  const cells = type.typeId === Type.Dictionary ? type.dictionary : type;
  return cells.typeId === Type.Int || cells.typeId === Type.Float || cells.typeId === Type.Decimal
    ? 'numeric'
    : 'categorical';
}
