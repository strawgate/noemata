import type { InternedHolder, InternedMark } from '../interned_mark.ts';
import type { QueryDialect } from '../query_dialect.ts';
import type { QueryBuilder, QueryExpressionNode } from '../query_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryCatalogs } from '../query_catalogs.ts';
import { NodeRead } from '../node_read.ts';
import { CyclicScalarDependencyError } from './compile_errors.ts';
import type { FactsAndNames } from './expression_facts.ts';
import { factsAndNames, markExpressionFacts } from './expression_facts.ts';
import { levelNames } from './references.ts';
import type { ColumnPaths, ScalarColumnReads } from './narrowing.ts';
import { columnPaths, disjunction, readsWholeColumns, splitScope } from './narrowing.ts';
import type { PartitionMembers } from './partition_members.ts';
import { NO_MEMBERS, partitionMembers, tableScope } from './partition_members.ts';
import type { ViewAggregateSpec, ViewScalarSpec, WholePartitionsBody } from './view_spec.ts';
import { markClassifiedScalars, projectedItem, withEntry } from './view_spec.ts';
import { structuralKey } from './with_entries.ts';

/** A table scalar's expression and placement metadata. */
export interface TableScalar {
  body: QueryExpressionNode;
  /** See `ViewAggregateSpec.derived`. */
  derived: boolean;
  /** See `ViewScalarSpec.internal`. */
  internal: boolean;
  /** See `ViewAggregateSpec.wholePartitions`. Read only for a promoted aggregate. */
  wholePartitions?: { body: QueryExpressionNode; partition: string };
  /** See `ViewScalarSpec.determines`. */
  determines?: readonly QueryExpressionNode[];
}

export interface ClassifiedTableScalars {
  scalars: Map<string, ViewScalarSpec>;
  aggregates: Map<string, ViewAggregateSpec>;
}

interface Classified {
  /** Evaluates an aggregate, itself or through a scalar it reads. */
  aggregate: boolean;
  /** Evaluates a window function, itself or through a scalar it reads. */
  window: boolean;
  /** Promoted to a `WITH` scalar: aggregate, and no window of its own. */
  promoted: boolean;
  /** See `ViewAggregateSpec.measured`. */
  measured: boolean;
  /** See `ViewAggregateSpec.scope`. */
  scope: QueryExpressionNode | undefined;
  /** See `ViewScalarSpec.columns`. */
  columns: ReadonlySet<string> | undefined;
  /** See `ViewScalarSpec.partition`. */
  partition: PartitionMembers | undefined;
  /**
   * See `ViewScalarSpec.readsColumn`. Inside another scalar's body a promoted
   * aggregate reads as a physical column.
   */
  readsColumn: boolean;
  /** See `ViewScalarSpec.wholeColumns`; true for a promoted aggregate. */
  wholeColumns: boolean;
}

/**
 * Returns the scalar the bare `name` reads inside the body of the scalar
 * `self`, or `undefined` when it reads a physical column. A view table renders
 * its scalars as select aliases over the physical table, where a scalar's own
 * name inside its body reads the column it shadows.
 */
export function scalarRead<T>(
  scalars: ReadonlyMap<string, T>,
  self: string | undefined,
  name: string,
): T | undefined {
  return name === self ? undefined : scalars.get(name);
}

interface Classification {
  resolved: Map<string, Classified>;
  result: ClassifiedTableScalars;
}

/** What classification reads from one table scalar's expressions. */
interface ScalarReads {
  /** The facts and names of the scalar's body. */
  body: FactsAndNames;
  /** The column paths of the scalar's body. */
  paths: ColumnPaths;
  /** The facts and names of `TableScalar.wholePartitions`, when the scalar declares one. */
  wholePartitions: FactsAndNames | undefined;
}

/** Collects the expression facts and column paths used for classification. */
function readScalar(scalar: TableScalar, parser: QueryParser): ScalarReads {
  return {
    body: factsAndNames(scalar.body, parser.context),
    paths: columnPaths(NodeRead.of(scalar.body), parser),
    wholePartitions:
      scalar.wholePartitions === undefined
        ? undefined
        : factsAndNames(scalar.wholePartitions.body, parser.context),
  };
}

