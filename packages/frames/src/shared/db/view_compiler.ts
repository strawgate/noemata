import { measureQueryWork } from '@noemata/telemetry';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { compileQuery } from '@noemata/sql/compile/compile_query.ts';
import type { ViewSpec } from '@noemata/sql/compile/view_spec.ts';
import type { InternedHolder } from '@noemata/sql/interned_mark.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import type { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import type { TemplateInput } from '@noemata/sql/query_template_slot.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { LevelTableRead } from '@noemata/sql/compile/level_table_read.ts';
import { LevelTableReplacement } from '@noemata/sql/compile/level_table_replacement.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { DBDriver } from './db_driver.ts';
import type { DBViewMetadata } from './db_view_metadata.ts';
import type { TableSchemaShape } from './table_schema_shape.ts';
import {
  compiledStatement,
  compileStatement,
  type CompiledStatement,
} from './compile_statement.ts';
import { NO_COMPILE_OPTIONS, type ViewCompileOptions } from './view_compile_options.ts';
import { tableSchemaQueryOf, tableSchemaShapeOf } from './table_schema.ts';
import { CLUSTER_NAME, DEPLOYMENT_NAME } from './frame_runtime.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { LevelFilters } from './level_filters.ts';
import { levelSpec, type LevelTableSpecs } from './level_spec.ts';
import { PlanCompilation } from './plan_compilation.ts';
import { CompileReads } from './compile_reads.ts';
import {
  statementQuery,
  type InstanceStatement,
  type StatementInput,
} from './instance_statement.ts';
import type { PreparedStatement } from './prepared_statement.ts';
import type { DBResources } from './resources/db_resources.ts';
import type { DBResourceDriver } from './resources/resource_driver.ts';
import { StoredColumnTables } from './resources/stored_column_tables.ts';
import type { ResourceNode } from './resources/resource_node.ts';
import type { RollupOffer } from './resources/rollup_offer.ts';
import { RollupTables } from './resources/rollup_tables.ts';
import { RollupRouting } from './rollup_routing.ts';
import type { CompileResources } from './compile_resources.ts';
import type { TableSpecs } from './table_specs.ts';

/**
 * The replacement of the declared spec of the table that `level` reads by
 * itself, which reads each joined stored-column expression the level writes
 * as the internal row scalar of its column (`StoredColumnJoin.levelExpressions`),
 * or `undefined` for a table whose specs join no stored column. The
 * replacement is recorded in `plan`, whose resource uses list the columns it
 * read.
 */
function storedColumnLevel(
  level: LevelTableRead,
  specs: TableSpecs | undefined,
  plan: PlanCompilation,
): LevelTableReplacement | undefined {
  const substitution = specs?.storedColumns ?? null;
  if (substitution === null) {
    return undefined;
  }
  const replacement = new LevelTableReplacement(
    level.table,
    LevelTableReplacement.NO_NAMES,
    LevelTableReplacement.NO_NAMES,
    LevelTableReplacement.NO_KEYS,
    substitution.join.levelExpressions,
  );
  plan.resources.levelRead(substitution.join, level.table.table, replacement);
  return replacement;
}

/** Database services a view compiler reads. */
export type ViewCompilerDriver = Pick<DBDriver, 'queryDialect' | 'deployment' | 'clusterName'> & {
  readonly resources: Pick<
    DBResourceDriver,
    'columnKey' | 'readsColumn' | 'rollupOffer' | 'rollupRawRows' | 'rollupInlinePlanner'
  >;
};

/** Clock for resource planning. */
export interface ViewCompilerOptions {
  /**
   * The time a route choice checks the coverage and retention of a rollup
   * at, in epoch milliseconds; `Date.now` when omitted.
   */
  readonly now?: () => number;
}

/** A compiled query with the resources its compile read and skipped. */
export interface ViewCompiledQuery extends CompiledQuery {
  readonly resources: CompileResources;
}

