import type { InstalledRollup } from '@noemata/db/resources/installed_resources.ts';
import type { RollupRefusal, RollupRefusalCode } from '@noemata/db/resources/resource_use.ts';
import type {
  DemandedExpression,
  InlineAggregate,
  LevelDemand,
  LevelDemandRefusal,
  ReplacedExpressions,
} from '@noemata/sql/compile/level_demand.ts';
import { expressionFacts } from '@noemata/sql/compile/expression_facts.ts';
import type { LevelTableRead } from '@noemata/sql/compile/level_table_read.ts';
import {
  and,
  disjunction,
  reachedScopeUnion,
  splitFilter,
  userAggregateFilters,
} from '@noemata/sql/compile/narrowing.ts';
import { DefinitionExpander } from '@noemata/sql/compile/expand_definitions.ts';
import { levelNames } from '@noemata/sql/compile/references.ts';
import { outputAliases, selectAliases } from '@noemata/sql/compile/user_query.ts';
import { aggregateBodies } from '@noemata/sql/compile/whole_partitions.ts';
import type { ViewSpec } from '@noemata/sql/compile/view_spec.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryBuilder, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import {
  ViewExpressionScalarNode,
  type ViewScalarNode,
} from '../../view/model/view_scalar_node.ts';
import { TIME_BUCKET, TIMESTAMP } from '../frame_runtime.ts';
import type { LevelFilter } from '../level_filters.ts';
import type { LevelShape } from '../level_shape.ts';
import type {
  RollupInlineReader,
  RollupInlineState,
  RollupInlinePlanResult,
  RollupInlinePlanner,
  RollupOffer,
  RollupOfferPlan,
  RollupReadRequirement,
  RollupStoredCondition,
} from './rollup_offer.ts';
import type { DBResourceDriver } from './resource_driver.ts';
import type {
  InstalledRollupDeclaration,
  JoinedRollupVariant,
  RollupTable,
  TableConjunct,
} from './rollup_tables.ts';

/** Why a level does not read the rollups of one declaration, with the reason built on read. */
export class RollupMatchRefusal implements RollupRefusal {
  readonly code: RollupRefusalCode;
  readonly #describe: () => string;
  #reason: string | undefined;

  constructor(code: RollupRefusalCode, describe: () => string) {
    this.code = code;
    this.#describe = describe;
  }

  get reason(): string {
    return (this.#reason ??= this.#describe());
  }

  /** The refusal of every rollup for a level whose demand a name cannot describe. */
  static ofDemand(refusal: LevelDemandRefusal): RollupMatchRefusal {
    const code: RollupRefusalCode =
      refusal.code === 'set_operation' || refusal.code === 'relation'
        ? 'not_alone'
        : 'inline_expression';
    return new RollupMatchRefusal(code, () => refusal.reason);
  }
}

/** An installed rollup that a matched level does not read, with the reason. */
export interface SkippedRollup {
  readonly installed: InstalledRollup;
  readonly refusal: RollupRefusal;
}

/**
 * How a level reads the rollups of one declaration: the planned offer, the
 * dimensions and measures the level reads from the target, the conjuncts
 * the read applies to the target's rows, and the installed variants it can
 * read, in discovery order.
 */
export class RollupMatch {
  readonly declaration: InstalledRollupDeclaration;
  readonly plan: RollupOfferPlan;
  /** The dimension names the level and the applied conjuncts read, in first-read order. */
  readonly dimensions: readonly string[];
  /** The measure names the level reads. */
  readonly measures: readonly string[];
  /**
   * The conjuncts the read applies to the target's rows, which read only
   * dimension and filter columns: those the level's view table adds over the
   * declaration's source table, the level's filters, and the narrowing of a
   * folding level.
   */
  readonly where: readonly QueryExpressionNode[];
  /** The installed variants the level can read. */
  readonly candidates: readonly JoinedRollupVariant[];
  /** The installed variants of the declaration the level does not read. */
  readonly skipped: readonly SkippedRollup[];
  /**
   * The names that only the level's stored conjuncts read
   * ({@link StoredConjunct}), with the value each holds in every stored row,
   * which the read adds as scalars of the target; empty for most levels.
   */
  readonly constants: ReadonlyMap<string, QueryExpressionNode>;
  /** The reads of the level's inline aggregate calls from the target, in demand order. */
  readonly inline: readonly RollupInlineRead[];
  /**
   * The row expressions the level reads by the names of dimensions and the
   * `WHERE` conjuncts it drops, which the compile replaces in the level
   * (`LevelTableReplacement`); `null` for a level that matches by its names.
   */
  readonly replaced: ReplacedExpressions | null;

  constructor(parts: {
    declaration: InstalledRollupDeclaration;
    plan: RollupOfferPlan;
    dimensions: readonly string[];
    measures: readonly string[];
    where: readonly QueryExpressionNode[];
    candidates: readonly JoinedRollupVariant[];
    skipped: readonly SkippedRollup[];
    constants: ReadonlyMap<string, QueryExpressionNode>;
    inline: readonly RollupInlineRead[];
    replaced: ReplacedExpressions | null;
  }) {
    this.declaration = parts.declaration;
    this.plan = parts.plan;
    this.dimensions = parts.dimensions;
    this.measures = parts.measures;
    this.where = parts.where;
    this.candidates = parts.candidates;
    this.skipped = parts.skipped;
    this.constants = parts.constants;
    this.inline = parts.inline;
    this.replaced = parts.replaced;
  }

  /** The stored columns that the inline aggregate calls read. */
  get inlineColumns(): string[] {
    return this.inline.flatMap(({ renames }) => [...renames.values()]);
  }
}

/**
 * How a matched level reads one aggregate call it writes itself: the call,
 * the reader of its states, and the stored column of each state the reader
 * reads. The reader is the call's plan, or, for a conditional call whose own
 * states the rollup does not store, the read of its form without the
 * condition filtered by the condition. The read defines an aggregate scalar
 * named {@link LevelInlineCall.name} with the reader's read over the stored
 * columns.
 */
export interface RollupInlineRead {
  readonly call: LevelInlineCall;
  readonly reader: RollupInlineReader;
  /** The stored column of each planned column of the reader's states. */
  readonly renames: ReadonlyMap<string, string>;
}

/**
 * An aggregate call that the level writes itself, with its plan over the
 * level's view table. The compile plans each distinct call once, on the
 * first match that reads it, for every declaration it matches, and keeps
 * nothing of it after the compile.
 */
export class LevelInlineCall {
  readonly inline: InlineAggregate;
  /**
   * The name of the aggregate scalar that the routed read defines for the
   * call: `__nm_inline_<n>` for the `n`th call of the demand, which names
   * no column of a view table or a rollup.
   */
  readonly name: string;
  readonly planned: RollupInlinePlanResult;
  readonly #dialect: QueryDialect;
  /** See {@link scope}; `null` before the first read. */
  #scope: readonly ReadonlySet<string>[] | undefined | null = null;

  constructor(
    inline: InlineAggregate,
    name: string,
    planned: RollupInlinePlanResult,
    dialect: QueryDialect,
  ) {
    this.inline = inline;
    this.name = name;
    this.planned = planned;
    this.#dialect = dialect;
  }

  /** The call's SQL text, for refusals. */
  get sql(): string {
    return this.#dialect.render(this.inline.call.wrapped()).sql;
  }

