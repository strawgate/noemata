import type { QueryDialect } from '../query_dialect.ts';
import type {
  QueryCSENode,
  QueryExpressionNode,
  QueryLevelNode,
  QueryNode,
  QueryRelationNode,
  QueryRenderContext,
  QuerySelectNode,
  QuerySetOperationNode,
} from '../query_node.ts';
import { NodeRead } from '../node_read.ts';
import {
  levelContext,
  levelContextIn,
  q,
  withContextArgument,
  withLevelContext,
} from '../query_node.ts';
import { NodeContext } from '../node_context.ts';
import { QueryInvocationNode } from '../query_invocation_node.ts';
import { QueryNodeBase } from '../query_node_base.ts';
import { NodeKinds } from '../node_kinds.ts';
import type { SlotBinding } from '../query_template_slot.ts';
import { isolatedSetOperationArm } from '../set_operation_arm.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryCatalogs } from '../query_catalogs.ts';
import type { LevelPosition } from './template_levels.ts';
import type { Assembly, TableProjection } from './assembly.ts';
import { emitAssembly } from './assembly.ts';
import { selectsDynamicColumns } from './dynamic_columns.ts';
import { UncompiledNestedLevelError, UndeclaredColumnError } from './compile_errors.ts';
import type { RebuildLevelContext, RebuiltLevelContext } from './levels.ts';
import { mapNestedLevels, mapRelationLevels, nestedLevelCount } from './levels.ts';
import { and, reachedScopeUnion, userAggregateFilters, windowedWhere } from './narrowing.ts';
import type { EntryReferences } from './reachability.ts';
import { entryReferences, NO_REFERENCES, Reachability } from './reachability.ts';
import { mapSubqueryLevels } from './subquery_levels.ts';
import { sourceColumns } from './source_columns.ts';
import { foldsRows, referencesNameOutsideFrom, soleFromTable, userSelect } from './user_query.ts';
import {
  readsOwnColumn,
  type NarrowingFacts,
  type ViewAggregateSpec,
  type ViewScalarSpec,
  type ViewSpec,
  type ViewTableSpec,
  type ViewTables,
} from './view_spec.ts';
import { aggregateBodies } from './whole_partitions.ts';
import { LevelTableRead } from './level_table_read.ts';
import { withReplacedExpressions, type LevelTableReplacement } from './level_table_replacement.ts';
import { recordCompile } from './compile_ledger.ts';

/** How a compile assembles a query. */
export interface CompileOptions {
  /**
   * Provides the view spec for each nested level's render context. Required
   * when the query contains nested levels.
   */
  levels?: (context: QueryRenderContext) => ViewSpec;
  /**
   * Returns the context a level of the view table `table`'s relation
   * compiles under, given the context the level carries and the context of
   * the level that reads the table (`null` for the root of a compile).
   * Without it, or when it returns the context it was given, a relation level
   * compiles under its own context.
   */
  relationContext?: (
    table: string,
    context: QueryRenderContext,
    reading: QueryRenderContext | null,
  ) => QueryRenderContext;
  /**
   * Returns the facts of a physical table, whose unnarrowable columns the
   * compile excludes from scan predicates; `undefined` when the database has
   * none for the table.
   */
  tableFacts?: NarrowingFacts;
  /**
   * Returns the spec a level reads its sole view table as in place of the
   * declared spec, or `undefined` to read the declared spec. The compile calls
   * it once for each level whose bare `FROM` names one view table, after the
   * level's nested and subquery levels are compiled. Reachability, promoted
   * aggregates, the table projection, scan narrowing and source columns read
   * the returned spec, whose alias identifier names the table's CTE. Before
   * they run, the level's own clauses read the expressions the replacement
   * names by name (see `withReplacedExpressions`): inline aggregate calls
   * that `LevelTableReplacement.inline` maps, row expressions that
   * `LevelTableReplacement.rows` maps, and no `WHERE` conjunct that
   * `LevelTableReplacement.satisfied` holds.
   */
  levelTable?: (read: LevelTableRead) => LevelTableReplacement | undefined;
  /**
   * Called once per projected view table and level after reachability, with
   * the table name and names reached from the level's clauses.
   */
  reached?: (table: string, names: ReadonlySet<string>) => void;
}