/**
 * What a compiler keeps on a view instance for its driver
 * (`ViewInstanceNode.engineFacts`): the values every compile of the instance
 * binds, which depend on no input of a compile, and the table specs of each
 * discovery that its compiles read.
 */
interface InstanceFacts extends InternedHolder {
  /**
   * The deployment and cluster names, bound as `_deployment_name` and
   * `_cluster_name` after every other value so no level binding replaces them.
   */
  readonly runtime: Readonly<Record<string, string>>;
  /**
   * The values the route binds to its placeholders and the {@link runtime}
   * scalars, which every plan binds as parameters.
   */
  readonly parameters: Readonly<Record<string, unknown>>;
  /** See {@link ViewCompiler.metadata}. Built on first use. */
  metadata: DBViewMetadata | undefined;
  /**
   * The specs the instance's levels read for each view table, with the
   * installed stored columns of the table's latest discovery substituted; see
   * {@link StoredColumnTables}, which states the cache's key, bound and owner.
   */
  readonly storedColumns: StoredColumnTables;
  /**
   * The rollup declarations reachable from each view table, joined with the
   * installed rollups of the table's latest discovery; see
   * {@link RollupTables}, which states the cache's key, bound and owner.
   */
  readonly rollups: RollupTables;
}

/**
 * The compiler of one driver over the resources an engine discovered: it
 * expands a query against a view instance in the driver's dialect, and each
 * query reads the tables it names. `compileTableSchema` and
 * `tableSchemaShape` describe exposed table columns for metadata lookups. An
 * engine holds one compiler for every view instance it compiles.
 *
 * Each compile reads the instance, the discovered resources, the level
 * contexts and the compile's options. A prepared statement serves a later
 * occurrence when the occurrence's compile by the same compiler would make
 * the same reads (`rereads`).
 */
export class ViewCompiler {
  readonly dialect: QueryDialect;

  private readonly driver: ViewCompilerDriver;

  private readonly discovered: DBResources;

  /** See {@link ViewCompilerOptions.now}. */
  readonly #now: () => number;

  /**
   * Creates a compiler that uses the driver's dialect and reads the
   * discovered resources of each physical table from `resources`. A view
   * instance lowers its measures with its own view dialect.
   */
  constructor(
    driver: ViewCompilerDriver,
    resources: DBResources,
    options: ViewCompilerOptions = {},
  ) {
    this.driver = driver;
    this.dialect = driver.queryDialect;
    this.discovered = resources;
    this.#now = options.now ?? Date.now;
  }

  /** Builds the offer of a rollup declaration as the driver's deployment installs it. */
  readonly #rollupOffer = (resource: ResourceNode): RollupOffer =>
    this.driver.resources.rollupOffer(resource, this.driver.deployment);

