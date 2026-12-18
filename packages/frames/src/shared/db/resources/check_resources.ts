import { escapePointerSegment } from '@noemata/cwd/json';
import { classifyTableScalars, type TableScalar } from '@noemata/sql/compile/table_scalars.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import type { AnalysisContext } from '@noemata/sql/analysis_context.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { expressionFacts } from '@noemata/sql/compile/expression_facts.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import {
  q,
  type QueryBuilder,
  type QueryExpressionNode,
  type QueryNode,
} from '@noemata/sql/query_node.ts';
import { QueryParseError } from '@noemata/sql/query_parse_error.ts';
import type {
  ColumnResource,
  DeclaredResource,
  RollupField,
  RollupResource,
} from '@noemata/db/resources/db_resource.ts';
import type { DocumentIssue } from '../../store/frame_store_errors.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import { ViewMeasureScalarNode } from '../../view/model/view_scalar_node.ts';
import type { ViewDialect } from '../../view/measure/view_dialect.ts';
import { LEVEL_SCALAR_NAMES, undeclaredColumnReads } from '../declared_column_reads.ts';
import type { ResourceNode } from './resource_node.ts';
import { viewTableRef } from './resource_node.ts';
import { withRollupScalars } from './rollup_fields.ts';
import {
  declaredResources,
  entryPointer,
  qualifiedResourceName,
  resourceTableRef,
  splitVariantName,
  type ResolvedResourceEntry,
} from './declared_resources.ts';
import type { ResourceTable, ResourceTableResolution } from './resolve_resource_table.ts';
import type {
  DBResourceDriver,
  ProjectionItem,
  ResourceContext,
  ResourceSupport,
} from './resource_driver.ts';
import { resourceIssue } from './resource_issues.ts';

/** Defines the database-specific checks used to validate resources. */
export interface ResourceChecks {
  /**
   * The dialect of the store the checks run in. Its SQL dialect parses column
   * expressions and view scalars.
   */
  dialect: ViewDialect;
  /** The deployment the resources are checked for. */
  deployment: string;
  /** Reports whether the database can install a declaration. Refusals become errors. */
  supports(declaration: DeclaredResource, context: ResourceContext): ResourceSupport;
  /** Resolves a projection item or column expression for the database. */
  projectionItem(table: ResourceTable, item: string): ProjectionItem;
  /** Reports whether `type` parses as a column type of the database. */
  columnType(type: string): ResourceSupport;
  /** Reports whether `codec` parses as a column's codec list of the database. */
  columnCodec(codec: string): ResourceSupport;
  /** Reports whether `type` parses as one skip index type of the database. */
  indexType(type: string): ResourceSupport;
}

/** Provides the database driver properties needed for resource validation. */
export interface ResourceCheckingDriver {
  viewDialect: ViewDialect;
  resources: Pick<
    DBResourceDriver,
    'supports' | 'projectionItem' | 'columnType' | 'columnCodec' | 'indexType'
  >;
}

/** Returns resource checks backed by the database driver for `deployment`. */
export function resourceChecksOf(
  driver: ResourceCheckingDriver,
  deployment: string,
): ResourceChecks {
  return {
    dialect: driver.viewDialect,
    deployment,
    supports: (declaration, context) => driver.resources.supports(declaration, context),
    projectionItem: (table, item) => driver.resources.projectionItem(table, item),
    columnType: (type) => driver.resources.columnType(type),
    columnCodec: (codec) => driver.resources.columnCodec(codec),
    indexType: (type) => driver.resources.indexType(type),
  };
}

export interface CheckResourcesOptions {
  /** Stores the workspace path of the resources file. */
  path: string;
  /** Lists keys declared more than once in the file. */
  duplicateNames: ReadonlySet<string>;
  /** Holds entries after template expansion and expression evaluation. */
  entries: readonly ResolvedResourceEntry[];
  /** Identifies the host frame. */
  frameId: string;
  /** Maps each declared table alias to its resolution. */
  tables: ReadonlyMap<string, ResourceTableResolution>;
  /** The builders of the resources file's document, which keep the parse of each expression the file declares. */
  build: QueryBuilder;
  /**
   * Returns enabled resource bindings for the table and its import chain.
   */
  reachable: (table: ResourceTable) => readonly ResourceNode[];
  /**
   * `null` checks the entries by name only: expressions are not parsed, a view
   * scalar's kind is known only for measures, and nothing asks the database
   * whether it can install a resource.
   */
  checks: ResourceChecks | null;
}