/** Compiles a query against a view and dialect, returning a query tree for rendering. */
export function compileQuery(
  input: QueryNode,
  spec: ViewSpec,
  dialect: QueryDialect,
  options: CompileOptions = {},
): QueryNode {
  const query = input.parseStatement(dialect.context);
  const compiled = compileLevel(query, spec, dialect, options, null, NO_NAMES, NO_NAMES);
  recordCompile(input, compiled, dialect);
  return compiled;
}

const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * Compiles one query level against its view specification. `bound` holds the
 * names the `WITH` clauses enclosing the level define; its nested levels read
 * those names rather than defining them. `unchecked` holds bound CTE names
 * whose bodies may name the level's tables or scalars. The level keeps a
 * subquery that reads one of those CTEs out of its table CTE.
 */
function compileLevel(
  boundInput: QueryNode,
  declared: ViewSpec,
  dialect: QueryDialect,
  options: CompileOptions,
  level: QueryRenderContext | null,
  bound: ReadonlySet<string>,
  unchecked: ReadonlySet<string>,
  nestedCompiled: boolean = false,
): QueryNode {
  // The compile reads an invocation through its arguments. Each step takes the level as a node
  // that reads the same anywhere: an invocation stands for the select or set operation it reads as.
  const input = boundInput;
  // The context a nested level ends with: its spec's parameter scope, or the empty marker.
  const marker = declared.levelContext ?? LEVEL_MARKER;
  // A level rebuilt over its compiled nested levels gets the context field the
  // compile ends with: none at the root, and the marker in a nested level. The
  // end of the compile then builds no second copy of the level.
  const nested = nestedCompiled
    ? input
    : isLevelRead(input)
      ? compileNestedLevels(
          input as QueryLevelNode,
          dialect,
          options,
          bound,
          level === null ? withoutContext : markedWith(marker),
        )
      : input;
  const tableNames = new Set(declared.tables.keys());
  let query = isLevelRead(nested)
    ? compileSubqueryLevels(
        nested as QueryLevelNode,
        declared,
        dialect,
        options,
        level,
        bound,
        tableNames,
      )
    : nested;

  let select = userSelect(query);
  const dynamic = selectsDynamicColumns(query, dialect);
  const soleTable = select === undefined ? undefined : soleFromTable(select, tableNames);
  let replaced: ViewTableSpec | undefined;
  let outside: boolean | undefined;
  if (options.levelTable !== undefined && soleTable !== undefined) {
    const read = new LevelTableRead(
      soleTable,
      declared.tables.get(soleTable)!,
      select!,
      level,
      declared,
      dialect,
    );
    const replacement = options.levelTable(read);
    if (replacement !== undefined) {
      replaced = replacement.spec;
      const rewritten = withReplacedExpressions(query, read, replacement, dialect);
      if (rewritten !== query) {
        query = rewritten;
        select = userSelect(query);
      }
    }
    if (select === read.select) {
      outside = read.referencesOutsideFrom;
    }
  }
  const tables = new LevelTables(declared, dialect, select, soleTable, replaced);
  const keep = reachLevel(
    entryReferences(query, dialect),
    dynamic,
    declared,
    tableNames,
    (alias) => tables.get(alias),
    soleTable,
  );

  const cses: QueryCSENode[] = [];
  for (const [name, scalar] of declared.scalars) {
    if (keep.has(name)) {
      cses.push(scalar.entry);
    }
  }
  const projections: TableProjection[] = [];
  for (const [name, { spec: table, promoted }] of tables.read()) {
    for (const [aggregateName, aggregate] of promoted) {
      if (keep.has(aggregateName)) {
        cses.push(aggregate.entry);
      }
    }
    if (!keep.has(name)) {
      continue;
    }
    const scalars = new Map<string, ViewScalarSpec>();
    table.scalars.forEach((scalar, key) => {
      if (keep.has(key)) {
        scalars.set(key, scalar);
      }
    });
    projections.push({
      name,
      alias: table.alias,
      table: table.table,
      physical: table.physical,
      ...(table.relation !== undefined
        ? { relation: compileRelationLevels(table.relation, dialect, options, name, level) }
        : {}),
      ...(table.declaredColumns !== undefined ? { declaredColumns: table.declaredColumns } : {}),
      ...(table.where !== undefined ? { where: table.where } : {}),
      scalars,
    });
    options.reached?.(name, keep);
  }

  // Another read of the same CTE would see the narrowed rows too.
  if (
    select !== undefined &&
    soleTable !== undefined &&
    !(outside ?? referencesNameOutsideFrom(NodeRead.of(select), soleTable, dialect))
  ) {
    const table = tables.get(soleTable).spec;
    const projection = projections.find((candidate) => candidate.name === soleTable)!;
    const excluded = unnarrowable(options, table.table);
    const windowed = windowedWhere(select, table, excluded, declared, keep, unchecked, dialect);
    const narrowed = and(
      declared.build,
      windowed?.pushed,
      dynamic ? undefined : scanNarrowing(select, table, excluded, declared, keep, dialect),
    );
    if (narrowed !== undefined) {
      projection.where = and(declared.build, projection.where, narrowed);
    }
    if (windowed !== undefined) {
      query = windowed.select;
    }
  }

  // The compiled tree holds no context value: the root level drops its
  // context, and a nested level keeps only the empty marker.
  const body = level === null ? withoutLevelContext(query) : markedLevel(query, marker);
  const assembly: Assembly = {
    build: declared.build,
    body,
    cses,
    tables: projections,
    dynamic,
    hidden: declared.hidden,
  };
  for (const projection of assembly.tables) {
    const columns = sourceColumns(assembly, projection, dialect);
    if (columns !== undefined) {
      assertDeclaredColumns(projection, columns.projected);
      if (columns.relation !== undefined) {
        projection.relation = columns.relation;
      }
      projection.columns = columns.projected;
    }
  }
  // The wrap the assembly adds carries the marker in a nested level; the level
  // returned as is (nothing to prepend) already carries it.
  return emitAssembly(assembly, level === null ? undefined : marker);
}

