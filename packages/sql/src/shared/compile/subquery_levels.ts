import type { QueryDialect } from '../query_dialect.ts';
import type {
  QueryLevelNode,
  QueryNode,
  QueryQueryExpressionNode,
  QueryRelationNode,
  QuerySelectNode,
  QuerySetOperationNode,
  QueryWithEntryNode,
} from '../query_node.ts';
import {
  isLevelNode,
  levelContext,
  levelContextIn,
  q,
  QueryScalarSubqueryNode,
  QueryInNode,
  QueryAliasedRelationNode,
  QueryCSENode,
  QueryCTENode,
} from '../query_node.ts';
import { SELECT_STAR } from '../query_literals.ts';
import { ENTERED_NODE_KINDS, NodeKinds } from '../node_kinds.ts';
import { visitLevel, type LevelVisitor } from '../level_frames.ts';
import { NodeRead } from '../node_read.ts';
import type { QueryNodeVisitor } from '../query_node_visitor.ts';
import type { QueryParser } from '../query_parser.ts';
import { QuerySlotNode } from '../query_slot_node.ts';
import type { NodeContext } from '../node_context.ts';
import { rewriteRead } from '../template_rewrite.ts';
import type { BoundCTE } from './levels.ts';
import { levelChildReads, mapJoinSides, withEntryNamesIn } from './levels.ts';
import type { ExpressionReadRewrite, ExpressionRewriter } from './rewrite_expression.ts';
import { rewriteExpressionIn, rewriteExpressionsIn } from './rewrite_expression.ts';
import type { NameReferences } from './user_query.ts';
import { nameReferences, nameReferencesByLevels, soleFromTable } from './user_query.ts';

/** How {@link mapSubqueryLevels} finds and compiles subqueries. */
export interface SubqueryLevels {
  /** The view's table aliases. */
  tableNames: ReadonlySet<string>;
  dialect: QueryDialect;
  /**
   * Names defined by `WITH` clauses around the level. Keep a subquery in the
   * level when it names one because its CTE body is outside the level.
   */
  enclosing: ReadonlySet<string>;
  /**
   * Whether a level nested in another level can define `table` for itself. A
   * table whose physical table's name is an alias of the view cannot: inside
   * a level that defines that alias, the name reads the alias's definition.
   */
  definable: (table: string) => boolean;
  /**
   * Whether a compiled level may define `name` as a table alias, scalar, row
   * scalar, or aggregate.
   */
  defines: (name: string) => boolean;
  /** Compiles `subquery` as its own level. `bound` contains enclosing `WITH` names. */
  compile: (subquery: QuerySelectNode, bound: ReadonlySet<string>) => QueryLevelNode;
}

/** A relation's mapper and the level frame its join conditions are read in. */
interface RelationScope {
  mapper: SubqueryLevelMapper;
  conditions: NodeContext;
}

/** The parts of a level that {@link SubqueryLevelMapper.select} maps, filled in visit order. */
interface LevelMap {
  readonly mapper: SubqueryLevelMapper;
  entries: QueryWithEntryNode[];
  entriesChanged: boolean;
  from: QueryRelationNode | undefined;
  clauses: Record<string, unknown>;
  clausesChanged: boolean;
  left: QueryQueryExpressionNode | undefined;
  right: QueryQueryExpressionNode | undefined;
}

/**
 * Applies `compile` to each subquery whose `FROM` reads only one
 * definable view table and that names nothing bound around it. This includes
 * subqueries in sources, `WITH` entries, expressions (`IN` and scalar
 * subqueries), and set-operation arms. The search continues through subqueries
 * that read other relations.
 *
 * Keep a subquery in its enclosing level when it qualifies a name with an
 * enclosing `FROM` table or alias, or names an enclosing `WITH` scalar. Also
 * keep it when a CTE it reaches names something the compiled level may define.
 * ClickHouse resolves CTE body names where the CTE is read, so the compiled
 * level could replace an enclosing definition. A name in `options.enclosing`
 * has no available CTE body to inspect. Nested compile levels stay unchanged.
 * The names around a subquery are read from the level frames the walk enters.
 */