export interface ResourceCheckResult {
  errors: DocumentIssue[];
}

/**
 * How a view table's scalar reads: `aggregate` for a measure or an aggregate
 * expression, `row` for a row expression, `window` for a row expression that
 * evaluates a window function, `identity` for a scalar that reads the physical
 * column of its own name, `column` for a scalar that reads another physical
 * column and nothing else, also through other such scalars, and `unknown`
 * when no dialect parsed it or scalars read each other in a cycle.
 */
type ScalarKind = 'aggregate' | 'row' | 'window' | 'identity' | 'column' | 'unknown';

/** An unquoted SQL name. */
const BARE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Represents a measure as an aggregate call during scalar classification. */
const MEASURE_BODY: QueryExpressionNode = q.uncached.aggregate('count', { star: {} });

/**
 * Returns reference, structure, and support issues of a resources file. An
 * entry bound to a view table whose physical table a `table` entry declares
 * can read the declared columns only (`ViewRelationNode.declared`). On any
 * other table, a name that is no view scalar is taken to be a physical
 * column.
 */
export function checkResources(options: CheckResourcesOptions): ResourceCheckResult {
  return new ResourcesFileCheck(options).run();
}

interface ResolvedEntry {
  entry: ResolvedResourceEntry;
  table: ResourceTable;
}

/** The view table an entry binds to, as `<frame>#<name>`. */
function boundTable(resolved: ResolvedEntry): string {
  return viewTableRef(resolved.table.table.viewRelation);
}

/**
 * The column types that the `table` entry at the root of the chain of the
 * entry's view table declares, by column name. `undefined` when no enabled
 * `table` entry declares the physical table.
 */
function declaredColumnsOf(resolved: ResolvedEntry): ReadonlyMap<string, string> | undefined {
  return resolved.table.viewRelation.declared?.columns;
}

/** The reason an entry cannot read `column`, which the declaration of its physical table does not list. */
function undeclaredColumn(resolved: ResolvedEntry, column: string): string {
  return (
    `the \`table\` entry that declares "${resolved.table.physical}" lists no column "${column}". ` +
    `Add the column to the declaration, or read a declared column.`
  );
}

class ResourcesFileCheck {
  private readonly errors: DocumentIssue[] = [];
  private readonly path: string;
  private readonly entries: ReadonlyMap<string, ResolvedResourceEntry>;
  private readonly resolved = new Map<string, ResolvedEntry>();
  private readonly kinds = new Map<
    ParameterizedViewRelationNode,
    ReadonlyMap<string, ScalarKind>
  >();
  /** The first column entry for each physical table and stored expression. */
  private readonly columnsByExpression = new Map<string, string>();
  /** See {@link storedKeys}. */
  private readonly stored = new Map<ParameterizedViewRelationNode, ReadonlySet<string>>();
  /** The projection entries with an item error. */
  private readonly refusedProjections = new Set<string>();

  private readonly options: CheckResourcesOptions;

  constructor(options: CheckResourcesOptions) {
    this.options = options;
    this.path = options.path;
    this.entries = new Map(options.entries.map((entry) => [entry.key, entry]));
  }

