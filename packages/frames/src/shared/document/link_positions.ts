import { escapePointerSegment } from '@noemata/cwd/json';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';

/** A link target authored in a block's props, with its JSON pointer. */
export interface AuthoredLinkTarget {
  pointer: string;
  target: Record<string, unknown>;
}

/**
 * Yields the `link` target and the `peek.link` target in the trigger at
 * `props[key]`. A trigger chosen by an expression yields nothing.
 */
function* triggerLinks(
  props: Record<string, unknown>,
  key: string,
  pointer: string,
): Generator<AuthoredLinkTarget> {
  const trigger = props[key];
  if (!isPlainObject(trigger)) {
    return;
  }
  const triggerPointer = `${pointer}/${key}`;
  if (isPlainObject(trigger.link)) {
    yield { pointer: `${triggerPointer}/link`, target: trigger.link };
  }
  if (isPlainObject(trigger.peek) && isPlainObject(trigger.peek.link)) {
    yield { pointer: `${triggerPointer}/peek/link`, target: trigger.peek.link };
  }
}

/** The blocks whose props hold the panel title `link`. */
export const PANEL_LINK_BLOCKS: ReadonlySet<string> = new Set([
  '@block/flamegraph',
  '@block/graph',
  '@block/kv',
  '@block/panel',
  '@block/stat',
  '@block/table',
  '@block/treemap',
  '@block/waffle',
  '@block/waterfall',
  '@block/workflows',
]);

/**
 * The blocks whose input is a variant, such as `{ "@block/arc": { "pie": … } }`,
 * whose arm holds the panel title `link`.
 */
export const VARIANT_PANEL_LINK_BLOCKS: ReadonlySet<string> = new Set([
  '@block/arc',
  '@block/plot',
  '@block/timeline',
]);

/** The panel title `link` of a variant block's input, inside its single arm. */
function* variantPanelLink(
  props: Record<string, unknown>,
  pointer: string,
): Generator<AuthoredLinkTarget> {
  for (const [arm, armProps] of Object.entries(props)) {
    if (isPlainObject(armProps) && isPlainObject(armProps.link)) {
      yield { pointer: `${pointer}/${escapePointerSegment(arm)}/link`, target: armProps.link };
    }
  }
}

/** The props keys that hold a row trigger, by block. */
const TRIGGER_KEYS: Readonly<Record<string, readonly string[]>> = {
  '@block/table': ['row_trigger'],
  '@block/workflows': ['row_trigger'],
  '@block/waffle': ['cell_trigger', 'group_trigger'],
};

/** The props key containing steps with optional `edit` links, by block. */
export const STEPS_KEYS: Readonly<Record<string, string>> = {
  '@block/steps': 'steps',
  '@block/form': 'completed_steps',
};

/**
 * Yields the literal link targets in the props of the block `key` at `pointer`:
 * `@block/link` itself, the `links` items of `@block/tabs`, the `edit` links of
 * the steps of `@block/steps` and the completed steps of `@block/form`, the
 * panel title `link` of the blocks in {@link PANEL_LINK_BLOCKS} and
 * {@link VARIANT_PANEL_LINK_BLOCKS}, and the links of the row triggers of
 * `@block/table`, `@block/workflows`, `@block/waffle`, and `@block/timeline`.
 * Any other key yields nothing, so data under an expression stays unchanged.
 * Parsing resolves the paths in these targets, and validation checks them.
 */
export function* linkTargetsOf(
  key: string,
  props: unknown,
  pointer: string,
): Generator<AuthoredLinkTarget> {
  if (!isPlainObject(props)) {
    return;
  }
  if (key === '@block/link') {
    yield { pointer, target: props };
    return;
  }
  if (key === '@block/tabs') {
    const items = isPlainObject(props.links) ? props.links.items : undefined;
    for (const [index, item] of Array.isArray(items) ? items.entries() : []) {
      if (isPlainObject(item)) {
        yield { pointer: `${pointer}/links/items/${index}`, target: item };
      }
    }
    return;
  }
  const stepsKey = STEPS_KEYS[key];
  if (stepsKey !== undefined) {
    const steps = props[stepsKey];
    for (const [index, step] of Array.isArray(steps) ? steps.entries() : []) {
      if (isPlainObject(step) && isPlainObject(step.edit)) {
        yield { pointer: `${pointer}/${stepsKey}/${index}/edit`, target: step.edit };
      }
    }
  }
  if (PANEL_LINK_BLOCKS.has(key) && isPlainObject(props.link)) {
    yield { pointer: `${pointer}/link`, target: props.link };
  }
  if (VARIANT_PANEL_LINK_BLOCKS.has(key)) {
    yield* variantPanelLink(props, pointer);
  }
  for (const triggerKey of TRIGGER_KEYS[key] ?? []) {
    yield* triggerLinks(props, triggerKey, pointer);
  }
  if (key === '@block/timeline') {
    for (const layout of ['rail', 'tall']) {
      const layoutProps = props[layout];
      if (isPlainObject(layoutProps)) {
        const layoutPointer = `${pointer}/${layout}`;
        yield* triggerLinks(layoutProps, 'event_trigger', layoutPointer);
        if (isPlainObject(layoutProps.labels)) {
          yield* triggerLinks(layoutProps.labels, 'trigger', `${layoutPointer}/labels`);
        }
      }
    }
  }
}