export function mapSubqueryLevels(
  level: QueryLevelNode,
  options: SubqueryLevels,
  templates: NodeContext,
): QueryLevelNode {
  // A derived table or a WITH entry can contain a SELECT without a subquery expression.
  if (
    level.kind === 'select' &&
    level.body.with === undefined &&
    (level.body.from === undefined || (level.body.from.kinds & NodeKinds.level) === 0) &&
    (level.kinds & (NodeKinds.subquery | ENTERED_NODE_KINDS)) === 0
  ) {
    return level;
  }
  const mapper = new SubqueryLevelMapper(options);
  const context = templates.withScoping(options.dialect.scoping);
  return level.kind === 'select'
    ? mapper.select(level, context)
    : mapper.setOperation(level, context);
}

class SubqueryLevelMapper {
  readonly #options: SubqueryLevels;
  /**
   * The CTEs the walk has visited, by the CTE node a frame lookup returns,
   * with their mapped bodies and the names those bodies reference. A CTE the
   * walk has not visited yet is read as written.
   */
  readonly #ctes = new Map<QueryNode, ReachableCTE>();
  /** The rewrite that maps the subqueries an expression holds, each read in its environment. */
  readonly #rewrite: ExpressionRewriter = this.#subqueryRewrite();

  constructor(options: SubqueryLevels) {
    this.#options = options;
  }

  /** Maps the subqueries of `node`, which is read in `outer`. */
  select(node: QuerySelectNode, outer: NodeContext): QuerySelectNode {
    const map = this.#levelMap();
    visitLevel(node, SubqueryLevelMapper.#levelParts, map, outer);
    if (!map.entriesChanged && map.from === node.body.from && !map.clausesChanged) {
      return node;
    }
    const { from: _from, with: withClause, context, ...clauses } = node.body;
    return q.uncached.select({
      ...clauses,
      ...map.clauses,
      ...(withClause !== undefined
        ? { with: map.entriesChanged ? { ...withClause, entries: map.entries } : withClause }
        : {}),
      ...(map.from !== undefined ? { from: map.from } : {}),
      ...(context !== undefined ? { context } : {}),
    });
  }

  setOperation(node: QuerySetOperationNode, outer: NodeContext): QuerySetOperationNode {
    const map = this.#levelMap();
    visitLevel(node, SubqueryLevelMapper.#levelParts, map, outer);
    const { left, right, with: withClause } = node.body;
    if (map.left === left && map.right === right && !map.entriesChanged) {
      return node;
    }
    return q.uncached.setOperation({
      ...node.body,
      left: map.left!,
      right: map.right!,
      ...(withClause !== undefined && map.entriesChanged
        ? { with: { ...withClause, entries: map.entries } }
        : {}),
    });
  }

  #levelMap(): LevelMap {
    return {
      mapper: this,
      entries: [],
      entriesChanged: false,
      from: undefined,
      clauses: {},
      clausesChanged: false,
      left: undefined,
      right: undefined,
    };
  }

  /**
   * The parts of a level in visit order. A `WITH` entry reads the level's
   * `FROM` sources as correlatable, as a clause does. Each entry sees the
   * earlier entries after mapping and the later ones as written.
   */
  static readonly #levelParts: LevelVisitor<LevelMap> = {
    withEntry: (entry, map, _sources, clauses) => {
      const mapped = rewriteRead(entry, clauses, (read, context) =>
        map.mapper.#withEntry(read, context),
      );
      if (mapped !== entry) {
        map.entriesChanged = true;
      }
      if (Array.isArray(mapped)) {
        map.entries.push(...(mapped as QueryWithEntryNode[]));
      } else {
        map.entries.push(mapped as QueryWithEntryNode);
      }
    },
    sources: (relation, map, sources, clauses) => {
      map.from = map.mapper.#relation(relation as QueryRelationNode, sources, clauses);
    },
    clause: (clause, value, map, clauses) => {
      const mapped = rewriteExpressionsIn(value, map.mapper.#rewrite, clauses);
      if (mapped !== value) {
        map.clauses[clause] = mapped;
        map.clausesChanged = true;
      }
    },
    arm: (arm, side, map, clauses) => {
      const mapped = map.mapper.#arm(arm as QueryQueryExpressionNode, clauses);
      if (side === 'left') {
        map.left = mapped;
      } else {
        map.right = mapped;
      }
    },
  };

  /** Maps one `WITH` entry, read in `context`, and records a mapped CTE body. */
  #withEntry(entry: QueryNode, context: NodeContext): QueryNode {
    if (entry.kind === 'cse') {
      const body = rewriteExpressionIn(entry.body.body, this.#rewrite, context);
      return body === entry.body.body ? entry : new QueryCSENode({ ...entry.body, body });
    }
    if (entry.kind !== 'cte') {
      return entry;
    }
    const written = entry.body.body;
    // A CTE body that reads as a select or set operation is a query expression.
    const body = isLevelNode(NodeRead.of(written, context).node)
      ? this.#subquery(written as QueryQueryExpressionNode, context)
      : written;
    // The mapped body is bound for the levels that read the CTE, outside these invocations.
    this.#ctes.set(
      entry,
      reachableCTE(
        { body: context.wrap(body), columns: entry.body.columns },
        this.#options.dialect,
      ),
    );
    return body === written ? entry : new QueryCTENode({ ...entry.body, body });
  }