  run(): ResourceCheckResult {
    for (const name of this.options.duplicateNames) {
      this.errors.push(
        resourceIssue(
          'resource_duplicate',
          name,
          `/resources/${escapePointerSegment(name)}`,
          'the file declares this key more than once; validation uses the last declaration.',
        ),
      );
    }
    for (const [name, entry] of this.entries) {
      const resolution = this.options.tables.get(entry.table);
      if (resolution === undefined) {
        throw new Error(`No resolution for table "${entry.table}" of resource "${name}"`);
      }
      if ('missing' in resolution) {
        this.errors.push(
          resourceIssue(
            'resource_table',
            name,
            entryPointer(entry, 'table'),
            resolution.missing.reason,
          ),
        );
        continue;
      }
      if ('unsupported' in resolution) {
        if (entry.enabled) {
          this.errors.push(
            resourceIssue(
              'resource_table',
              name,
              entryPointer(entry, 'table'),
              resolution.unsupported.reason,
            ),
          );
        }
        continue;
      }
      this.resolved.set(name, { entry, table: resolution.table });
    }
    for (const [name, resolved] of this.resolved) {
      this.checkEntry(name, resolved);
    }
    const { checks, frameId } = this.options;
    if (checks !== null) {
      const declared = declaredResources(this.path, this.options.entries, frameId);
      const chain = this.chainColumns();
      const context: ResourceContext = {
        tables: new Map([
          ...chain.tables,
          ...[...this.resolved.values()].map(
            ({ entry, table }) => [resourceTableRef(frameId, entry.table), table] as const,
          ),
        ]),
        declarations: new Map(
          [...chain.declarations, ...declared].map((declaration) => [
            declaration.name,
            declaration,
          ]),
        ),
        deployment: checks.deployment,
      };
      const entries = new Map(
        this.options.entries.map((entry) => [qualifiedResourceName(this.path, entry.key), entry]),
      );
      for (const declaration of declared) {
        const { entry: name, variant } = splitVariantName(declaration.name);
        const entry = entries.get(name)!;
        // An entry whose table does not resolve, or a projection with an
        // item that does not resolve, is already an error.
        if (!this.resolved.has(entry.key) || this.refusedProjections.has(entry.key)) {
          continue;
        }
        const support = checks.supports(declaration, context);
        if (!support.ok) {
          const resource = variant === undefined ? entry.key : `${entry.key}" variant "${variant}`;
          this.errors.push(
            resourceIssue(
              'resource_unsupported',
              resource,
              variant === undefined ? entry.pointer : entryPointer(entry, 'variants', variant),
              support.reason,
            ),
          );
        }
      }
    }
    return { errors: this.errors };
  }

  /**
   * The enabled column bindings reachable from the view tables of the file's
   * projections, as declarations and the view tables they name.
   */
  private chainColumns(): {
    declarations: DeclaredResource[];
    tables: [ref: string, table: ResourceTable][];
  } {
    const declarations: DeclaredResource[] = [];
    const tables: [string, ResourceTable][] = [];
    const seen = new Set<ResourceNode>();
    for (const { entry, table } of this.resolved.values()) {
      if (!entry.enabled || !('projection' in entry.resource)) {
        continue;
      }
      for (const binding of this.options.reachable(table)) {
        if (seen.has(binding) || !binding.enabled || !('column' in binding.entry.resource)) {
          continue;
        }
        seen.add(binding);
        declarations.push(
          ...declaredResources(binding.body.path, [binding.entry], binding.frameId),
        );
        tables.push([resourceTableRef(binding.frameId, binding.entry.table), binding.table]);
      }
    }
    return { declarations, tables };
  }

  private checkEntry(name: string, resolved: ResolvedEntry): void {
    const { entry } = resolved;
    const { resource } = entry;
    if ('column' in resource) {
      this.checkColumn(name, resolved, resource.column);
    } else if ('projection' in resource) {
      const errors = this.errors.length;
      resource.projection.order_by.forEach((ref, i) => {
        this.checkProjectionItem(name, resolved, entryPointer(entry, 'order_by', i), ref);
      });
      resource.projection.columns?.forEach((ref, i) => {
        this.checkProjectionItem(name, resolved, entryPointer(entry, 'columns', i), ref);
      });
      if (this.errors.length > errors) {
        this.refusedProjections.add(name);
      }
    } else {
      this.checkRollup(name, resolved, resource.rollup);
    }
  }