/**
 * Throws {@link UndeclaredColumnError} when `columns` includes a source column
 * absent from `projection`'s table declaration. A table without a declaration
 * can read any column.
 */
function assertDeclaredColumns(projection: TableProjection, columns: readonly string[]): void {
  const { declaredColumns } = projection;
  if (declaredColumns === undefined) {
    return;
  }
  const undeclared = columns.filter((name) => !declaredColumns.has(name));
  if (undeclared.length > 0) {
    throw new UndeclaredColumnError(projection.name, projection.table, undeclared);
  }
}

/**
 * The context a compiled nested level carries when its spec gives none
 * (`ViewSpec.levelContext`), and a subquery level: empty, so the level holds
 * no value of the compile that built it and equal compiles build equal closed
 * trees. The compile reads each level's context from its input. A level with
 * this context reads the parameter names of the level around it.
 */
const LEVEL_MARKER: QueryRenderContext = Object.freeze({});

/**
 * Whether `node` reads as a select or a set operation: a level node, or an
 * invocation that stands for one.
 */
function isLevelRead(node: QueryNode): boolean {
  const read = NodeRead.of(node);
  return read.is('select') || read.is('set_operation');
}

/**
 * `node` without a level context; an invocation drops the context of the
 * level it reads as, through its context slot when the level is its prepared
 * body (see `withContextArgument`).
 */
function withoutLevelContext(node: QueryNode): QueryNode {
  const read = NodeRead.of(node);
  if ((read.is('select') || read.is('set_operation')) && read.has('context')) {
    const rebound = withContextArgument(node, undefined);
    if (rebound !== undefined) {
      return rebound;
    }
    const { context: _context, ...body } = read.node.body;
    const level =
      read.node.kind === 'select'
        ? q.uncached.select(body as QuerySelectNode['body'])
        : q.uncached.setOperation(body as QuerySetOperationNode['body']);
    return read.environment.wrap(level);
  }
  return node;
}

/** The context field {@link withoutLevelContext} leaves a level: none. */
const withoutContext: RebuildLevelContext = (carried) =>
  carried === undefined ? KEEP_FIELD : DROP_FIELD;

/** The context field {@link markedLevel} leaves a level: the empty marker in place of a context. */
const markedContext: RebuildLevelContext = (carried) =>
  carried === undefined || carried === LEVEL_MARKER ? KEEP_FIELD : MARKER_FIELD;

/** The context field {@link markedLevel} leaves a level with `marker`: `marker` in place of a context. */
function markedWith(marker: QueryRenderContext): RebuildLevelContext {
  if (marker === LEVEL_MARKER) {
    return markedContext;
  }
  const field: RebuiltLevelContext = { context: marker };
  return (carried) => (carried === undefined || carried === marker ? KEEP_FIELD : field);
}

const KEEP_FIELD: RebuiltLevelContext = { keep: {} };
const DROP_FIELD: RebuiltLevelContext = { drop: {} };
const MARKER_FIELD: RebuiltLevelContext = { context: LEVEL_MARKER };