  /**
   * Compiles a matching subquery or searches its nested subqueries. A slot
   * or an invocation reads as the node it stands for (see `rewriteRead`).
   */
  #subquery(node: QueryQueryExpressionNode, context: NodeContext): QueryQueryExpressionNode {
    return rewriteRead(node, context, (read, at) =>
      QuerySlotNode.is(read)
        ? read
        : (read as QueryQueryExpressionNode).visit(SubqueryLevelMapper.#subqueries, this, at),
    ) as QueryQueryExpressionNode;
  }

  /** A nested compile level and a `VALUES` constructor stay unchanged. */
  static readonly #subqueries: QueryNodeVisitor<
    QueryQueryExpressionNode,
    SubqueryLevelMapper,
    QueryQueryExpressionNode
  > = {
    values: (node) => node,
    set_operation: (node, mapper, context) =>
      levelContextIn(node, context) !== undefined ? node : mapper.setOperation(node, context),
    select: (node, mapper, context) => {
      if (levelContextIn(node, context) !== undefined) {
        return node;
      }
      const bound = mapper.#levelNames(node, context);
      return bound === undefined
        ? mapper.select(node, context)
        : mapper.#compile(node, context, bound);
    },
  };

  /**
   * An arm of a set operation. A compiled arm is wrapped in a derived table,
   * because the database applies the `WITH` of a set operation's first arm to
   * its other arms too.
   */
  #arm(arm: QueryQueryExpressionNode, outer: NodeContext): QueryQueryExpressionNode {
    const read = NodeRead.of(arm, outer);
    const context = read.environment;
    if (!read.is('select') || levelContextIn(read.node, context) !== undefined) {
      return this.#subquery(arm, outer);
    }
    const node = read.node;
    const bound = this.#levelNames(node, context);
    const mapped =
      bound === undefined
        ? this.select(node, context)
        : q.uncached.select({
            items: [SELECT_STAR],
            from: this.#compile(node, context, bound),
          });
    // The mapped arm reads in the arm's environment, so it stands in the arm's place inside its invocations.
    return mapped === node ? arm : (context.wrap(mapped) as QueryQueryExpressionNode);
  }

  /**
   * Compiles `node`, read in `context`, as its own level. The compile reads
   * the node inside invocations of the templates it is read in, and returns
   * a level that holds no slot of them. `bound` holds the names bound around it.
   */
  #compile(
    node: QuerySelectNode,
    context: NodeContext,
    bound: ReadonlySet<string>,
  ): QueryLevelNode {
    return this.#options.compile(context.wrap(node) as QuerySelectNode, bound);
  }

  /**
   * The names the level frames of `context` bind with `WITH` entries, and
   * the names bound outside the mapped level (`options.enclosing`).
   */
  #enclosingNames(context: NodeContext): Set<string> {
    const names = new Set(this.#options.enclosing);
    for (let frame = context.frame; frame !== null; frame = frame.enclosingFrame) {
      for (const name of withEntryNamesIn(frame.level!.body.with, frame)) {
        names.add(name);
      }
    }
    return names;
  }

  /**
   * The CTE that the table name `name`, read in `context`, reads: the
   * innermost `WITH` entry of that name in the level frames of `context`,
   * unless that entry is a `WITH` scalar the dialect lets hide it. A CTE the
   * walk has visited reads as its mapped body; any other is read as written
   * and its body's names are walked here.
   */
  #enclosingCTE(context: NodeContext, name: string): ReachableCTE | undefined {
    const found = context.lookupName(name, 'relation');
    if (found === undefined) {
      return undefined;
    }
    // A relation lookup answers with a `WITH` entry.
    const entry = found.value as QueryWithEntryNode;
    if (entry.kind !== 'cte') {
      return undefined;
    }
    return (
      this.#ctes.get(entry) ??
      reachableCTE(
        { body: found.context.wrap(entry.body.body), columns: entry.body.columns },
        this.#options.dialect,
      )
    );
  }

  /**
   * Returns the names bound around `node` if it compiles as its own level.
   * Returns `undefined` when `node` stays in the enclosing level because it
   * correlates with an enclosing `FROM`, or because a reached CTE has no body
   * to inspect or names something the compiled level may define.
   */
  #levelNames(node: QuerySelectNode, context: NodeContext): ReadonlySet<string> | undefined {
    const { tableNames, dialect, definable, defines } = this.#options;
    const read = NodeRead.of(node, context);
    const table = soleFromTable(read, tableNames);
    if (table === undefined || !definable(table)) {
      return undefined;
    }
    const names = this.#enclosingNames(context);
    if (names.has(table)) {
      return undefined;
    }
    const reached = reachedCTEs(read, names, (name) => this.#enclosingCTE(context, name), dialect);
    if (
      reached === undefined ||
      reached.ctes.size < reached.names.size ||
      [...reached.names].some(defines) ||
      [...reached.used].some(defines)
    ) {
      return undefined;
    }
    return qualifiesOutside(read, dialect) ? undefined : names;
  }

  /** The rewrite that maps the subqueries an expression holds, for {@link #rewrite}. */
  #subqueryRewrite(): ExpressionRewriter {
    // A replacement holds the read node's fields, so it reads in the read node's environment.
    const read: ExpressionReadRewrite = (expression) => {
      if (expression.is('scalar_subquery')) {
        const { query } = expression.node.body;
        const mapped = this.#subquery(query, expression.environment);
        return mapped === query ? undefined : new QueryScalarSubqueryNode({ query: mapped });
      }
      if (expression.is('in') && 'subquery' in expression.node.body.source) {
        const { body } = expression.node;
        const source = body.source as { subquery: QueryQueryExpressionNode };
        const subquery = this.#subquery(source.subquery, expression.environment);
        if (subquery === source.subquery) {
          return undefined;
        }
        const operand = rewriteExpressionIn(body.expression, rewrite, expression.environment);
        return new QueryInNode({ ...body, expression: operand, source: { subquery } });
      }
      return undefined;
    };
    const rewrite: ExpressionRewriter = { read, kinds: NodeKinds.subquery };
    return rewrite;
  }

  /**
   * Maps the subqueries of `node`, a relation read in `sources`, and of its
   * join conditions, which are read in the level frames of `conditions`.
   */
  #relation(
    node: QueryRelationNode,
    sources: NodeContext,
    conditions: NodeContext,
  ): QueryRelationNode {
    return rewriteRead(node, sources, (read, at) =>
      QuerySlotNode.is(read)
        ? read
        : (read as QueryRelationNode).visit(
            SubqueryLevelMapper.#relations,
            { mapper: this, conditions },
            at,
          ),
    ) as QueryRelationNode;
  }

  /** The subqueries of a relation, and of its join conditions read in `conditions`. */
  static readonly #relations: QueryNodeVisitor<
    QueryRelationNode,
    RelationScope,
    QueryRelationNode
  > = {
    aliased_relation: (node, scope, context) => {
      const mapped = scope.mapper.#relation(node.body.relation, context, scope.conditions);
      return mapped === node.body.relation ||
        mapped.kind === 'aliased_relation' ||
        mapped.kind === 'invocation'
        ? node
        : new QueryAliasedRelationNode({ ...node.body, relation: mapped });
    },
    join: (node, scope, context) => {
      const sides = mapJoinSides(node.body, (side) =>
        scope.mapper.#relation(side, context, scope.conditions),
      );
      // The join sides that are queries are mapped above; this reaches the join conditions.
      const mapped = rewriteExpressionsIn(
        sides,
        scope.mapper.#rewrite,
        context.withFramesOf(scope.conditions),
      );
      return mapped === node.body ? node : q.uncached.join(mapped);
    },
    identifier: (node) => node,
    table_function: (node) => node,
    syntax: (node) => node,
    select: SubqueryLevelMapper.#sourceSubquery,
    values: SubqueryLevelMapper.#sourceSubquery,
    set_operation: SubqueryLevelMapper.#sourceSubquery,
  };

  static #sourceSubquery(
    node: QueryQueryExpressionNode,
    { mapper }: RelationScope,
    context: NodeContext,
  ): QueryQueryExpressionNode {
    return mapper.#subquery(node, context);
  }
}