  private checkColumn(name: string, resolved: ResolvedEntry, column: ColumnResource): void {
    const { expression } = column;
    const { checks } = this.options;
    if (checks === null) {
      return;
    }
    const pointer = entryPointer(resolved.entry, 'expression');
    const fail = (reason: string) => {
      this.errors.push(resourceIssue('resource_expression', name, pointer, reason));
    };
    let node: QueryExpressionNode;
    try {
      node = checks.dialect.query.parseExpressionOrThrow(this.options.build, expression);
    } catch (error) {
      if (!QueryParseError.is(error)) {
        throw error;
      }
      fail(`\`${expression}\` does not parse as a SQL expression: ${error.message}.`);
      return;
    }
    const target = NodeRead.of(node).view();
    if (target.is('syntax')) {
      fail(`\`${expression}\` does not parse as a SQL expression.`);
      return;
    }
    const kinds = this.scalarKinds(resolved.table);
    const kindOf = (name: string) => kinds.get(name);
    // A bare name that is no scalar of the table, or a scalar reading a
    // physical column and nothing else, is that column. A row scalar's name
    // stores the scalar's expression.
    const bare =
      target.is('identifier') && typeof target.node.body === 'string'
        ? kindOf(target.node.body)
        : 'row';
    if (
      column.index === undefined &&
      (bare === undefined || bare === 'identity' || bare === 'column')
    ) {
      fail(
        `\`${expression}\` is a physical column. Declare an \`index\` or remove the column entry.`,
      );
      return;
    }
    const facts = expressionFacts(node, checks.dialect.query.context);
    if (facts.aggregate) {
      fail(
        `\`${expression}\` calls an aggregate function. Column expressions must return one value per row.`,
      );
      return;
    }
    if (facts.window) {
      fail(
        `\`${expression}\` evaluates a window function. Column expressions must return one value per row.`,
      );
      return;
    }
    const declared = declaredColumnsOf(resolved);
    /** The names the expression reads that are keys of column entries, which are reported as such. */
    const columnKeys = new Set<string>();
    for (const identifier of identifiers(node)) {
      if (Array.isArray(identifier)) {
        fail(
          `\`${expression}\` reads qualified name \`${identifier.join('.')}\`. Column expressions must use unqualified physical column names.`,
        );
        continue;
      }
      const kind = kindOf(identifier);
      if (kind === 'aggregate') {
        fail(
          `\`${expression}\` reads "${identifier}", a measure or aggregate scalar of view table ${boundTable(resolved)}. Column expressions must return one value per row.`,
        );
        continue;
      }
      if (kind === 'window') {
        fail(
          `\`${expression}\` reads "${identifier}", a scalar of view table ${boundTable(resolved)} that evaluates a window function. Column expressions must return one value per row.`,
        );
        continue;
      }
      if (kind === 'row' || kind === 'column') {
        // The column stores the scalar's expression over physical columns.
        continue;
      }
      if (this.checkColumnEntryKey(identifier, declared, fail)) {
        columnKeys.add(identifier);
      }
    }
    this.checkDeclaredReads(
      resolved,
      node,
      (read) => kinds.has(read) || columnKeys.has(read),
      checks.dialect.query.context,
      fail,
    );
    const key = `${resolved.table.physical}\u0000${structuralKey(node)}`;
    const first = this.columnsByExpression.get(key);
    if (first === undefined) {
      this.columnsByExpression.set(key, name);
    } else {
      this.errors.push(
        resourceIssue(
          'resource_duplicate',
          name,
          resolved.entry.pointer,
          `it stores the same expression on "${resolved.table.physical}" as column resource "${first}".`,
        ),
      );
    }
  }

  /**
   * Checks that an item is a physical column of the owner's table, or, for an
   * enabled projection, an expression stored by an enabled column resource
   * bound to the owner's view table or to a table in its chain. Without a
   * dialect, only a bare name is checked, against the table's measures.
   */
  private checkProjectionItem(name: string, owner: ResolvedEntry, pointer: string, ref: string) {
    const fail = (reason: string) => {
      this.errors.push(resourceIssue('resource_reference', name, pointer, reason));
    };
    const { checks } = this.options;
    if (checks === null) {
      if (BARE_NAME.test(ref)) {
        this.checkPhysicalName(owner, ref, fail);
      }
      return;
    }
    const item = checks.projectionItem(owner.table, ref);
    if ('refused' in item) {
      fail(item.refused);
      return;
    }
    if ('physical' in item) {
      const columns = declaredColumnsOf(owner);
      if (this.checkColumnEntryKey(item.physical, columns, fail)) {
        return;
      }
      if (columns !== undefined && !columns.has(item.physical)) {
        fail(undeclaredColumn(owner, item.physical));
      }
      return;
    }
    // A disabled projection installs nothing, so it needs no enabled column resource.
    if (owner.entry.enabled && !this.storedKeys(owner.table, checks).has(item.stored)) {
      const table = boundTable(owner);
      fail(
        `no enabled column resource stores \`${ref}\` on view table ${table} or a table it imports or derives from. Declare a column resource with "expression": "${ref}" bound to one of those tables.`,
      );
    }
  }

