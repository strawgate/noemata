import {
  BehaviorSubject,
  distinctUntilChanged,
  filter,
  map,
  of,
  switchMap,
  type Observable,
} from 'rxjs';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import type { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { Row } from '@noemata/table/row.ts';
import type { Format } from '@noemata/format/format.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExpressibleDataTable } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { AuthoredQueryExecutionOptions } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_execution_options.ts';
import {
  isTaggedQuery,
  type TaggedQuery,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { resolveAs } from '@noemata/frames-schema/blocks/nodes/blocks/with_as.ts';
import {
  FLAMEGRAPH_PRIMARY_OUTPUT,
  type BlockFlameGraphInput,
  type FlameGraphOutput,
} from '@noemata/frames-schema/blocks/nodes/blocks/flamegraph/flamegraph_schema.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { createVizPanelReducer } from '../panel/build_panel.ts';
import {
  useResolvedFields,
  type ResolvedFields,
} from '../../../runtime/hooks/use_resolved_expressions.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { colorChannelKindOfType } from '../color_scale/color_channel_kind.ts';
import { declaredChannelFormat } from '../declared_channel_format.ts';
import { useSharedChannelColorScale } from '../hierarchy/use_hierarchy_color_scale.ts';
import { useAsContext } from '../use_as_context.ts';
import { useTriggerableSelection } from '../use_triggerable_detail.ts';
import { useRowTrigger } from '../use_row_interaction.ts';
import { rowLinkNodes } from '../link/row_link_nodes.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';
import { buildFlameTree, type FlameColumn } from './flame_tree.ts';
import { FlameGraphDataError } from './flamegraph_errors.ts';
import type { ElementFlameGraph, FlameGraphColorChannel } from './flamegraph_element.ts';

/** The channels naming columns of the resolved table, resolved before the tree is built. */
const FLAMEGRAPH_CHANNEL_KEYS = [
  'node_id',
  'parent_id',
  'label',
  'value',
  'self',
  'color',
  'detail',
] as const;

/** {@link BlockFlameGraphInput} once its channels are the column names they resolve to. */
type ResolvedFlameGraphChannels = ResolvedFields<
  BlockFlameGraphInput,
  (typeof FLAMEGRAPH_CHANNEL_KEYS)[number],
  QueryValueExpressionText
>;

/**
 * The most nodes the block draws without an authored `limit`. Above it,
 * loading and laying out the tree blocks the page for seconds. The query
 * fetches one row more than the limit, and the block fails instead of drawing
 * a tree the limit cut, whose cut rows would leave orphans.
 */
export const DEFAULT_FLAMEGRAPH_LIMIT = 500_000;

/**
 * The rows of `from`, at most one more than `maxNodes`. The
 * `LIMIT` lands where `from` runs:
 *
 * - a view table: on the query the block constructs over it;
 * - an authored tagged query, `@expr/query`, or `@expr/unbound_query`: around
 *   it, as a subquery of one statement, which takes over its execution options;
 * - anything else (a context entry, `@expr/get`, inline data): in memory over
 *   the table it resolves to, which other blocks may share.
 */
function nodeRowsQuery(from: ExpressibleDataTable, maxNodes: number): Expression {
  const limit = maxNodes + 1;
  if (typeof from === 'string' || isTaggedQuery(from)) {
    return expr('@expr/query', { from, limit });
  }
  const authored = authoredSubquery(from);
  if (authored !== null) {
    return expr('@expr/query', { ...authored.options, from: authored.subquery, limit });
  }
  return expr('@expr/query', { from: toDataTableExpression(from), limit });
}

/**
 * An authored `@expr/query` or `@expr/unbound_query` as the tagged query that
 * composes it as a subquery, with the execution options split off for the
 * statement around it. `null` for any other `from`.
 */
function authoredSubquery(
  from: ExpressibleDataTable,
): { subquery: TaggedQuery; options: AuthoredQueryExecutionOptions } | null {
  for (const [key, tag] of SUBQUERY_TAGS) {
    if (typeof from !== 'object' || from === null || !(key in from)) {
      continue;
    }
    const body = (from as Record<string, unknown>)[key];
    if (typeof body === 'string' || !isPlainObject(body)) {
      return { subquery: { [tag]: body } as TaggedQuery, options: {} };
    }
    const { settings, timeout, all_columns, ...rest } = body as AuthoredQueryExecutionOptions &
      Record<string, unknown>;
    return {
      subquery: { [tag]: rest } as TaggedQuery,
      options: {
        ...(settings !== undefined && { settings }),
        ...(timeout !== undefined && { timeout }),
        ...(all_columns !== undefined && { all_columns }),
      },
    };
  }
  return null;
}

/** The authored query expressions a flame graph wraps, and the tag each composes under. */
const SUBQUERY_TAGS = [
  ['@expr/query', 'query'],
  ['@expr/unbound_query', 'unbound_query'],
] as const;

/** The authored `limit`, or the default; throws unless it is a positive integer. */
function nodeLimit(authored: number | undefined): number {
  if (authored === undefined) {
    return DEFAULT_FLAMEGRAPH_LIMIT;
  }
  if (!Number.isInteger(authored) || authored < 1) {
    throw new FlameGraphDataError(`limit must be a positive integer: ${String(authored)}`);
  }
  return authored;
}

/** A frame's row, kept as a one-row table so `as` can publish it. */
function frameRow(table: Table, row: number): Row {
  return new Row(table.slice(row, row + 1), 0);
}

const rowFields = (row: Row) => row.toObject();

/** Reducer for `@block/flamegraph`. */
export default createVizPanelReducer<BlockFlameGraphInput, ElementFlameGraph>((input) => {
  const {
    from,
    node_id,
    parent_id,
    label,
    value,
    self,
    color,
    detail,
    orientation,
    limit,
    scales,
    node_trigger,
    as: asDecl,
    empty,
  } = useResolvedFields<ResolvedFlameGraphChannels, BlockFlameGraphInput>(
    input,
    FLAMEGRAPH_CHANNEL_KEYS,
  );

  const { click, link } = useRowTrigger(node_trigger);

  const maxNodes = nodeLimit(useAsyncValue(useExpressionValue<number>(limit)));
  const table$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile<Table>(nodeRowsQuery(from, maxNodes), compilationContext);
  }, [from, maxNodes]);

  const data$ = useMemo(
    () =>
      table$.pipe(
        map((table) => {
          if (table.numRows > maxNodes) {
            throw new FlameGraphDataError(
              `the query returned more than ${maxNodes.toLocaleString('en-US')} nodes, ` +
                "the block's `limit`. Trim nodes by their value in the query, such as " +
                'keeping nodes of at least 0.1% of the total.',
            );
          }
          // A result without rows may also lack the columns, as an empty
          // `@expr/data_table` does; it has nothing to read either way.
          const column = (name: string): Column =>
            table.numRows === 0 ? NO_CELLS : table.getChild(name);
          const tree = buildFlameTree(
            {
              ids: column(node_id),
              parentIds: column(parent_id),
              values: column(value),
              ...(self !== undefined && { selves: column(self) }),
            },
            { node_id, parent_id, value, ...(self !== undefined && { self }) },
          );
          const colorValues = color === undefined ? undefined : column(color);
          const colorKind =
            color === undefined || table.numRows === 0
              ? ('categorical' as const)
              : colorChannelKindOfType(table.getChild(color).type);
          return {
            table,
            tree,
            labels: column(label),
            details: detail === undefined ? undefined : column(detail),
            colorValues,
            colorKind,
            colorExtent:
              colorValues !== undefined && colorKind === 'numeric' ? extentOf(colorValues) : null,
          };
        }),
        abortableShareReplay(),
      ),
    [table$, maxNodes, node_id, parent_id, label, value, self, color, detail],
  );

  // The colour scale reads the distinct readings of a categorical column. A
  // query over the loaded table groups them in the in-memory engine, on a SQL
  // worker for a large table, so the column never passes through an array here.
  // A numeric column's extent is read in `data$`: the engine does not plan
  // `min` and `max`.
  const colorReadings$ = useMemo((): Observable<ColorReadings> => {
    if (color === undefined) {
      return of(NO_COLOR_READINGS);
    }
    const compile = useCompiler();
    const compilationContext = useReadableContext();
    const loaded = expr(
      '@expr/raw',
      data$.pipe(
        map((data) => data.table),
        filter((table) => table.numRows > 0),
      ),
    );
    const grouped = expr('@expr/query', {
      from: loaded,
      select: [{ as: { reading: color } }],
      group_by: color,
      order_by: 'reading',
    });
    const distinct$ = compile<Table>('color readings', grouped, compilationContext).pipe(
      map((table): ColorReadings => {
        const readings = presentCells(table.getChild('reading'));
        return { readings, categories: readings.map(String) };
      }),
    );
    return data$.pipe(
      map((data) => data.table.numRows > 0 && data.colorKind === 'categorical'),
      distinctUntilChanged(),
      switchMap((categorical) => (categorical ? distinct$ : of(NO_COLOR_READINGS))),
      abortableShareReplay(),
    );
  }, [data$, color]);

  const colorCategories$ = useMemo(
    () => colorReadings$.pipe(map((color) => color.categories)),
    [colorReadings$],
  );
  const colorScale = useSharedChannelColorScale(scales?.color, colorCategories$);

  const [data, colorReadings, emptyMessage, authoredValueFormat, authoredColorFormat] =
    useAsyncValue([
      useObservable(data$),
      useObservable(colorReadings$),
      useObservable(useVizEmptyMessage$(empty)),
      useExpressionValue<Format>(scales?.value?.format),
      useExpressionValue<Format>(scales?.color?.format),
    ]);

  const sample = useMemo(
    () => () => (data.table.numRows > 0 ? frameRow(data.table, 0) : null),
    [data.table],
  );
  const selection = useTriggerableSelection<Row>(click, rowFields, sample, 'notify');
  const { onActivate, ariaHasPopup, detail: detailNode, selected$ } = selection;

  const onOpenDetails = useMemo(
    () =>
      onActivate
        ? (node: number) => {
            // The synthetic root has no row to open.
            if (node < data.tree.rowCount) {
              onActivate(frameRow(data.table, node));
            }
          }
        : undefined,
    [onActivate, data],
  );

  // The frame whose link is resolved. Starting at the first row resolves one
  // link on a headless render, so a broken target surfaces without a pointer.
  const linkNode$ = useMemo(() => new BehaviorSubject<number>(0), []);
  const requestedLinkNode = useAsyncValue(useObservable(linkNode$));
  const linkNode =
    link !== undefined && requestedLinkNode < data.tree.rowCount ? requestedLinkNode : null;
  const linkElement = useMemo(
    () =>
      link === undefined || linkNode === null
        ? null
        : rowLinkNodes(link, [rowFields(frameRow(data.table, linkNode))], {
            '@expr/get': label,
          })[0]!,
    [link, linkNode, data.table, label],
  );
  const onLinkNode = useMemo(
    () =>
      link === undefined
        ? undefined
        : (node: number) => {
            if (linkNode$.value !== node) {
              linkNode$.next(node);
            }
          },
    [link, linkNode$],
  );

  // The value has no axis to carry its format, so an unauthored scale takes the
  // one its column declares.
  const valueFormat = authoredValueFormat ?? declaredChannelFormat(data.table, value);
  const colorChannel = useMemo((): FlameGraphColorChannel | undefined => {
    if (color === undefined) {
      return undefined;
    }
    const format =
      authoredColorFormat ??
      (data.colorKind === 'numeric' ? declaredChannelFormat(data.table, color) : undefined);
    return {
      kind: data.colorKind,
      ...(colorScale !== undefined && { scale: colorScale }),
      ...(format !== undefined && { format }),
    };
  }, [color, data.colorKind, data.table, colorScale, authoredColorFormat]);

  // Its own memo, so a new link or opened frame does not hand the element a
  // new colour object, which rebuilds the palette.
  const colorInput = useMemo(
    () =>
      data.colorValues === undefined || colorChannel === undefined
        ? undefined
        : {
            values: data.colorValues,
            readings: data.colorExtent ?? colorReadings.readings,
            channel: colorChannel,
          },
    [data.colorValues, data.colorExtent, colorReadings, colorChannel],
  );

  const isEmpty = data.tree.total[data.tree.root] === 0;
  const emptyElement = vizEmptyElement(empty, emptyMessage, 'No profile samples', isEmpty);

  const element = useMemo(
    (): ElementFlameGraph => ({
      '@element/flamegraph': {
        tree: data.tree,
        labels: data.labels,
        ...(data.details !== undefined && { details: data.details }),
        ...(colorInput !== undefined && { color: colorInput }),
        ...(valueFormat !== undefined && { valueFormat }),
        orientation: orientation ?? 'icicle',
        ...(onOpenDetails !== undefined && { onOpenDetails }),
        ...(ariaHasPopup !== undefined && { detailsAriaHasPopup: ariaHasPopup }),
        ...(onLinkNode !== undefined && { onLinkNode }),
        linkNode,
        children: {
          detail: detailNode,
          link: linkElement,
          ...(emptyElement !== null && { empty: emptyElement }),
        },
      },
    }),
    [
      data,
      colorInput,
      valueFormat,
      orientation,
      onOpenDetails,
      ariaHasPopup,
      onLinkNode,
      linkNode,
      linkElement,
      detailNode,
      emptyElement,
    ],
  );

  const selectedTable$ = useMemo(
    () => selected$.pipe(map((row) => (row === null ? null : row.table))),
    [selected$],
  );
  const asMapping = useMemo(
    () => (asDecl ? resolveAs(asDecl, FLAMEGRAPH_PRIMARY_OUTPUT) : null),
    [asDecl],
  );
  const sources = useMemo(
    (): Record<FlameGraphOutput, typeof selectedTable$> => ({ selected: selectedTable$ }),
    [selectedTable$],
  );
  const asContext = useAsContext(asMapping, sources);

  if (asContext) {
    return { element, context: asContext };
  }
  return element;
});