/** Empty name references for a compiled level's own body. */
const NONE: NameReferences = { names: new Set(), qualifiers: new Set() };

/** The names of `enclosing` that `references` names or qualifies a name with. */
function enclosingNames(references: NameReferences, enclosing: ReadonlySet<string>): string[] {
  return [...references.names, ...references.qualifiers].filter((name) => enclosing.has(name));
}

/** A CTE a subquery can reach, with the names its body references. */
interface ReachableCTE {
  bound: BoundCTE;
  /** The names the body references inside nested levels, or `undefined` when it cannot be read. */
  all: NameReferences | undefined;
  /**
   * The names the body references outside compiled levels, none when the body
   * is a compiled level, or `undefined` when it cannot be read.
   */
  own: NameReferences | undefined;
}

/** `bound` with the names its body references, from one walk of each level. */
function reachableCTE(bound: BoundCTE, parser: QueryParser): ReachableCTE {
  if (levelContext(bound.body) !== undefined) {
    return { bound, all: nameReferences(bound.body, parser, 'enter'), own: NONE };
  }
  const { enter, skip } = nameReferencesByLevels(bound.body, parser);
  return { bound, all: enter, own: skip };
}

/** Enclosing CTEs reached by a query and names read by their bodies. */
interface ReachedCTEs {
  /** Enclosing names read by the query or a reached CTE body. */
  names: ReadonlySet<string>;
  /** Reached names that have a CTE body. */
  ctes: ReadonlyMap<string, BoundCTE>;
  /** Names read by reached CTE bodies outside compiled levels. */
  used: ReadonlySet<string>;
}