  /**
   * The definition keys of the expressions the enabled column resources
   * reachable from `table` store, computed once per parameterized relation.
   */
  private storedKeys(table: ResourceTable, checks: ResourceChecks): ReadonlySet<string> {
    let keys = this.stored.get(table.table);
    if (keys === undefined) {
      const found = new Set<string>();
      for (const binding of this.options.reachable(table)) {
        const { resource } = binding.entry;
        if (binding.enabled && 'column' in resource) {
          const column = checks.projectionItem(binding.table, resource.column.expression);
          if ('stored' in column) {
            found.add(column.stored);
          }
        }
      }
      keys = found;
      this.stored.set(table.table, keys);
    }
    return keys;
  }

  /**
   * Reports `ref` when it is the key of a column entry of this file and
   * `columns`, the declared columns of the table, do not include it.
   * Returns whether it reported.
   */
  private checkColumnEntryKey(
    ref: string,
    columns: ReadonlyMap<string, string> | undefined,
    fail: (reason: string) => void,
  ): boolean {
    const entry = this.entries.get(ref);
    if (entry === undefined || !('column' in entry.resource) || columns?.has(ref) === true) {
      return false;
    }
    fail(
      `"${ref}" is the key of a column resource. Projection items and rollup dimensions read physical columns and row expressions; replace "${ref}" with the column resource's expression \`${entry.resource.column.expression}\`.`,
    );
    return true;
  }

  /** Checks a name that must be a physical column of the owner's table. */
  private checkPhysicalName(
    owner: ResolvedEntry,
    ref: string,
    fail: (reason: string) => void,
  ): void {
    const columns = declaredColumnsOf(owner);
    if (this.checkColumnEntryKey(ref, columns, fail)) {
      return;
    }
    const kind = this.scalarKinds(owner.table).get(ref);
    if (kind === 'aggregate') {
      fail(
        `"${ref}" is a measure or aggregate scalar of view table ${boundTable(owner)}, not a physical column.`,
      );
      return;
    }
    // A scalar of unknown kind is a view scalar that no dialect classified.
    if (kind === 'unknown') {
      return;
    }
    if (columns !== undefined && !columns.has(ref) && !LEVEL_SCALAR_NAMES.has(ref)) {
      fail(undeclaredColumn(owner, ref));
    }
  }

  /**
   * Reports each name that `node`, an expression over `owner`'s table, reads
   * as a column that the table's declaration does not list. `binds` accepts
   * the names the expression reads as something other than a column. An
   * expression whose names cannot be listed (`undeclaredColumnReads`) is not
   * checked.
   */
  private checkDeclaredReads(
    owner: ResolvedEntry,
    node: QueryExpressionNode,
    binds: (name: string) => boolean,
    context: AnalysisContext,
    fail: (reason: string) => void,
  ): void {
    const columns = declaredColumnsOf(owner);
    if (columns === undefined) {
      return;
    }
    for (const name of undeclaredColumnReads(node, columns, binds, context) ?? []) {
      fail(undeclaredColumn(owner, name));
    }
  }

  /**
   * Reports the undeclared columns that the expressions a rollup defines
   * under `as` read. `kinds` holds the scalars those expressions can read.
   */
  private checkDefinedReads(
    name: string,
    scoped: ResolvedEntry,
    rollup: RollupResource,
    kinds: ReadonlyMap<string, ScalarKind>,
    pointer: (...fields: Array<string | number>) => string,
  ): void {
    const { checks } = this.options;
    if (checks === null || declaredColumnsOf(scoped) === undefined) {
      return;
    }
    const dialect = checks.dialect.query;
    for (const position of ['dimensions', 'measures'] as const) {
      rollup[position].forEach((field, i) => {
        if (typeof field === 'string') {
          return;
        }
        for (const [ref, expression] of Object.entries(field.as)) {
          this.checkDeclaredReads(
            scoped,
            dialect.parseExpressionOrRaw(this.options.build, expression),
            (read) => kinds.has(read),
            dialect.context,
            (reason) => {
              this.errors.push(
                resourceIssue('resource_expression', name, pointer(position, i, 'as', ref), reason),
              );
            },
          );
        }
      });
    }
  }