  /**
   * The rows the call reads, as the structural keys of the conjuncts of each
   * disjunct of its filter, which the view table's classification gives an
   * aggregate scalar of the same body as its scope; `undefined` for a call
   * that reads every row.
   */
  get scope(): readonly ReadonlySet<string>[] | undefined {
    if (this.#scope === null) {
      const { call } = this.inline;
      const dialect = this.#dialect;
      const { filters } = expressionFacts(call.node, dialect.context, call.environment);
      const filter = filters === undefined ? undefined : disjunction(filters);
      this.#scope =
        filter === undefined
          ? undefined
          : splitFilter(filter, dialect).map(
              (disjunct) => new Set(disjunct.map(({ read }) => read.structuralKey)),
            );
    }
    return this.#scope;
  }
}

/** The prefix of {@link LevelInlineCall.name}. */
const INLINE_NAME = '__nm_inline_';

/** The match of a level with one declaration, or why the level does not read its rollups. */
export type RollupMatchResult = { match: RollupMatch } | { refusal: RollupMatchRefusal };

/** What a {@link RollupLevel} is built from. */
export interface RollupLevelParts {
  read: LevelTableRead;
  demand: LevelDemand;
  table: RollupTable;
  shape: LevelShape;
  spec: ViewSpec;
  dialect: QueryDialect;
  build: QueryBuilder;
  unnarrowable: ReadonlySet<string> | undefined;
  driver: Pick<DBResourceDriver, 'rollupInlinePlanner'>;
}

/**
 * The facts of one level that do not depend on the expressions a match
 * replaces, which the level as written and each of its replaced forms
 * share: the planner, the planned inline calls, the definition keys of the
 * level's row expressions and the output aliases, each computed on the
 * first read and dropped with the compile.
 */
class LevelFacts {
  readonly parts: RollupLevelParts;
  /** The filters of the level's shape that apply to the table, with the names each reads. */
  readonly filters: readonly { filter: LevelFilter; names: ReadonlySet<string> | undefined }[];
  /** The planner of the level's inline aggregate calls and row expressions, built on the first use. */
  #planner: RollupInlinePlanner | undefined;
  /** The inline aggregate calls planned so far, by structural key. */
  #inline: Map<string, LevelInlineCall> | undefined;
  /** The definition keys computed so far, by the structural key of the expression; `null` for none. */
  #keys: Map<string, string | null> | undefined;
  /** See {@link whereDefinitions}. */
  #whereDefinitions: ReadonlySet<string> | undefined;
  /** See {@link aliases}. */
  #aliases: ReadonlySet<string> | undefined;
  /** See {@link aliasItems}. */
  #aliasItems: ReadonlyMap<string, NodeRead<QueryExpressionNode>> | undefined;

  constructor(parts: RollupLevelParts) {
    this.parts = parts;
    const { alias } = parts.read;
    const { context } = parts.dialect;
    this.filters = parts.shape.filters
      .filter((filter) => filter.tables === undefined || filter.tables.includes(alias))
      .map((filter) => ({ filter, names: levelNames(filter.predicate, context) }));
  }