/** Walks each expression of every scalar in `scalars` for classification. */
function readScalars(
  scalars: ReadonlyMap<string, TableScalar>,
  parser: QueryParser,
): Map<string, ScalarReads> {
  const reads = new Map<string, ScalarReads>();
  for (const [name, scalar] of scalars) {
    reads.set(name, readScalar(scalar, parser));
  }
  return reads;
}

/** Facts that depend only on a scalar's expressions and their dialect. */
export class PreparedScalar implements ScalarReads, InternedHolder {
  readonly input: TableScalar;
  readonly body: FactsAndNames;
  readonly paths: ColumnPaths;
  readonly wholePartitions: FactsAndNames | undefined;
  /** Includes self-references until the table assigns a name to this scalar. */
  readonly dependencies: ReadonlySet<string>;
  /** Whether an expression holds text the dialect cannot read. */
  readonly contextual: boolean;

  constructor(scalar: TableScalar, parser: QueryParser) {
    this.input = scalar;
    const reads = readScalar(scalar, parser);
    this.body = reads.body;
    this.paths = reads.paths;
    this.wholePartitions = reads.wholePartitions;
    const named = [
      reads.body.names,
      ...(scalar.determines ?? []).map((expression) => levelNames(expression, parser.context)),
    ];
    if (scalar.wholePartitions !== undefined) {
      named.push(reads.wholePartitions!.names, new Set([scalar.wholePartitions.partition]));
    }
    const dependencies = new Set<string>();
    let contextual = false;
    for (const names of named) {
      if (names === undefined) {
        contextual = true;
        continue;
      }
      for (const reference of names) {
        dependencies.add(reference);
      }
    }
    this.dependencies = dependencies;
    this.contextual = contextual;
  }

  markInterned(mark: InternedMark): void {
    mark.node(this.input.body);
    if (this.input.wholePartitions !== undefined) {
      mark.node(this.input.wholePartitions.body);
    }
    if (this.input.determines !== undefined) {
      for (const expression of this.input.determines) {
        mark.node(expression);
      }
    }
    markExpressionFacts(this.body.facts, mark);
    if (this.wholePartitions !== undefined) {
      markExpressionFacts(this.wholePartitions.facts, mark);
    }
  }
}

/**
 * Prepares one scalar definition graph; overlays only reclassify affected
 * dependencies. A preparation that extends another, such as a derived
 * table's scalars over its base's, classifies only the scalars it adds or
 * changes and the scalars that read them.
 */
export class PreparedTableScalars implements InternedHolder {
  readonly #build: QueryBuilder;
  readonly #table: string;
  readonly #scalars = new Map<string, TableScalar>();
  readonly #dialect: QueryDialect;
  readonly #extends: PreparedTableScalars | undefined;
  #base: Classification | undefined;
  /** The epoch of the latest `InternedMark` that visited the preparation; 0 before the first. */
  #marked = 0;
  readonly #dependents = new Map<string, Set<string>>();
  readonly #contextual = new Set<string>();
  readonly #prepared: ReadonlyMap<string, PreparedScalar>;
  /** The prepared reads of a scalar of `#scalars`. */
  readonly #preparedReads = (name: string): ScalarReads => this.#prepared.get(name)!;

  /** Classifies `definitions` prepared for `dialect` under the names assigned by this table. */
  constructor(
    build: QueryBuilder,
    table: string,
    definitions: ReadonlyMap<string, PreparedScalar>,
    dialect: QueryDialect,
    extended?: PreparedTableScalars,
  ) {
    this.#build = build;
    this.#table = table;
    this.#prepared = definitions;
    this.#dialect = dialect;
    this.#extends = extended !== undefined && extended.#dialect === dialect ? extended : undefined;
    for (const [name, prepared] of definitions) {
      this.#scalars.set(name, prepared.input);
      if (prepared.contextual) {
        this.#contextual.add(name);
      }
      for (const reference of prepared.dependencies) {
        if (reference === name) {
          continue;
        }
        let dependents = this.#dependents.get(reference);
        if (dependents === undefined) {
          dependents = new Set();
          this.#dependents.set(reference, dependents);
        }
        dependents.add(name);
      }
    }
  }