/**
 * Returns the names in `enclosing` that `node` reaches, directly or through
 * the bodies of the CTEs that `cte` returns for them, including bodies
 * inside compiled levels. A reached name without a body ends that branch of
 * the walk. Names bound by a compiled
 * level are excluded from `used`. Returns `undefined` when the dialect cannot
 * read names from a body.
 */
function reachedCTEs(
  node: QueryNode | NodeRead,
  enclosing: ReadonlySet<string>,
  cte: (name: string) => ReachableCTE | undefined,
  parser: QueryParser,
): ReachedCTEs | undefined {
  const read = nameReferences(node, parser, 'enter');
  if (read === undefined) {
    return undefined;
  }
  const used = new Set<string>();
  const bound = new Map<string, BoundCTE>();
  // Iterating a set visits the names added during the iteration.
  const names = new Set(enclosingNames(read, enclosing));
  for (const name of names) {
    const found = cte(name);
    if (found === undefined) {
      continue;
    }
    bound.set(name, found.bound);
    const { all, own } = found;
    if (all === undefined || own === undefined) {
      return undefined;
    }
    for (const ownName of own.names) {
      used.add(ownName);
    }
    for (const next of enclosingNames(all, enclosing)) {
      names.add(next);
    }
  }
  return { names, ctes: bound, used };
}