  get planner(): RollupInlinePlanner {
    return (this.#planner ??= this.parts.driver.rollupInlinePlanner(this.parts.table.relation));
  }

  inlineCall(inline: InlineAggregate, index: number): LevelInlineCall {
    const calls = (this.#inline ??= new Map());
    let call = calls.get(inline.key);
    if (call === undefined) {
      nodeAccounting?.engine?.recordRollupWork('inlinePlans');
      call = new LevelInlineCall(
        inline,
        `${INLINE_NAME}${index}`,
        this.planner.plan(inline.call),
        this.parts.dialect,
      );
      calls.set(inline.key, call);
    }
    return call;
  }

  definitionKey(read: NodeRead): string | undefined {
    const keys = (this.#keys ??= new Map());
    const { structuralKey } = read;
    let key = keys.get(structuralKey);
    if (key === undefined) {
      nodeAccounting?.engine?.recordRollupWork('definitionKeys');
      key = this.planner.definitionKey(read as NodeRead<QueryExpressionNode>) ?? null;
      keys.set(structuralKey, key);
    }
    return key ?? undefined;
  }

  /** The definition keys of the conjuncts of the level's `WHERE` as written. */
  get whereDefinitions(): ReadonlySet<string> {
    if (this.#whereDefinitions === undefined) {
      const keys = new Set<string>();
      for (const filter of this.parts.demand.filters) {
        const key = this.definitionKey(filter.read);
        if (key !== undefined) {
          keys.add(key);
        }
      }
      this.#whereDefinitions = keys;
    }
    return this.#whereDefinitions;
  }

  get aliases(): ReadonlySet<string> {
    return (this.#aliases ??= outputAliases(this.parts.read.select));
  }

  get aliasItems(): ReadonlyMap<string, NodeRead<QueryExpressionNode>> {
    return (this.#aliasItems ??= selectAliases(this.parts.read.select));
  }
}

/**
 * One level's read of its sole view table as rollup matching reads it: the
 * names the level demands, its view table's conjuncts and filters, and the
 * facts that every declaration's match shares, each computed on the first
 * read. A level whose names do not answer a declaration can be read in a
 * replaced form ({@link replacedBy}), whose demand reads some row
 * expressions by the names of dimensions and drops some `WHERE` conjuncts.
 */
export class RollupLevel {
  readonly read: LevelTableRead;
  readonly demand: LevelDemand;
  readonly table: RollupTable;
  readonly shape: LevelShape;
  /**
   * The row expressions the level reads by the names of dimensions and the
   * `WHERE` conjuncts it drops, under which {@link demand} was read; `null`
   * for the level as written.
   */
  readonly replaced: ReplacedExpressions | null;
  readonly #facts: LevelFacts;
  /** See {@link whereKeys}. */
  #whereKeys: ReadonlySet<string> | undefined;
  /** See {@link narrowing}; `null` before the first read. */
  #narrowing: { node: QueryExpressionNode | undefined } | { refused: string } | null = null;

  private constructor(
    facts: LevelFacts,
    demand: LevelDemand,
    replaced: ReplacedExpressions | null,
  ) {
    const { parts } = facts;
    this.read = parts.read;
    this.demand = demand;
    this.table = parts.table;
    this.shape = parts.shape;
    this.replaced = replaced;
    this.#facts = facts;
  }

  /** The level as written, whose demand is `parts.demand`. */
  static of(parts: RollupLevelParts): RollupLevel {
    return new RollupLevel(new LevelFacts(parts), parts.demand, null);
  }

  /**
   * The level read under `replaced`, whose demand under it is `demand`
   * (`LevelTableRead.demandWith`). It shares the facts of this level.
   */
  replacedBy(demand: LevelDemand, replaced: ReplacedExpressions): RollupLevel {
    return new RollupLevel(this.#facts, demand, replaced);
  }

  get dialect(): QueryDialect {
    return this.#facts.parts.dialect;
  }

  get build(): QueryBuilder {
    return this.#facts.parts.build;
  }

  /** The view spec of the level, whose scalars and hidden names are the bindings above the table. */
  get spec(): ViewSpec {
    return this.#facts.parts.spec;
  }

  /** The filters of the level's shape that apply to the table, with the names each reads. */
  get filters(): readonly { filter: LevelFilter; names: ReadonlySet<string> | undefined }[] {
    return this.#facts.filters;
  }

  /**
   * The structural keys of the conjuncts every row the level reads holds:
   * those of its view table's predicate keyed with the route's values, of
   * the select's `WHERE`, including the conjuncts a replaced form drops, and
   * of the level's filters.
   */
  get whereKeys(): ReadonlySet<string> {
    if (this.#whereKeys === undefined) {
      const keys = new Set<string>();
      for (const conjunct of this.table.where) {
        keys.add(conjunct.key);
      }
      for (const filter of this.demand.filters) {
        keys.add(filter.read.structuralKey);
      }
      for (const key of this.replaced?.satisfied ?? NO_KEYS) {
        keys.add(key);
      }
      for (const { filter } of this.filters) {
        keys.add(NodeRead.of(filter.predicate).structuralKey);
        const disjuncts = splitFilter(filter.predicate, this.dialect);
        if (disjuncts.length === 1) {
          for (const { read } of disjuncts[0]!) {
            keys.add(read.structuralKey);
          }
        }
      }
      this.#whereKeys = keys;
    }
    return this.#whereKeys;
  }

  /**
   * The definition keys of the conjuncts of the level's `WHERE` as written,
   * over the physical columns of its view table, computed on the first read.
   */
  get whereDefinitions(): ReadonlySet<string> {
    return this.#facts.whereDefinitions;
  }

  /**
   * The definition key of the row expression `read` of the level as written,
   * computed once per compile (see `RollupInlinePlanner.definitionKey`).
   */
  definitionKey(read: NodeRead): string | undefined {
    return this.#facts.definitionKey(read);
  }

  /**
   * The expression the `GROUP BY` element `element` groups by: the item of
   * the output alias that the element names, or the element itself.
   */
  grouped(element: DemandedExpression): NodeRead {
    const alias = bareName(element.read);
    const item = alias === undefined ? undefined : this.#facts.aliasItems.get(alias);
    return item === undefined || bareName(item) === alias ? element.read : item;
  }

  /** The item of each output alias of the select, by alias. */
  get aliasItems(): ReadonlyMap<string, NodeRead<QueryExpressionNode>> {
    return this.#facts.aliasItems;
  }

  /**
   * The inline aggregate call `inline` of the demand, which is the `index`th
   * of {@link LevelDemand.inline}, planned over the level's view table on the
   * first read.
   */
  inlineCall(inline: InlineAggregate, index: number): LevelInlineCall {
    return this.#facts.inlineCall(inline, index);
  }

  /** The output aliases of the select. */
  get aliases(): ReadonlySet<string> {
    return this.#facts.aliases;
  }

  /**
   * The scan narrowing the compile of the level over its declared table
   * applies (see `reachedScopeUnion`): the union of the scopes of the
   * aggregates the level reaches, which decides which groups a folding level
   * returns. `undefined` for a level that does not fold or does not narrow.
   * The names narrowing reads follow the compile's reach of the level: the
   * names the level reads, the table's predicate, and the references of
   * each, with the body each aggregate promotes for the level.
   */
  get narrowing(): { node: QueryExpressionNode | undefined } | { refused: string } {
    if (this.#narrowing === null) {
      this.#narrowing = this.#computeNarrowing();
    }
    return this.#narrowing;
  }

  #computeNarrowing(): { node: QueryExpressionNode | undefined } | { refused: string } {
    const { demand, read } = this;
    if (!demand.foldsRows || demand.aggregates.size === 0) {
      return NO_NARROWING;
    }
    const { table, select } = read;
    const { dialect, spec, unnarrowable } = this.#facts.parts;
    if (read.referencesOutsideFrom) {
      return NO_NARROWING;
    }
    const own = userAggregateFilters(select, table, spec, dialect);
    if (own === undefined) {
      return NO_NARROWING;
    }
    // The names the compile's reach keeps that narrowing reads: the aggregates and row
    // scalars the level reads and their references, with the body each aggregate promotes.
    const bodyOf = aggregateBodies(select, table, spec, dialect);
    const keep = new Set<string>();
    const pending = [
      ...demand.aggregates,
      ...demand.rows,
      ...((table.where === undefined ? undefined : levelNames(table.where, dialect.context)) ?? []),
    ];
    for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
      if (keep.has(name)) {
        continue;
      }
      keep.add(name);
      const aggregate = table.aggregates.get(name);
      const references =
        aggregate === undefined
          ? table.scalars.get(name)?.references
          : bodyOf(aggregate) === aggregate.body
            ? aggregate.references
            : aggregate.wholePartitions!.references;
      if (references === undefined) {
        if (aggregate === undefined && !table.scalars.has(name)) {
          continue;
        }
        return { refused: `the scalar ${name} holds references that cannot be read` };
      }
      for (const reference of references) {
        pending.push(reference);
      }
    }
    return {
      node: reachedScopeUnion(table, unnarrowable, spec, keep, own, true, dialect),
    };
  }
}

const NO_KEYS: ReadonlySet<string> = new Set();

const NO_NARROWING: { node: QueryExpressionNode | undefined } = { node: undefined };

const NO_CONSTANTS: ReadonlyMap<string, QueryExpressionNode> = new Map();

const NO_INLINE_READS: { reads: readonly RollupInlineRead[] } = { reads: [] };

/**
 * The stored column of each planned column of `states` in the rollup that
 * `plan` plans, or `undefined` when it does not store one of them.
 */
function storedColumns(
  plan: RollupOfferPlan,
  states: readonly RollupInlineState[],
): ReadonlyMap<string, string> | undefined {
  const renames = new Map<string, string>();
  for (const state of states) {
    const stored = plan.storedState(state.key);
    if (stored === undefined) {
      return undefined;
    }
    renames.set(state.column, stored);
  }
  return renames;
}

/** Whether a grouping element is a grouping-sets construct. */
function isGroupingSets(read: NodeRead): boolean {
  return read.is('grouping_sets') || read.is('rollup') || read.is('cube');
}

/**
 * Whether the declared names of `declaration` could answer `level`: each name
 * the level reads outside an aggregate is a declared dimension or the time
 * bucket, and each aggregate name is one the offer could serve
 * (`RollupOffer.serves`). A name that fails passes when a replaced form of
 * the level could answer it: the declaration lists a dimension that stores
 * an expression or a `where`, and a `WHERE` conjunct or a `GROUP BY` element
 * that reads the name has a definition key that the planned offer indexes
 * ({@link RollupOfferPlan.dimensionDefinedAs}, {@link RollupOfferPlan.storesWhere}).
 * The check allocates nothing for a declaration whose names fail otherwise;
 * the level keys each such expression once per compile. {@link matchRollup}
 * gives the refusal of a declaration that cannot answer.
 */
export function answersByName(
  level: RollupLevel,
  declaration: InstalledRollupDeclaration,
): boolean {
  const { offer } = declaration.reachable;
  const { demand } = level;
  let replacing = false;
  for (const name of demand.rows) {
    if (answersName(level, declaration, name)) {
      continue;
    }
    if (!readByFilterOrGrouping(demand, name)) {
      return false;
    }
    replacing = true;
  }
  for (const name of demand.aggregates) {
    if (!offer.serves(name)) {
      return false;
    }
  }
  if (!replacing) {
    return true;
  }
  if (!storesDefinitions(offer)) {
    return false;
  }
  const plan = offer.planned;
  for (const name of demand.rows) {
    if (!answersName(level, declaration, name) && !keyedByOffer(level, plan, name)) {
      return false;
    }
  }
  return true;
}

/**
 * Whether a `WHERE` conjunct or a `GROUP BY` element of `level` that reads
 * `name` has the definition key of a dimension or a stored conjunct of `plan`.
 */
function keyedByOffer(level: RollupLevel, plan: RollupOfferPlan, name: string): boolean {
  const { demand } = level;
  for (const filter of demand.filters) {
    if (filter.rows.has(name) && indexes(plan, level.definitionKey(filter.read))) {
      return true;
    }
  }
  for (const element of demand.grouping) {
    if (
      element.rows.has(name) &&
      !isGroupingSets(element.read) &&
      !element.read.is('literal') &&
      indexes(plan, level.definitionKey(level.grouped(element)))
    ) {
      return true;
    }
  }
  return false;
}

/** Whether `key` is the definition key of a dimension or a stored conjunct of `plan`. */
function indexes(plan: RollupOfferPlan, key: string | undefined): boolean {
  return key !== undefined && (plan.storesWhere(key) || plan.dimensionDefinedAs(key) !== undefined);
}

/**
 * Whether the declared names of `declaration` answer the name `name` that
 * `level` reads outside an aggregate: a name {@link dimensionAnswers}, or a
 * name that a conjunct every stored row holds reads.
 */
function answersName(
  level: RollupLevel,
  declaration: InstalledRollupDeclaration,
  name: string,
): boolean {
  return (
    dimensionAnswers(level, declaration.reachable.offer, name) ||
    readInStoredConjunct(level, declaration, name)
  );
}

/** Whether `name` is a dimension or derived scalar of `offer`, or the time bucket of `level`. */
function dimensionAnswers(level: RollupLevel, offer: RollupOffer, name: string): boolean {
  return (
    offer.dimensions.has(name) ||
    offer.derived.has(name) ||
    (name === TIME_BUCKET && level.shape.bucketUnit !== undefined)
  );
}

/** Whether a `WHERE` conjunct or a `GROUP BY` element other than a grouping-sets construct reads `name`. */
function readByFilterOrGrouping(demand: LevelDemand, name: string): boolean {
  for (const filter of demand.filters) {
    if (filter.rows.has(name)) {
      return true;
    }
  }
  for (const element of demand.grouping) {
    if (element.rows.has(name) && !isGroupingSets(element.read)) {
      return true;
    }
  }
  return false;
}

/**
 * Whether the names part of `offer` lists what its planned part keys by
 * definition: a dimension under `as`, a dimension listed by the name of an
 * expression scalar, or a `where`. Allocates nothing.
 */
function storesDefinitions(offer: RollupOffer): boolean {
  if (offer.where.length > 0) {
    return true;
  }
  for (const dimension of offer.dimensions.values()) {
    if (dimension.origin === 'as' || dimension.scalar instanceof ViewExpressionScalarNode) {
      return true;
    }
  }
  return false;
}

/**
 * The row expressions that `level`, the level as written, reads by the names
 * of dimensions of `declaration`, and the `WHERE` conjuncts every row it
 * stores holds, compared by definition key; `undefined` when no expression
 * matches. Only an expression that its names do not answer is keyed: each
 * `WHERE` conjunct and `GROUP BY` element, other than a grouping-sets
 * construct or a position, that reads a name no dimension, derived scalar
 * or time bucket answers, and that reads no output alias of the level; for
 * an element that names an output alias, the alias's item. A
 * conjunct whose key is a stored conjunct's is satisfied; a conjunct or
 * element whose key is the definition of a dimension that stores an
 * expression reads that dimension.
 *
 * A dimension name that the level binds above the table, or that names an
 * output column whose item does not read as that dimension, refuses: the
 * inserted identifier would resolve to the binding or the alias.
 */
function replacement(
  level: RollupLevel,
  declaration: InstalledRollupDeclaration,
): ReplacedExpressions | { refusal: RollupMatchRefusal } | undefined {
  const { offer } = declaration.reachable;
  if (!answersByName(level, declaration) || !storesDefinitions(offer)) {
    return undefined;
  }
  const plan = offer.planned;
  if (!plan.keysDefinitions) {
    return undefined;
  }
  const { demand, dialect } = level;
  const { aliases } = level;
  const unanswered = (read: NodeRead, rows: ReadonlySet<string>): boolean => {
    for (const name of rows) {
      if (!dimensionAnswers(level, offer, name)) {
        const names = levelNames(read.wrapped(), dialect.context);
        return names !== undefined && ![...names].some((other) => aliases.has(other));
      }
    }
    return false;
  };
  let rows: Map<string, string> | undefined;
  let satisfied: Set<string> | undefined;
  for (const filter of demand.filters) {
    if (!unanswered(filter.read, filter.rows)) {
      continue;
    }
    const key = level.definitionKey(filter.read);
    if (key === undefined) {
      continue;
    }
    if (plan.storesWhere(key)) {
      (satisfied ??= new Set()).add(filter.read.structuralKey);
      continue;
    }
    const name = plan.dimensionDefinedAs(key);
    if (name !== undefined) {
      (rows ??= new Map()).set(filter.read.structuralKey, name);
    }
  }
  for (const element of demand.grouping) {
    if (isGroupingSets(element.read) || element.read.is('literal')) {
      continue;
    }
    const read = level.grouped(element);
    if (!unanswered(read, element.rows)) {
      continue;
    }
    const key = level.definitionKey(read);
    const name = key === undefined ? undefined : plan.dimensionDefinedAs(key);
    if (name !== undefined) {
      (rows ??= new Map()).set(read.structuralKey, name);
    }
  }
  if (rows === undefined && satisfied === undefined) {
    return undefined;
  }
  if (rows !== undefined) {
    const refusal = unboundNames(level, rows, offer.ref);
    if (refusal !== undefined) {
      return { refusal };
    }
  }
  return { rows: rows ?? NO_ROWS, satisfied: satisfied ?? NO_KEYS };
}

const NO_ROWS: ReadonlyMap<string, string> = new Map();

/**
 * Refuses a dimension name of `rows` that the level binds above its table,
 * or that is an output alias of the level whose item is neither that name
 * nor an expression `rows` maps to it.
 */
function unboundNames(
  level: RollupLevel,
  rows: ReadonlyMap<string, string>,
  ref: string,
): RollupMatchRefusal | undefined {
  const { spec, aliases } = level;
  for (const name of new Set(rows.values())) {
    if (spec.scalars.has(name) || spec.hidden.has(name)) {
      return new RollupMatchRefusal(
        'dimension',
        () =>
          `the level binds ${name} above the view table, so the level cannot read the dimension ${name} of ${ref} by that name`,
      );
    }
    if (!aliases.has(name)) {
      continue;
    }
    const item = level.aliasItems.get(name);
    const readsAs =
      item !== undefined && (rows.get(item.structuralKey) === name || bareName(item) === name);
    if (!readsAs) {
      return new RollupMatchRefusal(
        'output_name',
        () =>
          `the output column ${name} has the name of the dimension of ${ref} that the level reads in place of an expression`,
      );
    }
  }
  return undefined;
}

/** Whether a conjunct of the level's `WHERE` that every row the rollup stores holds reads `name`. */
function readInStoredConjunct(
  level: RollupLevel,
  declaration: InstalledRollupDeclaration,
  name: string,
): boolean {
  const { storedKeys } = declaration.reachable;
  for (const filter of level.demand.filters) {
    if (filter.rows.has(name) && storedKeys.has(filter.read.structuralKey)) {
      return true;
    }
  }
  return false;
}

/**
 * A conjunct of the level's `WHERE` that every row the rollup stores holds:
 * a bare name `n`, `NOT n`, or `n = <literal>`. Each stored row holds `n`
 * with the value `true`, `false` or the literal, so the read gives the target a scalar of that
 * value and the conjunct holds for every row of the read.
 */
type StoredConjunct = { readonly name: string; readonly value: QueryExpressionNode };

/** The name `read` spells when it is an unqualified identifier. */
function bareName(read: NodeRead): string | undefined {
  if (!read.is('identifier')) {
    return undefined;
  }
  const path = read.node.body;
  return typeof path === 'string' ? path : path.length === 1 ? path[0] : undefined;
}

/** The {@link StoredConjunct} of `read`, or `undefined` for a conjunct of another form. */
function storedConjunct(
  read: NodeRead<QueryExpressionNode>,
  build: QueryBuilder,
): StoredConjunct | undefined {
  const node = read.view();
  const nameOf = bareName;
  const bare = nameOf(node);
  if (bare !== undefined) {
    return { name: bare, value: build.bool(true) };
  }
  if (node.is('unary') && 'not' in node.node.body.operator) {
    const negated = nameOf(node.field('expression'));
    if (negated !== undefined) {
      return { name: negated, value: build.bool(false) };
    }
  }
  if (node.is('binary') && 'equal' in node.node.body.operator) {
    const left = node.field('left');
    const right = node.field('right');
    const leftName = nameOf(left);
    if (leftName !== undefined && right.view().is('literal')) {
      return { name: leftName, value: right.wrapped() };
    }
    const rightName = nameOf(right);
    if (rightName !== undefined && left.view().is('literal')) {
      return { name: rightName, value: left.wrapped() };
    }
  }
  return undefined;
}

/**
 * Matches `level` with the rollups of `declaration` by name: the level
 * folds rows, its view table buckets the timestamp the rollup buckets, each
 * name it reads outside an aggregate is a stored dimension or the time
 * bucket, each aggregate name is a measure the rollup stores or serves, each
 * name resolves to the same scalar node in the level's view table as in the
 * declaration's source table, the conjuncts the level's table adds over the
 * source table and the level's filters read only dimensions, and each
 * conjunct the rollup stores rows by is a conjunct of the level. The planned
 * part then decides the measure reads and their series requirements, the
 * rows a folding level returns, the output names, and which installed
 * variants the level can read. The match does not depend on the window, on
 * the time of the read or on a variant.
 */
export function matchRollup(
  level: RollupLevel,
  declaration: InstalledRollupDeclaration,
): RollupMatchResult {
  nodeAccounting?.engine?.recordRollupWork('matches');
  const match = new LevelMatch(level, declaration);
  const result = match.run();
  if ('match' in result || !match.replaceable || level.replaced !== null) {
    return result;
  }
  // A level whose names fail reads the dimensions and stored conjuncts its expressions define.
  const replaced = replacement(level, declaration);
  if (replaced === undefined) {
    return result;
  }
  if ('refusal' in replaced) {
    return replaced;
  }
  const demanded = level.read.demandWith(replaced);
  if ('refusal' in demanded) {
    return result;
  }
  nodeAccounting?.engine?.recordRollupWork('matches');
  return new LevelMatch(level.replacedBy(demanded.demand, replaced), declaration).run();
}

/** One match of {@link matchRollup}. */
class LevelMatch {
  readonly #level: RollupLevel;
  readonly #declaration: InstalledRollupDeclaration;
  readonly #ref: string;
  readonly #relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>;
  /** The lowered scalars of the declaration's source table. */
  readonly #source: ReadonlyMap<string, ViewExpressionScalarNode>;
  /** The declared scalars of the source table, and of its relation bound to the host route. */
  readonly #declared: ReadonlyMap<string, ViewScalarNode>;
  readonly #bound: ReadonlyMap<string, ViewScalarNode>;
  readonly #dimensions: string[] = [];
  readonly #dimensionSet = new Set<string>();
  readonly #same = new Map<string, boolean>();
  /** The derived scalars the level and its conjuncts read, with their bodies; see {@link #onTarget}. */
  #derived: Map<string, { body: QueryExpressionNode }> | undefined;
  /** See {@link RollupMatch.constants}. */
  #constants: ReadonlyMap<string, QueryExpressionNode> = NO_CONSTANTS;
  /**
   * Whether the refusal of {@link run} is one a replaced form of the level
   * may avoid: a name outside aggregates that no dimension answers, or a
   * stored conjunct the level does not hold.
   */
  replaceable = false;

  constructor(level: RollupLevel, declaration: InstalledRollupDeclaration) {
    this.#level = level;
    this.#declaration = declaration;
    const { resource } = declaration.reachable;
    this.#ref = resource.ref;
    this.#relation = level.table.relation;
    this.#source = resource.viewRelation.lower();
    this.#declared = resource.viewRelation.scalars;
    this.#bound = resource.table.table.scalars;
  }

  run(): RollupMatchResult {
    const level = this.#level;
    const { demand } = level;
    const ref = this.#ref;
    if (!demand.foldsRows && demand.aggregates.size === 0 && demand.inline.size === 0) {
      return refused(
        'ungrouped',
        () => 'the level reads rows without grouping or aggregating them',
      );
    }
    if (this.#relation.relation !== undefined) {
      return refused(
        'not_alone',
        () =>
          `the view table ${level.read.alias} reads a tagged from, whose raw rows a rollup read does not read`,
      );
    }
    const timestamp = this.#timestamp();
    if (timestamp !== undefined) {
      return { refusal: timestamp };
    }
    const rows = this.#rows();
    if (rows !== undefined) {
      this.replaceable = true;
      return { refusal: rows };
    }
    const added: TableConjunct[] = [];
    // Every stored row holds a conjunct of the source table and of the declaration's `where`.
    const stored = new Set([
      ...this.#declaration.reachable.sourceWhere.map(({ key }) => key),
      ...this.#declaration.reachable.offer.where.map(({ node }) => NodeRead.of(node).structuralKey),
    ]);
    for (const conjunct of level.table.where) {
      if (stored.has(conjunct.key)) {
        continue;
      }
      // A conjunct of a measure's filter reads the column or the dimensions that store it.
      const condition = this.#declaration.reachable.offer.planned.storedCondition(
        NodeRead.of(conjunct.node).structuralKey,
      );
      if (condition !== undefined) {
        const mapped = this.#condition(condition, () => level.dialect.render(conjunct.node).sql);
        if ('refusal' in mapped) {
          return mapped;
        }
        added.push({ ...conjunct, node: mapped.node, names: mapped.names });
        continue;
      }
      const unstored = this.#dimensionsOf(
        conjunct.names,
        () => level.dialect.render(conjunct.node).sql,
      );
      if (unstored !== undefined) {
        return { refusal: unstored };
      }
      added.push(conjunct);
    }
    for (const { filter, names } of level.filters) {
      const unstored = this.#dimensionsOf(names, () => level.dialect.render(filter.predicate).sql);
      if (unstored !== undefined) {
        return { refusal: unstored };
      }
    }
    const refusal = this.#aggregates() ?? this.#groupingKeys();
    if (refusal !== undefined) {
      return { refusal };
    }
    const unheld = this.#stored();
    if (unheld !== undefined) {
      this.replaceable = true;
      return { refusal: unheld };
    }
    const plan = this.#declaration.reachable.offer.planned;
    if (plan.relation === undefined) {
      return refused('unreadable', () => {
        const reasons = plan.variants.flatMap((variant) =>
          'refused' in variant ? variant.refused : [],
        );
        return `installation refuses every variant of ${ref}: ${reasons.join('; ')}`;
      });
    }
    const measures = [...demand.aggregates];
    let requires: RollupReadRequirement['within'] = null;
    const nonNullable = new Set<string>();
    for (const name of measures) {
      const measure = plan.measures.get(name);
      if (measure === undefined) {
        return refused('measure', () => `${ref} stores no measure ${name}`);
      }
      if ('refused' in measure) {
        return refused('measure', () => measure.refused);
      }
      const { within } = measure.read.requires;
      requires = within === 'series' || requires === 'series' ? 'series' : (within ?? requires);
      for (const column of measure.read.requires.nonNullable) {
        nonNullable.add(column);
      }
    }
    const inline = this.#inlineReads(plan);
    if ('refusal' in inline) {
      return inline;
    }
    for (const read of inline.reads) {
      const { planned } = read.call;
      if ('plan' in planned) {
        const { within } = planned.plan.requires;
        requires = within === 'series' || requires === 'series' ? 'series' : (within ?? requires);
        for (const column of planned.plan.requires.nonNullable) {
          nonNullable.add(read.renames.get(column) ?? column);
        }
      }
    }
    const within =
      requires === null
        ? undefined
        : this.#within(plan, requires, added, measures[0] ?? `\`${inline.reads[0]!.call.sql}\``);
    if (within !== undefined) {
      return { refusal: within };
    }
    const outputs = this.#outputNames(plan, measures, inline.reads);
    if (outputs !== undefined) {
      return { refusal: outputs };
    }
    const narrowed = this.#narrowing(plan);
    if ('refusal' in narrowed) {
      return narrowed;
    }
    const where: QueryExpressionNode[] = [];
    for (const [node, names] of [
      ...added.map(({ node, names }) => [node, names] as const),
      ...level.filters.map(({ filter, names }) => [filter.predicate, names] as const),
    ]) {
      const applied = this.#onTarget(node, names);
      if ('refusal' in applied) {
        return applied;
      }
      where.push(applied.node);
    }
    if (narrowed.node !== undefined) {
      where.push(narrowed.node);
    }
    const { joined, unjoined } = this.#declaration.variants;
    const skipped: SkippedRollup[] = unjoined.map((installed) => ({
      installed,
      refusal: new RollupMatchRefusal(
        'unreadable',
        () => `rollup ${installed.name} was installed from another definition of ${ref}`,
      ),
    }));
    const candidates: JoinedRollupVariant[] = [];
    for (const entry of joined) {
      const nullable = [...nonNullable].filter((column) =>
        entry.installed.nullableColumns.has(column),
      );
      if (nullable.length > 0) {
        skipped.push({
          installed: entry.installed,
          refusal: new RollupMatchRefusal(
            'measure',
            () =>
              `rollup ${entry.installed.name} stores NULL in ${nullable.join(', ')}, which breaks the sample chain of a cumulative counter`,
          ),
        });
        continue;
      }
      candidates.push(entry);
    }
    return {
      match: new RollupMatch({
        declaration: this.#declaration,
        plan,
        dimensions: this.#dimensions,
        measures,
        where,
        candidates,
        skipped,
        constants: this.#constants,
        inline: inline.reads,
        replaced: level.replaced,
      }),
    };
  }

  /**
   * The reads of the level's inline aggregate calls from the target, or the
   * refusal of the first call the rollup cannot answer: a call that reads a
   * name bound above the table, reads a name that the level's view table
   * defines otherwise than the declaration's source table, has no state a
   * rollup can store, or reads a state the rollup does not store. The names
   * a call reads need no dimension, because the stored states aggregate them.
   *
   * A conditional call whose own states the rollup does not store reads the
   * states of its form without the condition, such as `count()` for
   * `countIf(Status = 'failed')`, and each merge of the read reads only the
   * stored rows that hold the condition. Each stored row holds one value of
   * every dimension and derived scalar, so it holds the condition for every
   * source row it aggregates or for none, and the filtered merge aggregates
   * the source rows that hold the condition. The condition may read only
   * dimensions and derived scalars, which join the dimensions the read reads.
   */
  #inlineReads(
    plan: RollupOfferPlan,
  ): { reads: readonly RollupInlineRead[] } | { refusal: RollupMatchRefusal } {
    const level = this.#level;
    const { inline } = level.demand;
    if (inline.size === 0) {
      return NO_INLINE_READS;
    }
    const ref = this.#ref;
    const reads: RollupInlineRead[] = [];
    let index = 0;
    for (const aggregate of inline.values()) {
      const call = level.inlineCall(aggregate, index);
      index++;
      const [binding] = aggregate.bindings;
      if (binding !== undefined) {
        return refused(
          'measure',
          () => `\`${call.sql}\` reads ${binding}, a name bound above the view table`,
        );
      }
      for (const row of aggregate.rows) {
        if (!this.#sameName(row)) {
          return refused(
            'measure',
            () =>
              `\`${call.sql}\` reads ${row}, which the level's view table defines otherwise than ${ref}`,
          );
        }
      }
      const { planned } = call;
      if ('refused' in planned) {
        return refused('measure', () => planned.refused);
      }
      const renames = storedColumns(plan, planned.plan.states);
      if (renames !== undefined) {
        reads.push({ call, reader: planned.plan, renames });
        continue;
      }
      const { unfiltered } = planned.plan;
      if (unfiltered === null) {
        return refused('measure', () => `${ref} stores no state that \`${call.sql}\` reads`);
      }
      if ('refused' in unfiltered) {
        return refused(
          'measure',
          () => `${ref} stores no state that \`${call.sql}\` reads, and ${unfiltered.refused}`,
        );
      }
      const plain = storedColumns(plan, unfiltered.states);
      if (plain === undefined) {
        return refused(
          'measure',
          () => `${ref} stores no state that \`${call.sql}\` reads, with or without its condition`,
        );
      }
      for (const name of unfiltered.names) {
        const refusal = this.#dimension(name);
        if (refusal !== undefined) {
          return refused(
            'measure',
            () =>
              `${ref} stores no state that \`${call.sql}\` reads, and its stored rows cannot hold the condition ${unfiltered.condition}: ${refusal.reason}`,
          );
        }
      }
      reads.push({ call, reader: unfiltered, renames: plain });
    }
    return { reads };
  }

  /** Refuses a level whose view table buckets no timestamp, or another one than the source table. */
  #timestamp(): RollupMatchRefusal | undefined {
    const level = this.#relation.timestamp;
    const source = this.#declaration.reachable.resource.viewRelation.timestamp;
    if (level === undefined || source === undefined) {
      return new RollupMatchRefusal('timestamp', () => 'the view table declares no timestamp');
    }
    if (level === source) {
      return undefined;
    }
    const { context } = this.#level.dialect;
    const key = (node: QueryExpressionNode) =>
      NodeRead.of(QueryNodeBase.parseThrough(node, context)).structuralKey;
    return key(level) === key(source)
      ? undefined
      : new RollupMatchRefusal(
          'timestamp',
          () => `the view table's timestamp is not the timestamp ${this.#ref} buckets by`,
        );
  }