/** What the colour scale reads of the `color` column. */
interface ColorReadings {
  /** The distinct readings of a categorical column. */
  readings: readonly unknown[];
  /** The distinct readings as strings, which a frame-shared assignment pools. */
  categories: readonly string[];
}

const NO_COLOR_READINGS: ColorReadings = { readings: [], categories: [] };

/** The cells of an empty result, which may lack the columns. */
const NO_CELLS: Column = Table.fromArrays({ cells: [] }).getChild('cells');

/** The lowest and highest finite reading of a numeric column, in one pass over its cells. */
function extentOf(column: FlameColumn): readonly number[] {
  let low = Infinity;
  let high = -Infinity;
  for (let row = 0; row < column.length; row++) {
    const cell = column.raw(row);
    const reading = typeof cell === 'bigint' ? Number(cell) : cell;
    if (typeof reading === 'number' && Number.isFinite(reading)) {
      low = Math.min(low, reading);
      high = Math.max(high, reading);
    }
  }
  return low <= high ? [low, high] : [];
}

/** A column's non-null cells, for a result small enough to list: one row per distinct reading. */
function presentCells(column: FlameColumn): unknown[] {
  const cells: unknown[] = [];
  for (let row = 0; row < column.length; row++) {
    const cell = column.raw(row);
    if (cell !== null) {
      cells.push(cell);
    }
  }
  return cells;
}