/**
 * `node` with `marker`, the context of a compiled nested level, in place of
 * a level context it carries, through the context slot of an invocation
 * whose prepared body is the level (see `withContextArgument`).
 */
function markedLevel(node: QueryNode, marker: QueryRenderContext): QueryNode {
  const context = levelContext(node);
  return context === undefined || context === marker
    ? node
    : (withContextArgument(node, marker) ?? withLevelContext(node, marker));
}

/** The rows needed by the select's own aggregates and the aggregate scalars it reads. */
function scanNarrowing(
  select: QuerySelectNode,
  table: ViewTableSpec,
  excluded: ReadonlySet<string> | undefined,
  declared: ViewSpec,
  keep: ReadonlySet<string>,
  dialect: QueryDialect,
): QueryExpressionNode | undefined {
  const own = userAggregateFilters(select, table, declared, dialect);
  return own === undefined
    ? undefined
    : reachedScopeUnion(table, excluded, declared, keep, own, foldsRows(select), dialect);
}

/** The unnarrowable columns of the physical table `table`, or `undefined` when none are known. */
function unnarrowable(
  options: Pick<CompileOptions, 'tableFacts'>,
  table: string,
): ReadonlySet<string> | undefined {
  return options.tableFacts?.(table)?.body.unnarrowable;
}

/**
 * Collects reachable names and promoted aggregates from the references of a
 * level's query, `root`, and of the bodies of its view scalars and the tables
 * `read` returns. A table is read when the reach first references its name
 * or, at a level without a sole table, the name of a scalar it declares.
 * Reaching a table adds its WHERE clause, relation and row scalars to the
 * reach. Dynamic column selection also references every row scalar of each
 * reached table, except an internal scalar that reads the column of its own name. If a body
 * cannot be analysed, every table and name is kept.
 */
function reachLevel(
  root: EntryReferences,
  dynamic: boolean,
  declared: ViewSpec,
  tableNames: ReadonlySet<string>,
  read: (alias: string) => LevelTable,
  soleTable: string | undefined,
): ReadonlySet<string> {
  const promoted = new Set<string>();
  const reach = new Reachability((name) => {
    if (tableNames.has(name)) {
      reachTable(name);
    }
    // Without a sole table, every table's aggregates are candidates, so a
    // reference reads each table that declares an aggregate of that name. A
    // row-level scalar of a table that the level does not read promotes
    // nothing, and reading the table would rewrite it for the level.
    if (soleTable === undefined) {
      for (const alias of declared.tables.declaring(name)) {
        if (declared.tables.get(alias)!.aggregates.has(name)) {
          promote(alias);
        }
      }
    }
  });

  /** Reads `alias` and adds its promoted aggregates, once. */
  function promote(alias: string): LevelTable {
    const table = read(alias);
    if (!promoted.has(alias)) {
      promoted.add(alias);
      for (const [name, aggregate] of table.promoted) {
        reach.add(name, aggregate.references);
      }
    }
    return table;
  }

  function reachTable(alias: string): void {
    const table = promote(alias);
    reach.add(alias, table.where);
    // A structured relation may read top-level scalars (`_time_start`) in a
    // join target or nested query.
    reach.add(alias, table.relation);
    for (const [name, scalar] of table.spec.scalars) {
      reach.add(name, scalar.references);
    }
    if (dynamic) {
      // An internal scalar over the column of its own name is projected only when read (see `readsOwnColumn`).
      for (const [name, scalar] of table.spec.scalars) {
        if (!readsOwnColumn(name, scalar)) {
          reach.reference(name);
        }
      }
    }
  }

  for (const [name, scalar] of declared.scalars) {
    reach.add(name, scalar.references);
  }
  reach.visit(root);
  const keep = reach.settle();
  if (keep !== undefined) {
    return keep;
  }
  for (const alias of tableNames) {
    reachTable(alias);
  }
  return reach.names();
}

/**
 * A view table as one reach of a level reads it: its spec, the references of
 * its WHERE and relation, and its promoted aggregates for the select that
 * reads it.
 */
interface LevelTable {
  spec: ViewTableSpec;
  /** The references of `spec.where`; a table without one references nothing. */
  where: EntryReferences;
  /** The references of `spec.relation`; a table without one references nothing. */
  relation: EntryReferences;
  promoted: ReadonlyArray<[string, ViewAggregateSpec]>;
}