  get result(): ClassifiedTableScalars {
    return this.#classification().result;
  }

  /** Several relations can extend the same preparation. Visit each once per mark. */
  markInterned(mark: InternedMark): void {
    if (this.#marked === mark.epoch) {
      return;
    }
    this.#marked = mark.epoch;
    for (const prepared of this.#prepared.values()) {
      mark.holder(prepared);
    }
    const base = this.#base;
    if (base !== undefined) {
      for (const classified of base.resolved.values()) {
        if (classified.scope !== undefined) {
          mark.node(classified.scope);
        }
      }
      markClassifiedScalars(base.result, mark);
    }
    this.#extends?.markInterned(mark);
  }

  /** The classification of every scalar, completed on the first read. */
  #classification(): Classification {
    if (this.#base === undefined || this.#base.resolved.size !== this.#scalars.size) {
      const reuse =
        this.#base !== undefined
          ? { base: this.#base, affected: new Set<string>() }
          : this.#extends !== undefined
            ? { base: this.#extends.#classification(), affected: this.#changedFrom(this.#extends) }
            : undefined;
      this.#base = classify(
        this.#build,
        this.#table,
        this.#scalars,
        this.#dialect,
        this.#preparedReads,
        reuse,
      );
    }
    return this.#base;
  }

  /** The scalars this preparation adds to or changes from `base`, and the scalars that read them. */
  #changedFrom(base: PreparedTableScalars): Set<string> {
    const changed = new Set<string>();
    for (const [name, scalar] of this.#scalars) {
      if (base.#scalars.get(name) !== scalar) {
        changed.add(name);
      }
    }
    return this.#affectedBy(changed);
  }

  /** `names` with every scalar whose classification can depend on them. */
  #affectedBy(names: Set<string>): Set<string> {
    const affected = new Set(names);
    for (const name of this.#contextual) {
      affected.add(name);
    }
    for (const name of affected) {
      for (const dependent of this.#dependents.get(name) ?? []) {
        affected.add(dependent);
      }
    }
    return affected;
  }

  /** Applies execution-independent scalar definitions without changing the prepared graph. */
  withScalars(overrides: ReadonlyMap<string, TableScalar>): ClassifiedTableScalars {
    const changed = new Set<string>();
    for (const [name, scalar] of overrides) {
      if (this.#scalars.get(name) !== scalar) {
        changed.add(name);
      }
    }
    if (changed.size === 0) {
      return this.result;
    }
    const affected = this.#affectedBy(changed);
    if (this.#base === undefined && this.#extends !== undefined) {
      this.#classification();
    }
    if (this.#base === undefined) {
      // Classify only definitions whose dependencies the invocation does not replace.
      const unchanged = new Map<string, TableScalar>();
      for (const [name, scalar] of this.#scalars) {
        if (!affected.has(name)) {
          unchanged.set(name, scalar);
        }
      }
      this.#base = classify(
        this.#build,
        this.#table,
        unchanged,
        this.#dialect,
        this.#preparedReads,
      );
    }
    const scalars = new Map(this.#scalars);
    const changedReads = new Map<string, ScalarReads>();
    for (const name of changed) {
      const scalar = overrides.get(name)!;
      scalars.set(name, scalar);
      changedReads.set(name, readScalar(scalar, this.#dialect));
    }
    const readsOf = (name: string) => changedReads.get(name) ?? this.#preparedReads(name);
    return classify(this.#build, this.#table, scalars, this.#dialect, readsOf, {
      base: this.#base,
      affected,
    }).result;
  }
}

/**
 * Classifies table scalars and aggregates, resolving their column
 * dependencies. `build` builds their select items and `WITH` entries.
 */
