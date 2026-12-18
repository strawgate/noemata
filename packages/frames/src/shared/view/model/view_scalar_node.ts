import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { Format } from '@noemata/format/format.ts';
import type { ViewMeasureNode } from '@noemata/frames-schema/view/measure/measure_node.ts';
import type { ViewScalarDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { holdsPlaceholder } from '@noemata/sql/compile/placeholder_values.ts';
import {
  PreparedScalar,
  PreparedTableScalars,
  type TableScalar,
} from '@noemata/sql/compile/table_scalars.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryExpressionNode, QueryBuilder } from '@noemata/sql/query_node.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';

/** How a view scalar is presented. */
export interface ViewScalarPresentation {
  title: string;
  format?: Format;
}

/** A view scalar the author wrote SQL for, or the engine lowered structurally. */
export interface ViewExpressionScalarBody extends ViewScalarPresentation {
  expression: QueryExpressionNode;
  /** Marks an expression derived by the engine from a measure. */
  derived?: true;
  /** Marks an engine-derived scalar omitted from the schema probe. */
  internal?: true;
  /** A window-free equivalent of `expression` when groups contain whole partitions of `partition`. */
  wholePartitions?: { expression: QueryExpressionNode; partition: string };
  /** Expressions determined by this scalar, including series identity and descriptive expressions. */
  determines?: readonly QueryExpressionNode[];
}

/** A view scalar declared as a measure before the engine lowers it to expressions. */
export interface ViewMeasureScalarBody extends ViewScalarPresentation {
  measure: ViewMeasureNode;
}

/**
 * One scalar of a view relation, built for one dialect: an expression
 * ({@link ViewExpressionScalarNode}) or a measure before lowering
 * ({@link ViewMeasureScalarNode}). A relation that inherits a scalar holds
 * its base's node, so the facts of a scalar are shared down the chain.
 */
export type ViewScalarNode = ViewExpressionScalarNode | ViewMeasureScalarNode;

/** The presentation and dialect that both classes of {@link ViewScalarNode} hold. */
export abstract class ViewScalarNodeBase<B extends ViewScalarPresentation> extends QueryObjectNode<
  'view_scalar',
  B
> {
  readonly #dialect: QueryDialect;

  constructor(body: B, dialect: QueryDialect) {
    super('view_scalar', body);
    this.#dialect = dialect;
  }

  /** Passes the body, which holds the expression or the measure of the scalar, to `mark`. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.body);
  }

  /** The dialect the scalar's facts are built for. */
  get dialect(): QueryDialect {
    return this.#dialect;
  }

  /** The scalar's fields and its dialect name. */
  protected override keyContent(): unknown {
    return [this.body, this.dialect.name];
  }

  get title(): string {
    return this.body.title;
  }

  get format(): Format | undefined {
    return this.body.format;
  }
}

/** See {@link ViewExpressionScalarBody}. */
export class ViewExpressionScalarNode extends ViewScalarNodeBase<ViewExpressionScalarBody> {
  override markInterned(mark: InternedMark): void {
    mark.value(this.body);
    if (this.#prepared === undefined) {
      mark.value(this.#input);
    } else {
      mark.holder(this.#prepared);
    }
  }

  #input: TableScalar | undefined;
  #prepared: PreparedScalar | undefined;
  #holdsPlaceholder: boolean | undefined;

  get expression(): QueryExpressionNode {
    return this.body.expression;
  }

  get derived(): boolean {
    return this.body.derived === true;
  }

  get internal(): boolean {
    return this.body.internal === true;
  }

  get wholePartitions(): ViewExpressionScalarBody['wholePartitions'] {
    return this.body.wholePartitions;
  }

  get determines(): readonly QueryExpressionNode[] | undefined {
    return this.body.determines;
  }

  /** This scalar with `expression` in place of its own. */
  withExpression(expression: QueryExpressionNode): ViewExpressionScalarNode {
    return new ViewExpressionScalarNode({ ...this.body, expression }, this.dialect);
  }

  /**
   * The scalar as a classification input, with each expression parsed for
   * the dialect. A classification that extends another recognizes an
   * inherited scalar by this object.
   *
   * This is a kept value of one entry without a key: the node builds the
   * input on the first read from its body and its dialect alone. The scalar
   * node owns it.
   */
  get input(): TableScalar {
    this.recordCall('input', this.#input !== undefined);
    if (this.#input === undefined) {
      const { context } = this.dialect;
      const { expression, wholePartitions, determines } = this.body;
      this.#input = {
        body: QueryNodeBase.parseThrough(expression, context),
        derived: this.derived,
        internal: this.internal,
        ...(wholePartitions !== undefined
          ? {
              wholePartitions: {
                body: QueryNodeBase.parseThrough(wholePartitions.expression, context),
                partition: wholePartitions.partition,
              },
            }
          : {}),
        ...(determines !== undefined
          ? { determines: determines.map((node) => QueryNodeBase.parseThrough(node, context)) }
          : {}),
      };
    }
    return this.#input;
  }

  /** Keeps one analysis for this node's dialect. Each table resolves the names independently. */
  prepare(dialect: QueryDialect): PreparedScalar {
    const own = dialect === this.dialect;
    this.recordCall('prepare', own && this.#prepared !== undefined);
    if (!own) {
      return new PreparedScalar(this.input, dialect);
    }
    return (this.#prepared ??= new PreparedScalar(this.input, dialect));
  }

  /**
   * Whether the expression holds a bound parameter or a placeholder, which a
   * binding of values rewrites.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * result of the first read, which depends on {@link input} alone. The
   * scalar node owns it.
   */
  get holdsPlaceholder(): boolean {
    return (this.#holdsPlaceholder ??= holdsPlaceholder(this.input.body, this.dialect));
  }
}

/** See {@link ViewMeasureScalarBody}. */
export class ViewMeasureScalarNode extends ViewScalarNodeBase<ViewMeasureScalarBody> {
  get measure(): ViewMeasureNode {
    return this.body.measure;
  }
}

/** The scalar node of an authored definition in `dialect`. The definition is the node's body. */
export function viewScalarNode(
  definition: ViewScalarDefinition,
  dialect: QueryDialect,
): ViewScalarNode {
  return 'measure' in definition
    ? new ViewMeasureScalarNode(definition, dialect)
    : new ViewExpressionScalarNode(definition, dialect);
}

/** Whether a scalar of `scalars` is a measure. */
export function holdsMeasure(scalars: ReadonlyMap<string, ViewScalarNode>): boolean {
  for (const scalar of scalars.values()) {
    if (scalar instanceof ViewMeasureScalarNode) {
      return true;
    }
  }
  return false;
}

/**
 * The classification of the expression scalars `scalars` of the table
 * `table` in `dialect`. A classification that extends `extended`, such as a
 * derived relation's over its base's, classifies only the scalars it adds or
 * changes and the scalars that read them. `build` builds the select items and
 * `WITH` entries of the scalars: the cached builders of the relation that
 * keeps the classification.
 */
export function prepareScalars(
  build: QueryBuilder,
  table: string,
  scalars: ReadonlyMap<string, ViewExpressionScalarNode>,
  dialect: QueryDialect,
  extended: PreparedTableScalars | undefined,
): PreparedTableScalars {
  const definitions = new Map<string, PreparedScalar>();
  scalars.forEach((scalar, name) => {
    definitions.set(name, scalar.prepare(dialect));
  });
  return new PreparedTableScalars(build, table, definitions, dialect, extended);
}

/** The names of the scalars of `scalars` that hold a placeholder. */
export function placeholderScalars(
  scalars: ReadonlyMap<string, ViewScalarNode>,
): readonly string[] {
  const names: string[] = [];
  scalars.forEach((scalar, name) => {
    if (scalar instanceof ViewExpressionScalarNode && scalar.holdsPlaceholder) {
      names.push(name);
    }
  });
  return names;
}