  /** Refuses the first name the level reads outside an aggregate that no dimension answers. */
  #rows(): RollupMatchRefusal | undefined {
    const { demand } = this.#level;
    const { storedKeys } = this.#declaration.reachable;
    // A name that only stored conjuncts read needs no dimension: every stored row holds it.
    let stored: Map<string, QueryExpressionNode> | undefined;
    let elsewhere: Set<string> | undefined;
    for (const filter of demand.filters) {
      const conjunct = storedKeys.has(filter.read.structuralKey)
        ? storedConjunct(filter.read as NodeRead<QueryExpressionNode>, this.#level.build)
        : undefined;
      if (conjunct === undefined || !this.#sameName(conjunct.name)) {
        for (const name of filter.rows) {
          (elsewhere ??= new Set()).add(name);
        }
        continue;
      }
      (stored ??= new Map()).set(conjunct.name, conjunct.value);
    }
    for (const name of demand.rows) {
      if (stored?.has(name) === true && !this.#readElsewhere(name, elsewhere)) {
        continue;
      }
      stored?.delete(name);
      const refusal = this.#dimension(name);
      if (refusal !== undefined) {
        return refusal;
      }
    }
    if (stored !== undefined) {
      this.#constants = stored;
    }
    return undefined;
  }

  /** Whether a clause other than a stored conjunct reads `name`. */
  #readElsewhere(name: string, filters: ReadonlySet<string> | undefined): boolean {
    const { demand } = this.#level;
    return (
      filters?.has(name) === true ||
      demand.other.has(name) ||
      demand.grouping.some((element) => element.rows.has(name))
    );
  }