  /** Builds the {@link InstanceFacts} of `instance` for this compiler's driver. */
  private readonly createFacts = (instance: ViewInstanceNode): InstanceFacts => {
    const { driver } = this;
    const { invocation } = instance;
    const runtime = {
      [DEPLOYMENT_NAME]: driver.deployment,
      [CLUSTER_NAME]: driver.clusterName(invocation.parameterized.settings),
    };
    const storedColumns = new StoredColumnTables(
      driver.resources.columnKey,
      driver.resources.readsColumn,
    );
    const rollups = new RollupTables(this.#rollupOffer, invocation.parameters);
    return {
      runtime,
      parameters: { ...invocation.parameters, ...runtime },
      metadata: undefined,
      storedColumns,
      rollups,
      // The other values are data, and the metadata lookups are functions that read the instance.
      markInterned: (mark) => {
        storedColumns.markInterned(mark);
        rollups.markInterned(mark);
      },
    };
  };

  /** See {@link InstanceFacts}. */
  private facts(instance: ViewInstanceNode): InstanceFacts {
    return instance.engineFacts(this.driver, this.createFacts);
  }

  /**
   * The values every plan of `instance` binds as parameters: the values the
   * route binds to its placeholders, and the deployment and cluster names.
   */
  parameters(instance: ViewInstanceNode): Readonly<Record<string, unknown>> {
    return this.facts(instance).parameters;
  }

  /**
   * The metadata lookups of `instance`, which `create` builds on the first
   * read (`createViewMetadata`).
   *
   * This is a cache. It is a member of the instance's engine facts
   * (`ViewInstanceNode.engineFacts`), so its key is the driver, it holds one
   * value per view instance, and the view instance owns it.
   */
  metadata(
    instance: ViewInstanceNode,
    create: (instance: ViewInstanceNode) => DBViewMetadata,
  ): DBViewMetadata {
    const facts = this.facts(instance);
    return (facts.metadata ??= create(instance));
  }

  /**
   * Compiles `query` against `instance` under the root level's context
   * `context`. Each level reads its context's shape and compiles against the
   * level spec of that shape. An empty context declares `_time_start`, which
   * cumulative-counter expressions reference. The compiled parameters bind
   * the window values of the root and of every nested level.
   */
  compile(
    instance: ViewInstanceNode,
    query: QueryNode,
    context: DBQueryContext = {},
    options: ViewCompileOptions = NO_COMPILE_OPTIONS,
  ): ViewCompiledQuery {
    return this.compileIn(query, this.planCompilation(instance, context, options));
  }

  /**
   * Compiles the query of `statement` against `instance` under the root
   * level's context `context`: a query that reads only inline tables to its
   * parsed form, and every other query through {@link compile}
   * ({@link compileStatement}). Node accounting records a call on the query
   * as `inlineStatement` when the query reads only inline tables, as
   * `compileInstanceStatement` for any other instance statement, and as
   * `compileStatement` for any other query node. The engine accounting
   * records the source of the compiled statement: `prepared` for the compile
   * of an instance statement that its reads let a prepared statement keep.
   */
  compileStatement(
    instance: ViewInstanceNode,
    statement: StatementInput,
    context: DBQueryContext = {},
    options: ViewCompileOptions = NO_COMPILE_OPTIONS,
  ): CompiledStatement {
    const query = statementQuery(statement);
    const { compiled, outcome, reads } = compileStatement(
      this,
      instance,
      statement,
      context,
      options,
    );
    nodeAccounting?.recordCall(
      query,
      outcome === 'inline'
        ? 'inlineStatement'
        : statement === query
          ? 'compileStatement'
          : 'compileInstanceStatement',
      false,
    );
    const result = compiledStatement(compiled, reads);
    nodeAccounting?.engine?.recordCompile(
      result,
      outcome === 'inline'
        ? 'inline'
        : statement === query
          ? 'node'
          : reads === null
            ? 'instance'
            : 'prepared',
    );
    return result;
  }

  /**
   * The values one compile against `instance` under the root level's context
   * `context` accumulates, with the filters of `options`.
   */
  planCompilation(
    instance: ViewInstanceNode,
    context: DBQueryContext,
    options: ViewCompileOptions = NO_COMPILE_OPTIONS,
  ): PlanCompilation {
    return new PlanCompilation(
      instance,
      this.dialect,
      this.discovered,
      this.facts(instance).parameters,
      context,
      LevelFilters.of(options.filters, this.dialect),
    );
  }

  /**
   * {@link compile} of the invocation `query`. The compile reads each
   * literal slot that holds a literal as a slot
   * (`QueryInvocationNode.openLiterals`), and the compiled tree returns inside
   * a template over it that binds those literals, so the tree renders them as
   * placeholders and its SQL text is the same for every invocation that
   * differs only in its literals.
   */
  compileInvocation(
    instance: ViewInstanceNode,
    query: QueryInvocationNode,
    context: DBQueryContext,
    options: ViewCompileOptions,
  ): ViewCompiledQuery {
    return this.compileInvocationIn(query, this.planCompilation(instance, context, options));
  }

  /**
   * {@link compileInvocation} of the query of `statement`, and what the
   * compile read ({@link CompileReads}) when a later compile with equal
   * reads makes the same statement, or `null`: for a compile that is not
   * replayable, that read filters, or whose tree reads a value that a level
   * binds other than the root level's values (`CompileReads.rootValues`) and
   * the values of the nested levels with a suffix (`CompileReads.nested`).
   * The values of the root level, of the nested levels with a suffix, of the
   * statement's own parameters (`DBQueryContext.values`) and of the route are
   * no such value: a prepared statement binds the first three on every
   * occurrence, and the route's are constant for `instance`.
   */
  compileInstance(
    instance: ViewInstanceNode,
    statement: InstanceStatement,
    context: DBQueryContext,
    options: ViewCompileOptions,
  ): { compiled: ViewCompiledQuery; reads: CompileReads | null } {
    const plan = this.planCompilation(instance, context, options);
    const compiled = this.compileInvocationIn(statement.query, plan);
    const reads = CompileReads.of(plan);
    if (reads === null || this.readsLevelValue(compiled, instance, context, reads)) {
      return { compiled, reads: null };
    }
    return { compiled, reads };
  }

  /**
   * Whether a compile of an instance statement against `instance` under the
   * root context `context` with `options` makes the compile that `prepared`
   * keeps: this compiler prepared it against `instance`, the options hold no
   * filter, and the compile reads levels of the same shapes without filters,
   * whose nested levels of one suffix hold equal values
   * (`CompileReads.readsLevels`), holds values for own parameters of the same
   * names (`CompileReads.readsOwn`), reads the same discovered resources of
   * each table, and chooses the same route for each level that rollups
   * answer (`CompileRoute.holds`). A choice that holds writes the bounds of
   * the routes of `prepared.shape`, which the prepared statements of other
   * instance statements share: `InstanceStatement.plan` reads them through
   * `PreparedStatement.occurrence` right after this call, without an await
   * in between, and nothing else may read them. The compiler's driver,
   * discovered resources and clock are its own, so its
   * identity compares them.
   */
  rereads(
    prepared: PreparedStatement,
    instance: ViewInstanceNode,
    context: DBQueryContext,
    options: ViewCompileOptions,
  ): boolean {
    const { shape } = prepared;
    if (
      shape.compiler !== this ||
      prepared.instance !== instance ||
      (options.filters !== undefined && options.filters.length > 0) ||
      !shape.readsOwn(context) ||
      !shape.readsLevels(context)
    ) {
      return false;
    }
    for (const { table, node } of shape.discoveries) {
      if (this.discovered(table) !== node) {
        return false;
      }
    }
    const { routes } = shape;
    if (routes.length > 0) {
      const nowMs = this.#now();
      for (let index = 0; index < routes.length; index++) {
        if (!routes[index]!.holds(context, nowMs)) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Whether the tree of `compiled` reads a placeholder whose value a level of
   * the compile bound: a compiled value that neither the statement's own
   * parameters (`context.values`), the route's values of `instance`, the
   * root level's values (`CompileReads.rootValues`), the values of the
   * nested levels with a suffix (`CompileReads.nested`) nor the bounds of a
   * route of `reads` hold.
   */
  private readsLevelValue(
    compiled: CompiledQuery,
    instance: ViewInstanceNode,
    context: DBQueryContext,
    reads: CompileReads,
  ): boolean {
    const own = context.values;
    const route = this.parameters(instance);
    const root = reads.rootValues;
    const bound = (name: string): boolean =>
      Object.hasOwn(compiled.parameters, name) &&
      !root.has(name) &&
      !reads.nested.has(name) &&
      !reads.bindsRoute(name) &&
      !Object.hasOwn(route, name) &&
      (own === undefined || !Object.hasOwn(own, name));
    return compiled.node.freePlaceholders(this.dialect).some(({ name }) => bound(name));
  }

  /** {@link compileInvocation} with the values of the compile accumulated in `plan`. */
  private compileInvocationIn(
    query: QueryInvocationNode,
    plan: PlanCompilation,
  ): ViewCompiledQuery {
    const literals = query.openLiterals();
    const compiled = this.compileIn(literals?.open ?? query, plan);
    return literals === null
      ? compiled
      : {
          ...compiled,
          node: query.template
            .derive<QueryNode>(compiled.node as TemplateInput<QueryNode>, 'statement')
            .invoke(literals.values) as QueryNode,
        };
  }

  /**
   * {@link compile} with the values of the compile accumulated in `plan`. A
   * closed compiled tree is interned, so equal compiles return one node and
   * share the rendering and in-memory plan it keeps.
   */
  compileIn(query: QueryNode, plan: PlanCompilation): ViewCompiledQuery {
    return measureQueryWork('compile', () => ({
      node: this.compileLevels(query, plan),
      parameters: plan.parameters,
      // The table of the builders that every level spec of the compile builds with (`levelSpec`).
      interning: plan.view.cached.layer,
      resources: plan.resources,
    }));
  }

  /**
   * Compiles the levels of `query` for `plan`. A level that reads one view
   * table alone reads the rollup its route chooses at the compiler's time
   * ({@link RollupRouting}). A level that reads the table itself reads each
   * joined stored-column expression it writes as the internal row scalar of
   * the column ({@link storedColumnLevel}).
   */
  private compileLevels(query: QueryNode, plan: PlanCompilation): QueryNode {
    const { dialect } = this;
    const { instance, view } = plan;
    const { parameters, runtime, storedColumns, rollups } = this.facts(instance);
    const discovered = (table: string) => plan.discovered(table);
    // The specs the compile read, by view table alias.
    const read = new Map<string, TableSpecs>();
    // A table spec that reads stored columns records the discovery it read in `plan`.
    const specs: LevelTableSpecs = (name, table, specsDialect) => {
      const tableSpecs = storedColumns.specs(name, table, specsDialect, discovered);
      plan.resources.table(tableSpecs, name, table.table);
      read.set(name, tableSpecs);
      return tableSpecs;
    };
    const routing = new RollupRouting(plan, rollups, this.driver.resources, dialect, this.#now());
    const level = (context: DBQueryContext, root: boolean): ViewSpec => {
      const { shape, values } = plan.level(context, root);
      return {
        ...levelSpec(view, shape, dialect, specs),
        parameters: {
          ...parameters,
          ...values.read,
          ...runtime,
        },
        levelContext: values.context,
      };
    };
    return compileQuery(query, level(plan.root, true), dialect, {
      // A rollup target has no facts of its own, and its discovery is not a read of the compile.
      tableFacts: (table) => (routing.targets.has(table) ? undefined : plan.discovered(table)),
      levels: (context) => level(context, false),
      relationContext: (table, context, reading) => plan.relationContext(table, context, reading),
      reached: (table, names) => plan.resources.reached(table, names),
      levelTable: (level) => {
        plan.resources.levelTable(level, plan);
        return routing.levelTable(level) ?? storedColumnLevel(level, read.get(level.alias), plan);
      },
    });
  }

  /**
   * A flat, single-level query whose result columns are exactly the columns
   * `tableName` exposes through the view of `instance` (its physical columns
   * plus the view's per-row scalar bindings), to be wrapped in a
   * `DESCRIBE (...)` for column lookup. It avoids the nested `SELECT *`
   * wrapping {@link compile} emits, which is slow under ClickHouse's analyzer
   * on very wide tables. Schema does not depend on a query context, so none
   * is taken.
   */
  compileTableSchema(instance: ViewInstanceNode, tableName: string): QueryObject {
    const { node, parameters, interning } = tableSchemaQueryOf(
      instance.lowered,
      this.dialect,
      tableName,
    );
    return renderCompiledQuery(
      { node, parameters: { ...this.facts(instance).parameters, ...parameters }, interning },
      this.dialect,
    );
  }

  /**
   * How the exposed columns of `tableName` in the view of `instance`
   * decompose (see {@link TableSchemaShape}): the names the table resolves,
   * without asking the backend to analyse the projection.
   */
  tableSchemaShape(instance: ViewInstanceNode, tableName: string): TableSchemaShape {
    return tableSchemaShapeOf(instance.lowered, this.dialect, tableName);
  }
}
