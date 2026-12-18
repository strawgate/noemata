import { NodeRead } from '../node_read.ts';
import type { QueryDialect } from '../query_dialect.ts';
import type { QueryRenderContext, QuerySelectNode } from '../query_node.ts';
import type { LevelDemandResult, ReplacedExpressions } from './level_demand.ts';
import { levelDemand } from './level_demand.ts';
import { referencesNameOutsideFrom } from './user_query.ts';
import type { ViewSpec, ViewTableSpec } from './view_spec.ts';

/**
 * A compiled level's read of its sole view table, which `CompileOptions.levelTable`
 * receives: the alias, the declared spec, the select over it and the level's
 * render context. Its nested and subquery levels are compiled.
 */
export class LevelTableRead {
  /** The alias the select's bare `FROM` names. */
  readonly alias: string;
  /** The spec the view declares for the alias. */
  readonly table: ViewTableSpec;
  readonly select: QuerySelectNode;
  /** The level's render context; `null` for the root of a compile. */
  readonly context: QueryRenderContext | null;
  readonly #spec: ViewSpec;
  readonly #dialect: QueryDialect;
  /** The demand of the select, computed on the first {@link demand} call. */
  #demand: LevelDemandResult | undefined;
  #outside: boolean | undefined;

  constructor(
    alias: string,
    table: ViewTableSpec,
    select: QuerySelectNode,
    context: QueryRenderContext | null,
    spec: ViewSpec,
    dialect: QueryDialect,
  ) {
    this.alias = alias;
    this.table = table;
    this.select = select;
    this.context = context;
    this.#spec = spec;
    this.#dialect = dialect;
  }

  /** The view spec of the level. */
  get spec(): ViewSpec {
    return this.#spec;
  }

  /** Whether this select names the table outside FROM or contains unreadable text. */
  get referencesOutsideFrom(): boolean {
    return (this.#outside ??= referencesNameOutsideFrom(
      NodeRead.of(this.select),
      this.alias,
      this.#dialect,
    ));
  }

  /** What the select reads from the declared table (see `levelDemand`). */
  demand(): LevelDemandResult {
    return (this.#demand ??= levelDemand(
      this.select,
      this.alias,
      this.table,
      this.#spec,
      this.#dialect,
      null,
    ));
  }

  /**
   * What the select reads from the declared table once the compile replaces
   * the expressions of `replaced` (see `levelDemand`), computed on each call.
   */
  demandWith(replaced: ReplacedExpressions): LevelDemandResult {
    return levelDemand(this.select, this.alias, this.table, this.#spec, this.#dialect, replaced);
  }
}