  /**
   * Refuses `name` unless the level reads it as a dimension of the offer with
   * the source table's definition, or as the time bucket. Adds a dimension
   * to the dimensions the read reads.
   */
  #dimension(name: string): RollupMatchRefusal | undefined {
    if (name === TIME_BUCKET && this.#level.shape.bucketUnit !== undefined) {
      return undefined;
    }
    if (name === TIMESTAMP) {
      return new RollupMatchRefusal(
        'dimension',
        () =>
          `the level reads ${TIMESTAMP}, the timestamp of each row, which a rollup stores per bucket`,
      );
    }
    if (this.#dimensionSet.has(name)) {
      return undefined;
    }
    const offer = this.#declaration.reachable.offer;
    if (!offer.dimensions.has(name)) {
      return offer.derived.has(name)
        ? this.#derivedDimension(name)
        : new RollupMatchRefusal('dimension', () => `${this.#ref} stores no dimension ${name}`);
    }
    if (!this.#sameName(name) && !this.#sameStructure(name, offer.dimensions.get(name)!.scalar)) {
      return new RollupMatchRefusal(
        'dimension',
        () =>
          `the dimension ${name} of ${this.#ref} stores another definition than the level reads`,
      );
    }
    this.#dimensionSet.add(name);
    this.#dimensions.push(name);
    return undefined;
  }

  /**
   * Whether the level's view table defines `name` with an expression of the
   * same structure as `stored`, the scalar a dimension stores, and each name
   * that expression reads resolves as {@link #sameName} requires. A table
   * that defines a dimension's expression under its own scalar node, such as
   * a table derived from the source table, then reads the stored value.
   */
  #sameStructure(name: string, stored: ViewScalarNode | null): boolean {
    const scalar = this.#relation.scalars.get(name);
    if (
      !(scalar instanceof ViewExpressionScalarNode) ||
      !(stored instanceof ViewExpressionScalarNode) ||
      scalar.holdsPlaceholder ||
      stored.holdsPlaceholder ||
      NodeRead.of(scalar.expression).structuralKey !== NodeRead.of(stored.expression).structuralKey
    ) {
      return false;
    }
    const references = this.#level.read.table.scalars.get(name)?.references;
    if (references === undefined) {
      return false;
    }
    for (const reference of references) {
      if (reference === name || !this.#sameName(reference)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Refuses the derived scalar `name` (`RollupOffer.derived`) unless the
   * target defines it and the level reads it with the source table's
   * definition. Adds the dimensions its definition reads to the dimensions
   * the read reads.
   */
  #derivedDimension(name: string): RollupMatchRefusal | undefined {
    const derived = this.#declaration.reachable.offer.planned.derived.get(name)!;
    if ('refused' in derived) {
      return new RollupMatchRefusal('dimension', () => derived.refused);
    }
    if (!this.#sameName(name)) {
      return new RollupMatchRefusal(
        'dimension',
        () =>
          `the scalar ${name}, which ${this.#ref} derives from its dimensions, has another definition than the level reads`,
      );
    }
    for (const read of derived.reads) {
      const refusal = this.#dimension(read);
      if (refusal !== undefined) {
        return refusal;
      }
    }
    this.#dimensionSet.add(name);
    (this.#derived ??= new Map()).set(name, { body: derived.body });
    return undefined;
  }

  /**
   * `node`, which reads `names`, as a conjunct over the target's columns:
   * each derived scalar it reads replaced by its body. The read applies the
   * conjunct to the target and to the raw rows of the edges, which hold the
   * dimension columns but no derived scalar. Refuses a conjunct whose
   * expansion is refused, such as one that holds a subquery. The expansion
   * rebuilds each changed node with `withBody`, which reads the process table
   * and stores no node, so a compile interns nothing new here.
   */
  #onTarget(
    node: QueryExpressionNode,
    names: ReadonlySet<string> | undefined,
  ): { node: QueryExpressionNode } | { refusal: RollupMatchRefusal } {
    const derived = this.#derived;
    if (
      derived === undefined ||
      names === undefined ||
      ![...names].some((name) => derived.has(name))
    ) {
      return { node };
    }
    const { dialect, build } = this.#level;
    const expanded = new DefinitionExpander(derived, dialect, {
      parameters: 'keep',
      build,
    }).expand(node);
    if ('refused' in expanded) {
      return refused(
        'rollup_filter',
        () =>
          `the rollup read cannot apply ${dialect.render(node).sql} to the target: ${expanded.refused}`,
      );
    }
    return { node: expanded.expression };
  }

  /**
   * The conjunct over the target that holds where the measure filter
   * condition `condition`, described by `describe`, holds: its filter column,
   * or the expression of the dimensions that compute it.
   */
  #condition(
    condition: RollupStoredCondition,
    describe: () => string,
  ): { node: QueryExpressionNode; names: ReadonlySet<string> } | { refusal: RollupMatchRefusal } {
    const { build } = this.#level;
    if ('column' in condition) {
      return { node: build.ident(condition.column), names: new Set([condition.column]) };
    }
    const { expression, names } = condition.computed;
    const unstored = this.#dimensionsOf(names, describe);
    return unstored === undefined ? { node: expression, names } : { refusal: unstored };
  }

  /** Refuses names of a conjunct, described by `describe`, that are not all dimensions. */
  #dimensionsOf(
    names: ReadonlySet<string> | undefined,
    describe: () => string,
  ): RollupMatchRefusal | undefined {
    if (names === undefined) {
      return new RollupMatchRefusal(
        'rollup_filter',
        () => `the level filters by ${describe()}, which holds text the rollup cannot read`,
      );
    }
    for (const name of names) {
      const refusal = this.#dimension(name);
      if (refusal !== undefined) {
        // A filter over a physical column that a dimension reads is an expression that the
        // dimension can define, which matching inline expressions would route.
        const code = this.#definesColumn(name) ? 'inline_expression' : 'rollup_filter';
        return new RollupMatchRefusal(
          code,
          () => `the level filters by ${describe()}: ${refusal.reason}`,
        );
      }
    }
    return undefined;
  }

  /** Whether `name` is a physical column that the definition of a dimension of the offer reads. */
  #definesColumn(name: string): boolean {
    const { table } = this.#level.read;
    if (this.#relation.scalars.has(name)) {
      return false;
    }
    for (const dimension of this.#declaration.reachable.offer.dimensions.keys()) {
      if (table.scalars.get(dimension)?.references?.has(name) === true) {
        return true;
      }
    }
    return false;
  }

  /** Refuses the first aggregate name that the offer does not store or serve, or defines otherwise. */
  #aggregates(): RollupMatchRefusal | undefined {
    const offer = this.#declaration.reachable.offer;
    for (const name of this.#level.demand.aggregates) {
      if (!offer.serves(name)) {
        return new RollupMatchRefusal('measure', () => `${this.#ref} stores no measure ${name}`);
      }
      if (!this.#sameName(name)) {
        return new RollupMatchRefusal(
          'measure',
          () =>
            `the measure ${name} of ${this.#ref} stores another definition than the level reads`,
        );
      }
    }
    return undefined;
  }

  /**
   * Whether `name` and each name its definition references in the level's
   * view table resolve to the same scalar node in the level's view table as
   * in the declaration's source table, or to a physical column in both, and
   * read no value of the host route in the source table.
   */
  #sameName(name: string): boolean {
    const known = this.#same.get(name);
    if (known !== undefined) {
      return known;
    }
    // A cycle reads as the same until a name of it differs.
    this.#same.set(name, true);
    const same = this.#sameDefinition(name);
    this.#same.set(name, same);
    return same;
  }

  #sameDefinition(name: string): boolean {
    if (this.#relation.scalars.get(name) !== this.#source.get(name)) {
      return false;
    }
    if (this.#bound.get(name) !== this.#declared.get(name)) {
      return false;
    }
    const { table } = this.#level.read;
    const spec = table.scalars.get(name) ?? table.aggregates.get(name);
    if (spec === undefined) {
      return true;
    }
    const { references } = spec;
    if (references === undefined) {
      return false;
    }
    for (const reference of references) {
      if (reference !== name && !this.#sameName(reference)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Refuses grouping sets whose keys read a common name: ClickHouse fills a
   * key absent from a set with its default, but may keep a value it shares
   * with a present key, and a rollup stores each key as its own column.
   */
  #groupingKeys(): RollupMatchRefusal | undefined {
    const { grouping } = this.#level.demand;
    if (!grouping.some((element) => isGroupingSets(element.read))) {
      return undefined;
    }
    const { table } = this.#level.read;
    const names = [...new Set(grouping.flatMap((element) => [...element.rows]))];
    const reads = names.map((name) => {
      const read = new Set<string>([name]);
      const pending = [name];
      for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        for (const reference of table.scalars.get(next)?.references ?? []) {
          if (!read.has(reference)) {
            read.add(reference);
            pending.push(reference);
          }
        }
      }
      return read;
    });
    for (let index = 0; index < names.length; index++) {
      for (let other = index + 1; other < names.length; other++) {
        if ([...reads[index]!].some((name) => reads[other]!.has(name))) {
          return new RollupMatchRefusal(
            'grouping_keys',
            () =>
              `the grouping keys ${names[index]} and ${names[other]} read a common name, which ClickHouse fills differently from a rollup column in a set without one of them`,
          );
        }
      }
    }
    return undefined;
  }

  /**
   * Refuses a level that does not hold a conjunct the rollup stores rows by:
   * a conjunct of the declaration's bound source table or of its `where`.
   */
  #stored(): RollupMatchRefusal | undefined {
    const keys = this.#level.whereKeys;
    const { reachable } = this.#declaration;
    for (const conjunct of reachable.sourceWhere) {
      if (!keys.has(conjunct.key) && !this.#holdsByDefinition(conjunct.key)) {
        return this.#keeps(conjunct.node);
      }
    }
    for (const conjunct of reachable.offer.where) {
      const key = NodeRead.of(conjunct.node).structuralKey;
      if (!keys.has(key) && !this.#readsWithin(conjunct.node) && !this.#holdsByDefinition(key)) {
        return this.#keeps(conjunct.node);
      }
    }
    return undefined;
  }

  /**
   * Whether a conjunct of the level's `WHERE` as written has the definition
   * key of the stored conjunct whose structural key is `structural`, such as
   * `StatusCode = 'Error'` for a stored `IsError` defined as that comparison.
   * The level's conjuncts are keyed only on this path, once per compile.
   */
  #holdsByDefinition(structural: string): boolean {
    const key = this.#declaration.reachable.offer.planned.storedWhereDefinition(structural);
    return key !== undefined && this.#level.whereDefinitions.has(key);
  }

  /**
   * Whether every row the level reads holds `node` because of the scopes of
   * its aggregates: each aggregate the level reads reads only rows of a scope
   * that holds `node`, or only such aggregates, and a folding level narrows
   * its scan to rows that hold `node`, so it returns no group without them.
   */
  #readsWithin(node: QueryExpressionNode): boolean {
    const level = this.#level;
    const { dialect, demand } = level;
    const { table } = level.read;
    const visiting = new Set<string>();
    const within = (name: string): boolean => {
      if (visiting.has(name)) {
        return true;
      }
      visiting.add(name);
      const aggregate = table.aggregates.get(name);
      if (aggregate === undefined) {
        return false;
      }
      if (aggregate.scope !== undefined) {
        return aggregate.scope.disjuncts.every((disjunct) =>
          implies(new Set(disjunct.map(({ read }) => read.structuralKey)), node, dialect),
        );
      }
      const references = [...(aggregate.references ?? [])].filter((reference) =>
        table.aggregates.has(reference),
      );
      return references.length > 0 && references.every(within);
    };
    if (
      (demand.aggregates.size === 0 && demand.inline.size === 0) ||
      ![...demand.aggregates].every(within)
    ) {
      return false;
    }
    // A call's filter is the scope the classification gives an aggregate scalar of its body.
    let index = 0;
    for (const aggregate of demand.inline.values()) {
      const scope = level.inlineCall(aggregate, index).scope;
      index++;
      if (scope === undefined || !scope.every((keys) => implies(keys, node, dialect))) {
        return false;
      }
    }
    if (!demand.foldsRows) {
      return true;
    }
    const { narrowing } = level;
    if (!('node' in narrowing) || narrowing.node === undefined) {
      return false;
    }
    return splitFilter(narrowing.node, dialect).every((disjunct) =>
      implies(new Set(disjunct.map(({ read }) => read.structuralKey)), node, dialect),
    );
  }

  #keeps(node: QueryExpressionNode): RollupMatchRefusal {
    const { dialect } = this.#level;
    return new RollupMatchRefusal(
      'rollup_filter',
      () =>
        `${this.#ref} keeps the rows where ${dialect.render(node).sql}; the level does not filter by that condition`,
    );
  }

  /**
   * Refuses a read of a measure that folds the samples of a series when the
   * level groups or filters by a value that changes within a series:
   * `requires` names the dimensions that stay constant within each group of
   * samples.
   */
  #within(
    plan: RollupOfferPlan,
    requires: 'series' | 'epoch',
    added: readonly TableConjunct[],
    measure: string,
  ): RollupMatchRefusal | undefined {
    const constant = (name: string): boolean => plan.constantWithin(name, requires);
    for (const element of this.#level.demand.grouping) {
      if (element.read.is('literal')) {
        return new RollupMatchRefusal(
          'measure',
          () =>
            `${measure} uses positional grouping; group by a named series dimension or the time bucket`,
        );
      }
      for (const name of element.rows) {
        if (name !== TIME_BUCKET && !constant(name)) {
          return new RollupMatchRefusal(
            'measure',
            () =>
              `${measure} groups a series by ${name}, a changing value; stored sample states cannot assign each sample step to that group`,
          );
        }
      }
    }
    const filters: (ReadonlySet<string> | undefined)[] = [
      ...this.#level.demand.filters.map((filter) => filter.rows),
      ...added.map((conjunct) => conjunct.names),
      ...this.#level.filters.map(({ names }) => names),
    ];
    for (const names of filters) {
      if (names === undefined || [...names].some((name) => !constant(name))) {
        return new RollupMatchRefusal(
          'measure',
          () =>
            `${measure} has a filter that can remove samples within a series; stored sample states cannot preserve its predecessor samples`,
        );
      }
    }
    return undefined;
  }

  /**
   * Refuses a read in which an output name of the level is a column or
   * helper scalar that the read of the rollup reads: the database reads a
   * select alias before a column of that name. A read replaces each inline
   * aggregate call by the name of a scalar, so it refuses a level whose
   * select item without an alias reads one, whose output column the
   * database names after the item's text.
   */
  #outputNames(
    plan: RollupOfferPlan,
    measures: readonly string[],
    inline: readonly RollupInlineRead[],
  ): RollupMatchRefusal | undefined {
    const { aliases, demand, dialect } = this.#level;
    const { unaliased } = demand;
    if (unaliased !== null) {
      const read = demand.inline.has(unaliased.structuralKey) ? 'the call' : 'it as a dimension';
      return new RollupMatchRefusal(
        'output_name',
        () =>
          `a select item without an alias reads \`${dialect.render(unaliased.wrapped()).sql}\`, and reading ${read} from ${this.#ref} would change the item's output column name`,
      );
    }
    if (aliases.size === 0) {
      return undefined;
    }
    const read = new Set<string>([plan.bucket]);
    for (const filter of plan.filters) {
      read.add(filter.column);
    }
    for (const name of measures) {
      const measure = plan.measures.get(name)!;
      if ('read' in measure) {
        // A dimension column has the name and value of the source table's column, which the
        // raw read reads as well.
        for (const column of measure.read.columns) {
          if (!plan.dimensions.has(column)) {
            read.add(column);
          }
        }
        for (const scalar of measure.read.scalars) {
          if (!measures.includes(scalar)) {
            read.add(scalar);
          }
        }
      }
    }
    for (const { call, renames } of inline) {
      read.add(call.name);
      for (const column of renames.values()) {
        read.add(column);
      }
    }
    for (const alias of aliases) {
      if (read.has(alias)) {
        return new RollupMatchRefusal(
          'output_name',
          () =>
            `the output column ${alias} has the name of a column the read of ${this.#ref} reads`,
        );
      }
    }
    return undefined;
  }

  /**
   * The conjunct that keeps the target rows whose groups the level returns:
   * for a folding level that narrows its scan, the narrowing over the
   * target's filter and dimension columns; for one that does not narrow, no
   * conjunct, when the level's conjuncts hold the rows the rollup keeps.
   */
  #narrowing(
    plan: RollupOfferPlan,
  ): { node: QueryExpressionNode | undefined } | { refusal: RollupMatchRefusal } {
    const level = this.#level;
    if (!level.demand.foldsRows) {
      return NO_NARROWING;
    }
    const narrowing = level.narrowing;
    if ('refused' in narrowing) {
      return refused('rollup_filter', () => narrowing.refused);
    }
    const kept = plan.keptRows;
    const dialect = level.dialect;
    if (narrowing.node === undefined) {
      const keys = level.whereKeys;
      const missing = kept.find((conjunct) => !implies(keys, conjunct.node, dialect));
      return missing === undefined ? NO_NARROWING : { refusal: this.#keeps(missing.node) };
    }
    const fixed = new Set<string>([
      ...this.#declaration.reachable.sourceWhere.map(({ key }) => key),
      ...this.#declaration.reachable.offer.where.map(({ node }) => NodeRead.of(node).structuralKey),
      ...kept.map(({ node }) => NodeRead.of(node).structuralKey),
    ]);
    const { build } = level;
    let mapped: QueryExpressionNode | undefined;
    for (const disjunct of splitFilter(narrowing.node, dialect)) {
      const keys = new Set(disjunct.map(({ read }) => read.structuralKey));
      const unkept = kept.find((conjunct) => !implies(keys, conjunct.node, dialect));
      if (unkept !== undefined) {
        return { refusal: this.#keeps(unkept.node) };
      }
      let conjunction: QueryExpressionNode | undefined;
      for (const { read, names } of disjunct) {
        const key = read.structuralKey;
        if (fixed.has(key)) {
          continue;
        }
        const condition = plan.storedCondition(key);
        if (condition !== undefined) {
          const stored = this.#condition(condition, () => dialect.render(read.wrapped()).sql);
          if ('refusal' in stored) {
            return stored;
          }
          conjunction = and(build, conjunction, stored.node);
          continue;
        }
        const unstored = this.#dimensionsOf(names, () => dialect.render(read.wrapped()).sql);
        if (unstored !== undefined) {
          return { refusal: unstored };
        }
        const applied = this.#onTarget(read.wrapped(), names);
        if ('refusal' in applied) {
          return applied;
        }
        conjunction = and(build, conjunction, applied.node);
      }
      if (conjunction === undefined) {
        // A disjunct that every stored row holds keeps every row.
        return NO_NARROWING;
      }
      mapped = mapped === undefined ? conjunction : build.binary(mapped, { or: {} }, conjunction);
    }
    return { node: mapped };
  }
}

/** A refusal result of `code`. */
function refused(code: RollupRefusalCode, describe: () => string): { refusal: RollupMatchRefusal } {
  return { refusal: new RollupMatchRefusal(code, describe) };
}

/**
 * Whether rows that hold every conjunct of `keys` hold `node`: `node` is one
 * of them, or each conjunct of one of its disjuncts is.
 */
function implies(
  keys: ReadonlySet<string>,
  node: QueryExpressionNode,
  dialect: QueryDialect,
): boolean {
  if (keys.has(NodeRead.of(node).structuralKey)) {
    return true;
  }
  return splitFilter(node, dialect).some((disjunct) =>
    disjunct.every(({ read }) => keys.has(read.structuralKey)),
  );
}
