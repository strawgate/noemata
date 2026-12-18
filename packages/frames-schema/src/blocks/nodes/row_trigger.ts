import { ts } from '@noemata/tinyschema';
import {
  asExpressibleSchema,
  type Expressible,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  rowLinkTargetSchema,
  type RowLinkTarget,
} from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import { blocksDocument } from '../../schema_documents.ts';
import { triggerableSchema, type Triggerable } from './triggerable.ts';

/**
 * Opens a {@link Triggerable} (e.g. an `@block/drawer`) with the activated
 * row's fields in scope.
 */
type RowTriggerClick = { click: Triggerable };

/**
 * Makes the row a real anchor with native link semantics: copy address, open
 * in a new tab or window, keyboard focus. The target and its `label` are
 * evaluated per row. See {@link RowLinkTarget}.
 */
type RowTriggerLink = { link: RowLinkTarget };

/** Both halves of a `peek`. */
interface RowTriggerPeekProps {
  /** Opened by a click or Enter without a modifier key. */
  click: Triggerable;
  /** The anchor's target, which every other activation of the anchor follows. */
  link: RowLinkTarget;
}

/**
 * Makes the row a real anchor whose unmodified click (or Enter) opens `click`
 * in place of navigating. A modified click or Enter, a middle click, and the
 * context menu keep the anchor's native behaviour. `click` and `link` are
 * independent: the triggerable receives nothing from the link target.
 */
type RowTriggerPeek = { peek: RowTriggerPeekProps };

/**
 * What activating a row does, for blocks that render one mark per data row
 * (`@block/table` rows, `@block/waffle` cells, `@block/timeline` events and
 * captions, `@block/flamegraph` frames).
 */
export type RowTrigger = RowTriggerClick | RowTriggerLink | RowTriggerPeek;

const rowTriggerSchema = ts.exact<RowTrigger>()(
  blocksDocument.def(
    'RowTrigger',
    ts.taggedUnion([
      ts.robject({ click: ts.lazy(() => triggerableSchema) }),
      ts.robject({ link: ts.lazy(() => rowLinkTargetSchema) }),
      ts.robject({
        peek: ts.object(
          {
            click: ts.lazy(() => triggerableSchema),
            link: ts.lazy(() => rowLinkTargetSchema),
          },
          { required: ['click', 'link'], additionalProperties: false },
        ),
      }),
    ]),
  ),
);

/**
 * A row trigger slot (`row_trigger`, `cell_trigger`, `group_trigger`,
 * `event_trigger`, `node_trigger`, or timeline `labels.trigger`). An expression chooses one arm for the block,
 * not per row, so a template can select an arm from a parameter with
 * `@expr/case`. The selected arm's link target and triggerable are evaluated
 * against each row.
 */
export type ExpressibleRowTrigger = Expressible<RowTrigger>;

export const expressibleRowTriggerSchema = ts.exact<ExpressibleRowTrigger>()(
  asExpressibleSchema('ExpressibleRowTrigger', rowTriggerSchema),
);