export function classifyTableScalars(
  build: QueryBuilder,
  table: string,
  scalars: ReadonlyMap<string, TableScalar>,
  dialect: QueryParser & QueryCatalogs,
): ClassifiedTableScalars {
  const reads = readScalars(scalars, dialect);
  return classify(build, table, scalars, dialect, (name) => reads.get(name)!).result;
}

/** Classifies `scalars` from `reads`, which answers the reads of every scalar in `scalars`. */
function classify(
  build: QueryBuilder,
  table: string,
  scalars: ReadonlyMap<string, TableScalar>,
  dialect: QueryParser & QueryCatalogs,
  reads: (name: string) => ScalarReads,
  reuse?: { base: Classification; affected: ReadonlySet<string> },
): Classification {
  const classified = new Map<string, Classified>();
  if (reuse !== undefined) {
    for (const [name, value] of reuse.base.resolved) {
      if (!reuse.affected.has(name)) {
        classified.set(name, value);
      }
    }
  }
  const visiting: string[] = [];
  const scope = tableScope(scalars, []);
  /** Members by their windows' structural keys, so scalars over one partition share one object. */
  const membersByPartition = new Map<string, PartitionMembers>();

  /** Resolves scalar names to physical columns, or returns `undefined` when resolution fails. */
  function resolve(
    self: string,
    names: ReadonlySet<string> | undefined,
  ): ReadonlySet<string> | undefined {
    if (names === undefined) {
      return undefined;
    }
    const columns = new Set<string>();
    for (const name of names) {
      const dependency = scalarRead(scalars, self, name);
      if (dependency === undefined) {
        columns.add(name);
        continue;
      }
      const read = classify(name, dependency);
      if (read.columns === undefined) {
        return undefined;
      }
      for (const column of read.columns) {
        columns.add(column);
      }
    }
    return columns;
  }

  /** The members the partitions of `windows` share; none when a partition cannot be read. */
  function membersOf(
    windows: ReadonlyArray<readonly QueryExpressionNode[]> | undefined,
  ): PartitionMembers {
    if (windows === undefined) {
      return NO_MEMBERS;
    }
    const key = JSON.stringify(windows.map((window) => window.map(structuralKey)));
    let members = membersByPartition.get(key);
    if (members === undefined) {
      members = partitionMembers(windows, scope, scalars, dialect, build);
      membersByPartition.set(key, members);
    }
    return members;
  }

  function classify(name: string, scalar: TableScalar): Classified {
    const existing = classified.get(name);
    if (existing !== undefined) {
      return existing;
    }
    if (visiting.includes(name)) {
      throw new CyclicScalarDependencyError(table, [...visiting, name]);
    }
    const scalarReads = reads(name);
    const { facts, names: references } = scalarReads.body;
    let aggregate = facts.aggregate;
    let window = facts.window;
    const parts: QueryExpressionNode[] = [];
    let wide = facts.aggregate && facts.filters === undefined;
    // True while the body calls no aggregate function and every aggregate
    // scalar it reads is a promoted, measured one.
    let combinesMeasures = !facts.aggregate;
    let readsAggregate = false;
    if (facts.aggregate && facts.filters !== undefined) {
      parts.push(...facts.filters);
    }
    let readsColumn = references === undefined;
    visiting.push(name);
    let columns: ReadonlySet<string> | undefined;
    let partition: PartitionMembers | undefined;
    let wholeColumns: boolean;
    try {
      for (const reference of references ?? []) {
        const dependency = scalarRead(scalars, name, reference);
        if (dependency === undefined) {
          readsColumn = true;
          continue;
        }
        const read = classify(reference, dependency);
        readsColumn ||= read.readsColumn;
        aggregate ||= read.aggregate;
        window ||= read.window;
        if (read.aggregate) {
          readsAggregate = true;
          combinesMeasures &&= read.promoted && read.measured;
        }
        if (read.promoted) {
          if (read.scope === undefined) {
            wide = true;
          } else {
            parts.push(read.scope);
          }
        }
      }
      columns = resolve(name, references);
      partition = facts.window ? membersOf(facts.windowPartitions) : undefined;
      wholeColumns =
        (aggregate && !facts.window) || readsWholeColumns(scalarReads.paths, readsIn(name));
    } finally {
      visiting.pop();
    }
    const promoted = aggregate && !facts.window;
    const measured = promoted && (scalar.derived || (combinesMeasures && readsAggregate));
    let scope = promoted && !wide ? disjunction(parts) : undefined;
    if (scope !== undefined) {
      // Every name the scope references was classified above, as a reference
      // of the body that carries the filter.
      const scopeNames = levelNames(scope, dialect.context);
      if ([...(scopeNames ?? [])].some((reference) => classified.get(reference)?.window)) {
        scope = undefined;
      }
    }
    const result: Classified = {
      aggregate,
      window,
      promoted,
      measured,
      scope,
      columns,
      partition,
      readsColumn: promoted || readsColumn,
      wholeColumns,
    };
    classified.set(name, result);
    return result;
  }

  /**
   * The column reads of the scalar each name reads inside the body of the
   * scalar `self`. A scalar being classified reads as the physical column of
   * its name.
   */
  function readsIn(self: string): ScalarColumnReads {
    return (reference) => {
      const dependency = scalarRead(scalars, self, reference);
      return dependency === undefined || visiting.includes(reference)
        ? undefined
        : classify(reference, dependency);
    };
  }

  /**
   * The aggregate's window-free body with the members of its partition.
   * `undefined` when the scalar declares none, or when the body evaluates a
   * window or no aggregate.
   */
  function wholePartitionsOf(name: string, scalar: TableScalar): WholePartitionsBody | undefined {
    if (scalar.wholePartitions === undefined) {
      return undefined;
    }
    const { body, partition } = scalar.wholePartitions;
    const { facts, names: references, entries } = reads(name).wholePartitions!;
    if (!facts.aggregate || facts.window) {
      return undefined;
    }
    for (const reference of references ?? []) {
      const dependency = scalarRead(scalars, name, reference);
      if (dependency !== undefined && classify(reference, dependency).window) {
        return undefined;
      }
    }
    return {
      body,
      references: entries,
      entry: withEntry(build, name, body),
      partition,
      members: membersOf([[build.ident(partition)]]),
    };
  }

  const result: ClassifiedTableScalars = { scalars: new Map(), aggregates: new Map() };
  for (const [name, scalar] of scalars) {
    if (reuse !== undefined && !reuse.affected.has(name)) {
      const row = reuse.base.result.scalars.get(name);
      const aggregate = reuse.base.result.aggregates.get(name);
      if (row !== undefined) {
        result.scalars.set(name, row);
      }
      if (aggregate !== undefined) {
        result.aggregates.set(name, aggregate);
      }
      if (row !== undefined || aggregate !== undefined) {
        continue;
      }
    }
    const { promoted, measured, window, scope, columns, partition, readsColumn, wholeColumns } =
      classify(name, scalar);
    const references = reads(name).body.entries;
    if (promoted) {
      const wholePartitions = wholePartitionsOf(name, scalar);
      result.aggregates.set(name, {
        body: scalar.body,
        references,
        entry: withEntry(build, name, scalar.body),
        derived: scalar.derived,
        measured,
        ...(scope !== undefined
          ? { scope: { predicate: scope, disjuncts: splitScope(scope, dialect) } }
          : {}),
        ...(wholePartitions !== undefined ? { wholePartitions } : {}),
      });
    } else {
      result.scalars.set(name, {
        body: scalar.body,
        item: projectedItem(build, name, scalar.body),
        references,
        internal: scalar.internal,
        window,
        columns,
        readsColumn,
        wholeColumns,
        ...(partition !== undefined ? { partition } : {}),
        ...(scalar.determines !== undefined ? { determines: scalar.determines } : {}),
      });
    }
  }
  return { result, resolved: classified };
}
