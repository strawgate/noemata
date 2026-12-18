/** Thrown when reachable view scalars share a name but have different definitions. */
export class ConflictingCommonExpressionError extends Error {
  readonly scalar: string;

  constructor(scalar: string) {
    super(
      `View scalar "${scalar}" has conflicting definitions across the tables this query ` +
        `references — the same name is bound to different expressions, so neither can be ` +
        `emitted safely. Rename one of the "${scalar}" scalars, or align their definitions.`,
    );
    this.name = 'ConflictingCommonExpressionError';
    this.scalar = scalar;
  }

  static is(value: unknown): value is ConflictingCommonExpressionError {
    return value instanceof ConflictingCommonExpressionError;
  }
}

/** Thrown when a table alias would resolve to a sibling CTE's physical table name. */
export class AliasCapturesPhysicalTableError extends Error {
  /** The alias whose CTE body's physical reference would be captured. */
  readonly alias: string;
  /** The physical table it reads — also the name of the sibling alias/CTE. */
  readonly table: string;

  constructor(alias: string, table: string) {
    super(
      `Table alias "${alias}" reads the physical table "${table}", but this query also ` +
        `references the sibling alias "${table}", whose CTE would capture that reference ` +
        `(ClickHouse resolves top-level WITH names inside sibling CTE bodies) and silently ` +
        `combine both aliases' filters. Read the two aliases from separate queries/blocks — ` +
        `a subquery nested inside this query still counts as this query — or rename the ` +
        `"${table}" alias away from the physical table name.`,
    );
    this.name = 'AliasCapturesPhysicalTableError';
    this.alias = alias;
    this.table = table;
  }

  static is(value: unknown): value is AliasCapturesPhysicalTableError {
    return value instanceof AliasCapturesPhysicalTableError;
  }
}

/** Thrown when table scalars contain a cyclic dependency. */
export class CyclicScalarDependencyError extends Error {
  readonly table: string;

  readonly path: readonly string[];

  constructor(table: string, path: readonly string[]) {
    super(`Cyclic scalar dependency in table "${table}": ${path.join(' -> ')}`);
    this.name = 'CyclicScalarDependencyError';
    this.table = table;
    this.path = path;
  }

  static is(value: unknown): value is CyclicScalarDependencyError {
    return value instanceof CyclicScalarDependencyError;
  }
}

/**
 * Thrown when a compile left a nested level uncompiled: the level mapping did
 * not reach every node that carries a render context. An uncompiled level
 * keeps its view aliases, scalars, and time filters as written, so the
 * statement would run against the physical tables unfiltered.
 */
export class UncompiledNestedLevelError extends Error {
  /** The nested levels reachable from the level being compiled. */
  readonly reachable: number;
  /** The nested levels the mapping compiled. */
  readonly compiled: number;

  constructor(reachable: number, compiled: number) {
    super(
      `Internal invariant: ${reachable} nested query levels are reachable from a level, but ` +
        `the compile reached ${compiled}. A level in a position the level mapping does not ` +
        `traverse would run uncompiled.`,
    );
    this.name = 'UncompiledNestedLevelError';
    this.reachable = reachable;
    this.compiled = compiled;
  }

  static is(value: unknown): value is UncompiledNestedLevelError {
    return value instanceof UncompiledNestedLevelError;
  }
}

/**
 * Thrown when a query level reads columns of a declared table that the
 * table's declaration does not list. A declared table has the columns of its
 * declaration, including when the catalog holds more.
 */
export class UndeclaredColumnError extends Error {
  /** The view table alias the level reads. */
  readonly alias: string;
  /** The declared physical table. */
  readonly table: string;
  /** The columns the level reads that the declaration does not list. */
  readonly columns: readonly string[];

  constructor(alias: string, table: string, columns: readonly string[]) {
    const names = columns.map((column) => `"${column}"`).join(', ');
    const one = columns.length === 1;
    super(
      `The query reads ${names} from the view table "${alias}", but the \`table\` declaration ` +
        `of "${table}" does not list ${one ? 'that column' : 'those columns'}. A declared ` +
        `table has the columns of its declaration. Add ${one ? 'the column' : 'the columns'} ` +
        `to the declaration, or read a declared column.`,
    );
    this.name = 'UndeclaredColumnError';
    this.alias = alias;
    this.table = table;
    this.columns = columns;
  }

  static is(value: unknown): value is UndeclaredColumnError {
    return value instanceof UndeclaredColumnError;
  }
}