  private checkRollup(name: string, owner: ResolvedEntry, rollup: RollupResource): void {
    const pointer = (...fields: Array<string | number>) => entryPointer(owner.entry, ...fields);
    const fail = (at: string, reason: string) => {
      this.errors.push(resourceIssue('resource_reference', name, at, reason));
    };
    // Check scalars defined under `as` alongside the view table's scalars.
    const defined = this.definedScalars(name, owner, rollup, pointer, fail);
    const scoped: ResolvedEntry = {
      ...owner,
      table: {
        physical: owner.table.physical,
        viewRelation: owner.table.viewRelation,
        table: withRollupScalars(owner.table.table, defined),
      },
    };
    const kinds = this.scalarKinds(scoped.table);
    this.checkDefinedReads(name, scoped, rollup, kinds, pointer);
    rollup.dimensions.forEach((field, i) => {
      if (typeof field !== 'string') {
        for (const ref of Object.keys(field.as)) {
          if (kinds.get(ref) === 'aggregate') {
            fail(
              pointer('dimensions', i, 'as', ref),
              `"${ref}" aggregates rows. A dimension is a row expression.`,
            );
          }
        }
        return;
      }
      // A row scalar dimension stores the scalar's value.
      const kind = kinds.get(field);
      if (kind === 'row' || kind === 'column') {
        return;
      }
      this.checkPhysicalName(scoped, field, (reason) => fail(pointer('dimensions', i), reason));
    });
    rollup.measures.forEach((field, i) => {
      const refs: [ref: string, at: string][] =
        typeof field === 'string'
          ? [[field, pointer('measures', i)]]
          : Object.keys(field.as).map((ref) => [ref, pointer('measures', i, 'as', ref)]);
      for (const [measure, at] of refs) {
        const kind = kinds.get(measure);
        if (kind === undefined) {
          // A missing defined scalar has a parse error reported above.
          if (typeof field === 'string') {
            fail(at, `view table ${boundTable(owner)} defines no measure or scalar "${measure}".`);
          }
        } else if (kind === 'row' || kind === 'identity') {
          fail(
            at,
            `"${measure}" is a row scalar of ${boundTable(owner)}; a rollup stores measures and aggregate scalars.`,
          );
        }
      }
    });
    if (rollup.where !== undefined) {
      this.checkRollupWhere(name, owner, rollup.where, pointer('where'), kinds);
    }
    const grains = new Map<string, string>();
    for (const [key, variant] of Object.entries(rollup.variants)) {
      const other = grains.get(variant.grain);
      if (other !== undefined) {
        fail(
          pointer('variants', key, 'grain'),
          `variants "${other}" and "${key}" have the same grain ${variant.grain}.`,
        );
      }
      grains.set(variant.grain, key);
    }
  }

  /**
   * Validates a rollup `where` condition over physical columns and row
   * scalars. `scalars` holds the scalars of the view table and those the
   * rollup defines under `as`; a name among them is not read as a column.
   */
  private checkRollupWhere(
    name: string,
    owner: ResolvedEntry,
    where: string,
    pointer: string,
    scalars: ReadonlyMap<string, ScalarKind>,
  ): void {
    const { checks } = this.options;
    if (checks === null) {
      return;
    }
    const fail = (reason: string) => {
      this.errors.push(resourceIssue('resource_expression', name, pointer, reason));
    };
    const node = checks.dialect.query.parseExpressionOrRaw(this.options.build, where);
    if (NodeRead.of(node).view().is('syntax')) {
      fail(`\`${where}\` does not parse as a SQL expression.`);
      return;
    }
    const facts = expressionFacts(node, checks.dialect.query.context);
    if (facts.aggregate || facts.window) {
      fail(
        `\`${where}\` calls an aggregate or window function. A rollup's where condition filters rows.`,
      );
      return;
    }
    const kinds = this.scalarKinds(owner.table);
    for (const identifier of identifiers(node)) {
      if (Array.isArray(identifier)) {
        fail(`\`${where}\` reads qualified name \`${identifier.join('.')}\`.`);
      } else if (kinds.get(identifier) === 'aggregate') {
        fail(
          `"${identifier}" is a measure or aggregate scalar of "${owner.entry.table}". A rollup's where condition filters rows.`,
        );
      }
    }
    this.checkDeclaredReads(
      owner,
      node,
      (read) => scalars.has(read),
      checks.dialect.query.context,
      fail,
    );
  }

