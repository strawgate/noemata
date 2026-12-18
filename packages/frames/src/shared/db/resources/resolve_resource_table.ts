import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import { FrameNotFoundError, UnboundRouteParamsError } from '../../store/frame_store_errors.ts';
import { formatDynamicSegment } from '../../store/route_segment.ts';
import type {
  ParameterizedViewNode,
  ParameterizedViewRelationNode,
} from '../../view/model/parameterized_view_node.ts';
import type { ViewInvocationNode } from '../../view/model/view_invocation_node.ts';
import type { ViewInvocationValues } from '../../view/model/view_scope.ts';
import type { ViewRelationNode } from '../../view/model/view_relation_node.ts';
import { viewTableRef } from './resource_node.ts';
import { resourceTableSource } from './resource_table_source.ts';

/** Resolved view table and its physical source table. */
export interface ResourceTable {
  /** Physical table read by the view table. */
  readonly physical: string;
  /** The view table {@link table} binds. */
  readonly viewRelation: ViewRelationNode;
  /** The view table bound to the values of the route that hosts the resources file. */
  readonly table: ParameterizedViewRelationNode;
}

/**
 * The resource table for `host`, a relation of the hosting parameterized view. The
 * {@link table} getter binds the route's `values` when first read.
 */
class RouteBoundTable implements InternedHolder, ResourceTable {
  readonly physical: string;
  readonly #host: ParameterizedViewRelationNode;
  readonly #values: ViewInvocationValues;

  constructor(physical: string, host: ParameterizedViewRelationNode, values: ViewInvocationValues) {
    this.physical = physical;
    this.#host = host;
    this.#values = values;
  }

  /** Passes the relation that the table binds to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.node(this.#host);
  }

  get viewRelation(): ViewRelationNode {
    return this.#host.viewRelation;
  }

  /** See {@link ParameterizedViewRelationNode.bound}, which returns one instance per host table and values. */
  get table(): ParameterizedViewRelationNode {
    return this.#host.bound(this.#values);
  }
}

/**
 * Result of resolving a table alias in a resources file:
 *
 * - `missing`: the hosting view or its table does not resolve. The entry is
 *   an error, enabled or not.
 * - `unsupported`: the table exists, and its source, such as a table function,
 *   cannot use resources. The entry is an error only when it is enabled,
 *   because the source can depend on the deployment settings.
 */
export type ResourceTableResolution =
  | { table: ResourceTable }
  | { missing: { reason: string; cause?: unknown } }
  | { unsupported: { reason: string } };

/**
 * Resolves `alias` in the view of the frame `host` that contains the
 * resources file.
 */
export async function resolveResourceTable(
  frameId: string,
  alias: string,
  viewOf: (frameId: string) => Promise<ViewInvocationNode>,
): Promise<ResourceTableResolution> {
  let route: ViewInvocationNode;
  try {
    route = await viewOf(frameId);
  } catch (error) {
    if (FrameNotFoundError.is(error) && error.id === frameId) {
      return { missing: { reason: `no frame route matches "${frameId}".` } };
    }
    if (UnboundRouteParamsError.is(error)) {
      const names = error.params.map(formatDynamicSegment).join(', ');
      return {
        missing: {
          reason:
            `the frameId route "${frameId}" has no value for ${names}. ` +
            'Move the file under a concrete route, such as `services/checkout`.',
          cause: error,
        },
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      missing: {
        reason: `the view of the hosting frame "${frameId}" does not compile: ${message}`,
        cause: error,
      },
    };
  }
  return hostResourceTable(frameId, route.parameterized, alias, route.values);
}

/**
 * Binds the relation `alias` of `host`, the parameterized view of the route
 * `frameId` that hosts a resources file, to the route's `values`. Returns
 * why the view has no such relation or why the relation cannot use resources
 * otherwise.
 */
export function hostResourceTable(
  frameId: string,
  host: ParameterizedViewNode,
  alias: string,
  values: ViewInvocationValues,
): ResourceTableResolution {
  const binding = host.relations.get(alias);
  if (binding === undefined) {
    const aliases = [...host.relations.keys()].sort();
    return {
      missing: {
        reason:
          `the view of the hosting frame "${frameId}" has no table "${alias}". ` +
          (aliases.length === 0
            ? 'Its view has no tables.'
            : `Its tables are ${aliases.join(', ')}.`),
      },
    };
  }
  const source = resourceTableSource(binding);
  if ('refused' in source) {
    return {
      unsupported: {
        reason: `the view table ${viewTableRef(binding.viewRelation)} cannot use resources: ${source.refused}.`,
      },
    };
  }
  return { table: new RouteBoundTable(source.table, binding, values) };
}