/**
 * Returns visible aggregates eligible for promotion at this query level. A
 * query whose `FROM` reads only one view table promotes that table's
 * aggregates, each with the body `aggregateBodies` picks for `select`.
 * Derived aggregates are omitted when the query reads no view table this way.
 */
function promotedAggregates(
  alias: string,
  table: ViewTableSpec,
  declared: ViewSpec,
  soleTable: string | undefined,
  select: QuerySelectNode | undefined,
  dialect: QueryParser & QueryCatalogs,
): Array<[string, ViewAggregateSpec]> {
  if (soleTable !== undefined && alias !== soleTable) {
    return [];
  }
  const promoted: Array<[string, ViewAggregateSpec]> = [];
  const bodyOf =
    soleTable === undefined ? undefined : aggregateBodies(select, table, declared, dialect);
  for (const [name, aggregate] of table.aggregates) {
    if (declared.hidden.has(name) || (aggregate.derived && soleTable === undefined)) {
      continue;
    }
    const body = bodyOf === undefined ? aggregate.body : bodyOf(aggregate);
    // A body other than the declared one is the aggregate's whole-partitions body.
    promoted.push([
      name,
      body === aggregate.body
        ? aggregate
        : {
            ...aggregate,
            body,
            references: aggregate.wholePartitions!.references,
            entry: aggregate.wholePartitions!.entry,
          },
    ]);
  }
  return promoted;
}

/**
 * A level's view tables, each read when a reach first reads it: its spec,
 * the references of its WHERE and relation, and the aggregates the level's
 * select promotes from it.
 */
class LevelTables {
  readonly #declared: ViewSpec;
  readonly #dialect: QueryDialect;
  /** The level's select, or `undefined` when the level is not a select. */
  readonly #select: QuerySelectNode | undefined;
  /** The only table in the select's bare `FROM`. */
  readonly #sole: string | undefined;
  /** The spec `CompileOptions.levelTable` returned for {@link #sole}, read in place of the declared one. */
  readonly #replaced: ViewTableSpec | undefined;
  /** Each table read so far, by alias. */
  readonly #tables = new Map<string, LevelTable>();

  constructor(
    declared: ViewSpec,
    dialect: QueryDialect,
    select: QuerySelectNode | undefined,
    sole: string | undefined,
    replaced: ViewTableSpec | undefined,
  ) {
    this.#declared = declared;
    this.#dialect = dialect;
    this.#select = select;
    this.#sole = sole;
    this.#replaced = replaced;
  }

  /** The table `alias`, read on the first call. */
  get(alias: string): LevelTable {
    let table = this.#tables.get(alias);
    if (table === undefined) {
      const spec =
        this.#replaced !== undefined && alias === this.#sole
          ? this.#replaced
          : this.#declared.tables.get(alias)!;
      table = {
        spec,
        where: this.#references(spec.where),
        relation: this.#references(spec.relation),
        promoted: promotedAggregates(
          alias,
          spec,
          this.#declared,
          this.#sole,
          this.#select,
          this.#dialect,
        ),
      };
      this.#tables.set(alias, table);
    }
    return table;
  }

  /** The tables read so far, in table order. */
  read(): Array<[string, LevelTable]> {
    const read: Array<[string, LevelTable]> = [];
    for (const alias of this.#declared.tables.keys()) {
      const table = this.#tables.get(alias);
      if (table !== undefined) {
        read.push([alias, table]);
      }
    }
    return read;
  }

  /** The references of a WHERE or relation of a table spec. */
  #references(body: QueryNode | undefined): EntryReferences {
    return body === undefined ? NO_REFERENCES : entryReferences(body, this.#dialect);
  }
}

/**
 * Compiles each nested level of the relation of the view table `table`
 * against the physical schema, under the context `options.relationContext`
 * returns for the level and `reading`, the context of the level that reads
 * the table (`null` for the root). Each compile compiles the levels again, so
 * a compile that binds a level's window as parameters adds them to its own
 * plan.
 */
