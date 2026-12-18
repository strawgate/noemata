/**
 * Rows by `node_id`, keyed so that equal IDs share a key whatever form Arrow
 * reads them in:
 *
 * - Arrow reads 64-bit integers as `bigint` and narrower ones as `number`, so
 *   a `bigint` within the safe-integer range keys as the `number` of the same
 *   value. A larger `bigint` keys as itself, which `Map` compares by value.
 * - ClickHouse sends UUID, IPv6, FixedString(N), Int128, UInt128, Int256 and
 *   UInt256 as Arrow FixedSizeBinary, which reads as a new `Uint8Array` for
 *   each cell. Binary IDs key by their bytes, in a map of their own so that
 *   no binary ID matches a string ID.
 */
export class FlameRowIndex {
  readonly #scalar = new Map<unknown, number>();
  readonly #binary = new Map<string, number>();

  /** The row of `id`, or `undefined` when no row has it. */
  get(id: unknown): number | undefined {
    return ArrayBuffer.isView(id)
      ? this.#binary.get(bytesKey(id))
      : this.#scalar.get(scalarKey(id));
  }

  /** Records `row` for `id`; returns the row that already has `id`, if any. */
  add(id: unknown, row: number): number | undefined {
    if (ArrayBuffer.isView(id)) {
      return addOnce(this.#binary, bytesKey(id), row);
    }
    return addOnce(this.#scalar, scalarKey(id), row);
  }
}

/** An ID reading as text for an error message; binary IDs print as hex. */
export function formatFlameID(id: unknown): string {
  if (!ArrayBuffer.isView(id)) {
    return String(id);
  }
  let hex = '';
  for (const byte of bytesOf(id)) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

const MAX_SAFE_ID = BigInt(Number.MAX_SAFE_INTEGER);

function scalarKey(id: unknown): unknown {
  if (typeof id !== 'bigint' || id > MAX_SAFE_ID || id < -MAX_SAFE_ID) {
    return id;
  }
  return Number(id);
}

/** One UTF-16 code unit per byte, which keeps every byte sequence distinct. */
function bytesKey(id: ArrayBufferView): string {
  const bytes = bytesOf(id);
  if (bytes.length <= BYTES_PER_CALL) {
    return fromCharCodes(bytes);
  }
  let key = '';
  for (let start = 0; start < bytes.length; start += BYTES_PER_CALL) {
    key += fromCharCodes(bytes.subarray(start, start + BYTES_PER_CALL));
  }
  return key;
}

/**
 * `String.fromCharCode` over a byte array. `Reflect.apply` takes the typed
 * array as is; spreading it into arguments costs three times as much per key.
 */
function fromCharCodes(bytes: Uint8Array): string {
  return Reflect.apply(String.fromCharCode, null, bytes);
}

/** Bounds the arguments of one `String.fromCharCode` call for a wide FixedString. */
const BYTES_PER_CALL = 4096;

function bytesOf(id: ArrayBufferView): Uint8Array {
  return id instanceof Uint8Array ? id : new Uint8Array(id.buffer, id.byteOffset, id.byteLength);
}

function addOnce<K>(map: Map<K, number>, key: K, row: number): number | undefined {
  const existing = map.get(key);
  if (existing === undefined) {
    map.set(key, row);
  }
  return existing;
}