  /**
   * Returns the rollup scalars with valid names and parsed expressions.
   */
  private definedScalars(
    name: string,
    owner: ResolvedEntry,
    rollup: RollupResource,
    pointer: (...fields: Array<string | number>) => string,
    fail: (at: string, reason: string) => void,
  ): { dimensions: RollupField[]; measures: RollupField[] } {
    const dialect = this.options.checks?.dialect.query ?? null;
    const seen = new Set<string>();
    const accepted = (position: 'dimensions' | 'measures'): RollupField[] =>
      rollup[position].flatMap((field, i): RollupField[] => {
        if (typeof field === 'string') {
          return [];
        }
        const as: Record<string, string> = {};
        for (const [ref, expression] of Object.entries(field.as)) {
          const at = pointer(position, i, 'as', ref);
          if (seen.has(ref)) {
            fail(at, `"${ref}" is defined twice in this rollup.`);
            continue;
          }
          seen.add(ref);
          if (owner.table.table.scalars.has(ref)) {
            fail(
              at,
              `view table ${boundTable(owner)} already defines "${ref}". Name the scalar, or define this one under another name.`,
            );
            continue;
          }
          if (
            dialect !== null &&
            NodeRead.of(dialect.parseExpressionOrRaw(this.options.build, expression))
              .view()
              .is('syntax')
          ) {
            this.errors.push(
              resourceIssue(
                'resource_expression',
                name,
                at,
                `\`${expression}\` does not parse as a SQL expression.`,
              ),
            );
            continue;
          }
          as[ref] = expression;
        }
        return Object.keys(as).length === 0 ? [] : [{ as }];
      });
    return { dimensions: accepted('dimensions'), measures: accepted('measures') };
  }

  /** The kind of every scalar of a view table, computed once per table. */
  private scalarKinds(table: ResourceTable): ReadonlyMap<string, ScalarKind> {
    const cached = this.kinds.get(table.table);
    if (cached !== undefined) {
      return cached;
    }
    const kinds = classifyScalars(table, this.options.checks?.dialect.query ?? null);
    this.kinds.set(table.table, kinds);
    return kinds;
  }
}

function classifyScalars(
  table: ResourceTable,
  dialect: QueryDialect | null,
): ReadonlyMap<string, ScalarKind> {
  const kinds = new Map<string, ScalarKind>();
  const bodies = new Map<string, TableScalar>();
  /** The name each scalar whose expression is a bare name reads, other than its own. */
  const reads = new Map<string, string>();
  for (const [name, binding] of table.table.scalars) {
    if (binding instanceof ViewMeasureScalarNode) {
      kinds.set(name, 'aggregate');
      bodies.set(name, { body: MEASURE_BODY, derived: true, internal: false });
      continue;
    }
    if (dialect === null) {
      kinds.set(name, 'unknown');
      continue;
    }
    const body = binding.input.body;
    const target = NodeRead.of(body).view();
    if (target.is('identifier') && typeof target.node.body === 'string') {
      if (target.node.body === name) {
        kinds.set(name, 'identity');
      } else {
        reads.set(name, target.node.body);
      }
      continue;
    }
    bodies.set(name, {
      body,
      derived: binding.derived === true,
      internal: binding.internal === true,
    });
  }
  if (dialect === null) {
    return kinds;
  }
  let classified;
  try {
    classified = classifyTableScalars(q.uncached, table.physical, bodies, dialect);
  } catch {
    // A cyclic view scalar is the view validation's error to report.
    for (const name of bodies.keys()) {
      kinds.set(name, kinds.get(name) ?? 'unknown');
    }
    return kinds;
  }
  for (const name of classified.aggregates.keys()) {
    kinds.set(name, 'aggregate');
  }
  for (const [name, scalar] of classified.scalars) {
    kinds.set(name, kinds.get(name) ?? (scalar.window ? 'window' : 'row'));
  }
  // A scalar that reads a name has the kind of what the name reads: the
  // scalar of that name, or a physical column.
  const readKind = (name: string, visited: Set<string>): ScalarKind => {
    const read = reads.get(name);
    if (read === undefined) {
      const kind = kinds.get(name);
      return kind === undefined || kind === 'identity' ? 'column' : kind;
    }
    if (visited.has(name)) {
      return 'unknown';
    }
    visited.add(name);
    return readKind(read, visited);
  };
  for (const name of reads.keys()) {
    kinds.set(name, readKind(name, new Set()));
  }
  return kinds;
}

/** Every identifier the expression reads outside opaque text, as the node spells it. */
function identifiers(node: QueryNode | NodeRead): Array<string | string[]> {
  const read = NodeRead.from(node);
  if (read.is('identifier')) {
    return [read.node.body];
  }
  return read.children().flatMap(identifiers);
}