export function compileRelationLevels(
  relation: QueryRelationNode,
  dialect: QueryDialect,
  options: Pick<CompileOptions, 'levels' | 'relationContext'>,
  table: string,
  reading: QueryRenderContext | null,
): QueryRelationNode {
  const { levels, relationContext } = options;
  // Relation levels read physical tables, so view-table names must not shadow them.
  const physical: CompileOptions =
    levels === undefined
      ? {}
      : { levels: (context: QueryRenderContext) => withoutTables(levels(context)) };
  return mapRelationLevels(
    relation,
    (nested, _names, environment, arm) => {
      const context = levelContextIn(nested, environment) as QueryRenderContext;
      return armOf(
        compileNestedLevel(
          environment.wrap(nested) as QueryLevelNode,
          dialect,
          physical,
          NO_NAMES,
          relationContext === undefined ? context : relationContext(table, context, reading),
        ),
        arm,
      );
    },
    NO_NAMES,
    NodeContext.empty,
  );
}

/**
 * Each nested level of `level` compiled against the spec its context reads,
 * in a level rebuilt with the context field `rebuilt` returns. Throws
 * {@link UncompiledNestedLevelError} when the mapping reaches fewer levels
 * than `level` holds, so a level in an untraversed position fails instead of
 * running uncompiled.
 */
function compileNestedLevels(
  level: QueryLevelNode,
  dialect: QueryDialect,
  options: CompileOptions,
  bound: ReadonlySet<string>,
  rebuilt: RebuildLevelContext,
): QueryLevelNode {
  const positioned = compileTemplateLevels(level, dialect, options, bound, rebuilt);
  if (positioned !== undefined) {
    return positioned;
  }
  let compiled = 0;
  const read = NodeRead.of(level);
  const mapped = mapNestedLevels(
    read.node,
    (nested, names, environment, arm) => {
      compiled += 1;
      return armOf(
        compileNestedLevel(environment.wrap(nested) as QueryLevelNode, dialect, options, names),
        arm,
      );
    },
    bound,
    read.environment,
    rebuilt,
  );
  const reachable = nestedLevelCount(read.node, read.environment);
  if (reachable !== compiled) {
    throw new UncompiledNestedLevelError(reachable, compiled);
  }
  // The mapped level reads in the level's environment; it goes out inside the invocations it reads.
  return mapped === read.node ? level : (read.environment.wrap(mapped) as QueryLevelNode);
}

/**
 * The nested levels of `level` compiled through the level positions its
 * template prepared (see `TemplateLevels`): one invocation of the level
 * template whose level slots hold the compiled levels, and whose root's
 * context slot holds the field `rebuilt` returns. Each compiled level is an
 * invocation of the level template too, with its own compiled levels and the
 * marker in its context slot. `undefined` when `level` is not an invocation
 * of its template's own prepared body, when a position does not read as a
 * level in it, when the level holds a nested level that no position stands
 * for (in a slot value), or when the root's context would change and is not
 * a slot; the mapper then compiles it.
 */
function compileTemplateLevels(
  level: QueryNode,
  dialect: QueryDialect,
  options: CompileOptions,
  bound: ReadonlySet<string>,
  rebuilt: RebuildLevelContext,
): QueryLevelNode | undefined {
  if (!QueryInvocationNode.is(level)) {
    return undefined;
  }
  const levels = level.template.levels;
  if (levels === null || level.prepared !== levels.source) {
    return undefined;
  }
  const environment = NodeContext.empty.enter(level);
  const field = rebuilt(levelContextIn(level.prepared, environment));
  if (
    (!('keep' in field) && levels.context === null) ||
    !(argumentsHoldNoLevel(level)
      ? level.template.levelPositionsHold(() =>
          positionsHold(levels.levels, level.prepared, environment),
        )
      : positionsHold(levels.levels, level.prepared, environment))
  ) {
    return undefined;
  }
  const args = levelArguments(level.arguments, levels.arity);
  for (const position of levels.levels) {
    args[position.slot] = compilePosition(position, level, environment, dialect, options, bound);
  }
  if (!('keep' in field)) {
    args[levels.context!] = 'context' in field ? field.context : undefined;
  }
  // An invocation that reads as a level stands for it.
  return new QueryInvocationNode({
    template: levels.template,
    prepared: levels.body,
    arguments: args,
  }) as QueryNode as QueryLevelNode;
}

/**
 * Whether every context slot of `invocation` holds a context and no other
 * argument holds a level with a context or a slot, apart from a literal slot
 * bound to itself (`QueryInvocationNode.openLiterals`). {@link positionsHold}
 * then answers alike for every such invocation of the template: the walk
 * reads the levels of the prepared body, each context slot reads as present,
 * and no argument adds a level.
 */