/**
 * Whether `node`, a subquery, qualifies a name with a `FROM` source of a
 * level around it, outside nested compile levels: a qualifier that a lookup
 * from the subquery's own `'clauses'` frame answers with a binding of another
 * frame. The subquery's own sources hide an enclosing source of the same
 * name. Text the dialect cannot tokenize counts as doing so when a select
 * around the subquery reads it in a clause and has a `FROM`.
 */
function qualifiesOutside(node: NodeRead<QuerySelectNode>, parser: QueryParser): boolean {
  if (!hasEnclosingSources(node.environment)) {
    return false;
  }
  const own = node.environment.withParser(parser).enterLevel(node.node, 'clauses');
  return node.node.visit(QUALIFIES, { own, parser }, own);
}

/** Whether a level frame of `context` is the `'clauses'` frame of a select with a `FROM`. */
function hasEnclosingSources(context: NodeContext): boolean {
  for (let frame = context.frame; frame !== null; frame = frame.enclosingFrame) {
    const level = frame.level!;
    if (frame.part === 'clauses' && level.kind === 'select' && level.body.from !== undefined) {
      return true;
    }
  }
  return false;
}

/** The subquery's own frame, whose bindings {@link qualifiesOutside} rejects, and the dialect that tokenizes text. */
interface QualifierScope {
  own: NodeContext;
  parser: QueryParser;
}

/** Whether the qualifier `name`, looked up from the subquery's frame, names a source outside it. */
function namesOutside(name: string, { own }: QualifierScope): boolean {
  const found = own.lookupName(name, 'qualifier');
  return found !== undefined && found.frame !== own;
}

const childQualifies = (node: QueryNode, scope: QualifierScope, context: NodeContext): boolean =>
  levelChildReads(node, context).some((child) =>
    child.node.visit(QUALIFIES, scope, child.environment),
  );

const QUALIFIES: QueryNodeVisitor<boolean, QualifierScope> = {
  param: () => false,
  placeholder: () => false,
  literal: () => false,
  identifier: (node, scope) => {
    const path = node.body;
    return (
      Array.isArray(path) &&
      path.length > 1 &&
      namesOutside(path.length === 2 ? path[0]! : path.slice(0, -1).join('.'), scope)
    );
  },
  select_star: (node, scope, context) => {
    const qualifier = context.readOptional(node.body.qualifier)?.node;
    return (
      qualifier !== undefined &&
      qualifier.kind === 'identifier' &&
      namesOutside(
        typeof qualifier.body === 'string' ? qualifier.body : qualifier.body.join('.'),
        scope,
      )
    );
  },
  syntax: (node, scope) => {
    const names = scope.parser.textFacts(node)?.names;
    if (names === undefined) {
      return true;
    }
    for (const name of names) {
      if (namesOutside(name, scope)) {
        return true;
      }
    }
    return false;
  },
  native: childQualifies,
  macro: childQualifies,
  cte: childQualifies,
  cse: childQualifies,
  window: childQualifies,
  window_specification: childQualifies,
  window_reference: childQualifies,
  named_window: childQualifies,
  over: childQualifies,
  binary: childQualifies,
  unary: childQualifies,
  coalesce: childQualifies,
  case: childQualifies,
  cast: childQualifies,
  interval_literal: childQualifies,
  subscript: childQualifies,
  row: childQualifies,
  scalar_subquery: childQualifies,
  function_call: childQualifies,
  aggregate_call: childQualifies,
  like: childQualifies,
  in: childQualifies,
  between: childQualifies,
  is_null: childQualifies,
  select_item: childQualifies,
  aliased_select_item: childQualifies,
  sort: childQualifies,
  expressions: childQualifies,
  grouping_sets: childQualifies,
  group_by_clause: childQualifies,
  node_list: childQualifies,
  rollup: childQualifies,
  cube: childQualifies,
  aliased_relation: childQualifies,
  table_function: childQualifies,
  join: childQualifies,
  select: childQualifies,
  values: childQualifies,
  set_operation: childQualifies,
  // A slot that no entered invocation declares qualifies no name.
  unbound: () => false,
};
