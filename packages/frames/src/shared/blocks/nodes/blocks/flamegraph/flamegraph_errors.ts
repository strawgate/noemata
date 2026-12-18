/**
 * Thrown when the rows given to `@block/flamegraph` do not form a call tree:
 * a repeated `node_id`, a `parent_id` that names no row, a parent cycle, or a value
 * that is not a non-negative number. The message names the channel, its
 * column, and the row. Also thrown when the query returns more nodes than the
 * block draws.
 */
export class FlameGraphDataError extends Error {
  constructor(message: string) {
    super(`@block/flamegraph: ${message}`);
    this.name = 'FlameGraphDataError';
  }

  static is(value: unknown): value is FlameGraphDataError {
    return value instanceof FlameGraphDataError;
  }
}