function argumentsHoldNoLevel(invocation: QueryInvocationNode): boolean {
  const slots = invocation.template.slotNodes;
  const args = invocation.arguments;
  for (let index = 0; index < args.length; index++) {
    const value = args[index];
    if (slots[index]!.body.types === 'context') {
      if (value === undefined || value instanceof QueryNodeBase) {
        return false;
      }
    } else if (value !== slots[index] && !holdsNoLevel(value)) {
      return false;
    }
  }
  return true;
}

/** Whether `value`, a slot value, holds no level with a context and no slot. */
function holdsNoLevel(value: SlotBinding): boolean {
  if (value instanceof QueryNodeBase) {
    return (value.kinds & (NodeKinds.levelContext | NodeKinds.slot)) === 0;
  }
  if (Array.isArray(value)) {
    return value.every((element: SlotBinding) => holdsNoLevel(element));
  }
  return true;
}

/**
 * Whether `positions` stand for every nested level of `node`, read in
 * `environment`, and of each level they hold, and each reads as a level there.
 */
function positionsHold(
  positions: readonly LevelPosition[],
  node: QueryNode,
  environment: NodeContext,
): boolean {
  if (nestedLevelCount(node, environment) !== positions.length) {
    return false;
  }
  for (const position of positions) {
    if (
      levelContextIn(position.level, environment) === undefined ||
      !positionsHold(position.children, position.level, environment)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * The level at `position` of `invocation`'s template, read in `environment`,
 * compiled under its own context as {@link compileNestedLevel} compiles it:
 * the spec of its context first, then its nested levels, then the level as
 * an invocation of the position's template over the compiled nested levels.
 */
function compilePosition(
  position: LevelPosition,
  invocation: QueryInvocationNode,
  environment: NodeContext,
  dialect: QueryDialect,
  options: CompileOptions,
  bound: ReadonlySet<string>,
): QueryLevelNode {
  const levels = invocation.template.levels!;
  const context = levelContextIn(position.level, environment) as QueryRenderContext;
  const names = withNames(bound, position.names);
  const spec = nestedLevelSpec(options, context, names);
  const args = levelArguments(invocation.arguments, levels.arity);
  for (const child of position.children) {
    args[child.slot] = compilePosition(child, invocation, environment, dialect, options, names);
  }
  if (position.context !== null) {
    args[position.context] = spec.levelContext ?? LEVEL_MARKER;
  }
  const input = new QueryInvocationNode({
    template: position.template,
    prepared: position.body,
    arguments: args,
  });
  const compiled = compileLevel(input, spec, dialect, options, context, names, names, true);
  return armOf(nestedLevelOf(compiled), position.arm);
}

/** A compiled level in its position: isolated as a set-operation arm when `arm` holds. */
function armOf(level: QueryLevelNode, arm: boolean): QueryLevelNode {
  // An arm is a select or set operation, or a select around one.
  return arm ? (isolatedSetOperationArm(level) as QueryLevelNode) : level;
}

/**
 * `args`, the slot values of a template, with room for the level slots of its
 * level template. The array is allocated at its final length: a compiled
 * level keeps it, and an array that grows keeps spare capacity.
 */
function levelArguments(args: readonly SlotBinding[], arity: number): SlotBinding[] {
  const extended = new Array<SlotBinding>(arity);
  for (let index = 0; index < args.length; index++) {
    extended[index] = args[index];
  }
  return extended;
}

/** `bound` with `names`; either set itself when the other is empty. */
function withNames(bound: ReadonlySet<string>, names: ReadonlySet<string>): ReadonlySet<string> {
  if (names.size === 0) {
    return bound;
  }
  return bound.size === 0 ? names : new Set([...bound, ...names]);
}

/**
 * One nested level compiled under `context`, by default its own, against the
 * spec `options.levels` builds for that context, without the names in
 * `bound`: a view table or scalar named like an enclosing `WITH` entry is not
 * defined again inside the level, where it would take the name from the
 * enclosing definition.
 */
function compileNestedLevel(
  nested: QueryLevelNode,
  dialect: QueryDialect,
  options: CompileOptions,
  bound: ReadonlySet<string>,
  context: QueryRenderContext = carriedContext(nested),
): QueryLevelNode {
  const spec = nestedLevelSpec(options, context, bound);
  return nestedLevelOf(compileLevel(nested, spec, dialect, options, context, bound, bound));
}

/** The spec a nested level compiles against under `context`, without the names in `bound`. */
function nestedLevelSpec(
  options: CompileOptions,
  context: QueryRenderContext,
  bound: ReadonlySet<string>,
): ViewSpec {
  if (options.levels === undefined) {
    throw new Error('A query nesting a compile level needs the `levels` option to compile it.');
  }
  return withoutBoundNames(options.levels(context), bound);
}

/** A compiled nested level, which must read as a level. */
function nestedLevelOf(compiled: QueryNode): QueryLevelNode {
  if (!isLevelRead(compiled)) {
    throw new Error(`A nested level assembled to a ${NodeRead.of(compiled).kind} node.`);
  }
  // An invocation that reads as a level stands for it.
  return compiled as QueryLevelNode;
}

/** The context `nested` compiles under: the context it carries, read through its invocations. */
function carriedContext(nested: QueryLevelNode): QueryRenderContext {
  return levelContext(nested)!;
}

const NO_TABLES: ViewTables = {
  size: 0,
  keys: () => [],
  get: () => undefined,
  declaring: () => [],
};

/** Returns `spec` without its view tables for a level that reads physical tables. */
function withoutTables(spec: ViewSpec): ViewSpec {
  return { ...spec, tables: NO_TABLES };
}

/**
 * `spec` without the tables and scalars named in `bound`, which the enclosing
 * `WITH` clauses define. The bound names are hidden, so a table aggregate with
 * one of them is not promoted either.
 */
function withoutBoundNames(spec: ViewSpec, bound: ReadonlySet<string>): ViewSpec {
  if (bound.size === 0) {
    return spec;
  }
  const aliases = [...spec.tables.keys()].filter((alias) => !bound.has(alias));
  const tables: ViewTables = {
    size: aliases.length,
    keys: () => aliases,
    get: (alias) => (bound.has(alias) ? undefined : spec.tables.get(alias)),
    declaring: (name) => spec.tables.declaring(name).filter((alias) => !bound.has(alias)),
  };
  return {
    tables,
    scalars: new Map([...spec.scalars].filter(([name]) => !bound.has(name))),
    aggregating: new Set([...spec.aggregating].filter((name) => !bound.has(name))),
    hidden: new Set([...spec.hidden, ...bound]),
    parameters: spec.parameters,
    build: spec.build,
    ...(spec.levelContext !== undefined && { levelContext: spec.levelContext }),
  };
}

/**
 * Compiles each subquery whose `FROM` reads only one view table as
 * its own level, using the spec and context of `level`. The subquery gets its
 * own table definition. A subquery under a user `WITH` compiles without the enclosing
 * names, so references to those names resolve to the user's entries. `bound`
 * holds the names defined by `WITH` clauses enclosing `level`.
 */
function compileSubqueryLevels(
  level: QueryLevelNode,
  declared: ViewSpec,
  dialect: QueryDialect,
  options: CompileOptions,
  context: QueryRenderContext | null,
  bound: ReadonlySet<string>,
  tableNames: ReadonlySet<string>,
): QueryLevelNode {
  const read = NodeRead.of(level);
  const mapped = mapSubqueryLevels(
    read.node,
    {
      tableNames,
      dialect,
      enclosing: bound,
      // An enclosing level may define any alias of the view, so the physical table must not be one.
      // A table with a relation selects from that relation; its table name is not read.
      definable: (table) => {
        const spec = declared.tables.get(table)!;
        return spec.relation !== undefined || !tableNames.has(spec.table);
      },
      // A row scalar counts too: a moved `IN` subquery sits in the table CTE that defines it.
      defines: (name) =>
        tableNames.has(name) ||
        declared.scalars.has(name) ||
        declared.tables.declaring(name).length > 0,
      compile: (subquery, names) => {
        const compiled = compileLevel(
          subquery,
          withoutBoundNames(declared, names),
          dialect,
          options,
          context,
          names,
          NO_NAMES,
        );
        // The empty context marks the subquery as a level and inherits every value at render.
        const marked =
          levelContext(compiled) === undefined
            ? withLevelContext(compiled, LEVEL_MARKER)
            : compiled;
        if (!isLevelRead(marked)) {
          throw new Error(`A subquery level assembled to a ${NodeRead.of(marked).kind} node.`);
        }
        // An invocation that reads as a level stands for it.
        return marked as QueryLevelNode;
      },
    },
    read.environment,
  );
  // The mapped level reads in the level's environment; it goes out inside the invocations it reads.
  return mapped === read.node ? level : (read.environment.wrap(mapped) as QueryLevelNode);
}
