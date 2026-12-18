import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { FrameSettings } from '@noemata/frames-schema/document/frame_settings.ts';
import type { HostedNode, NodeHost } from '@noemata/std/node_host.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { FrameRuntimeRoute } from '../../db/frame_runtime_route.ts';
import type { FileFrame } from '../../store/file_frame.ts';
import type { DescendantFrameRoute } from '../../store/route_trie.ts';
import type {
  LoweredParameterizedViewNode,
  ParameterizedViewNode,
} from './parameterized_view_node.ts';
import { emptyViewInvocation, type ViewInvocationNode } from './view_invocation_node.ts';
import type { ViewNode } from './view_node.ts';

/**
 * The route of the frame that hosts workflow and resources files, as the
 * store resolves it once for every file the frame hosts. A host route binds
 * no unbound param, so one record describes each of those files.
 */
export interface ViewInstanceRoute {
  /** The host frame of the files. */
  readonly fileFrame: FileFrame;
  /**
   * The route identity that a run on the host frame records, which the store
   * builds from the resolved host route as it does for a page route.
   */
  readonly runtimeRoute: FrameRuntimeRoute;
  /** Settings inherited by the host route. */
  readonly settings: FrameSettings;
  /** Descendant frame routes that bind parameters, with each route's parameter columns. */
  readonly descendants: readonly DescendantFrameRoute[];
  /**
   * The hash of the query semantics of the view on this route
   * (`hostViewHash`), which the definition key of every workflow and resource
   * entry of the host frame includes.
   */
  readonly viewHash: string;
}

/** What a view instance is built from. */
export interface ViewInstanceBody {
  /**
   * The invocation whose values a compile binds. A node host builds an
   * instance from the invocation of every route the store resolves for it,
   * also for a route without params: a route binds its frame IDs and may
   * inherit `scope.where`. A reader of a view outside any route, such as a
   * scenario host over a test dataset, passes the view's unscoped invocation
   * (`ViewNode.unscopedInvocation`).
   */
  readonly invocation: ViewInvocationNode;
  /**
   * The host route, for the instance of a host frame, which the store
   * resolves (`FrameStore.resolveHostRoute`); `null` for an instance that
   * hosts no file: the instance of a page route, of a lookup, and of the
   * empty view.
   */
  readonly route: ViewInstanceRoute | null;
}

/**
 * The view of one concrete route as an engine compiles it: a view invocation
 * and what an engine and the workflows of a host frame keep for it. A page
 * route's instance lives as long as the route's cache entry in the
 * `PageRenderHost` that owns it, and a host frame's instance as long as the
 * entry of the `WorkflowRuntimeHost` that owns it, so the statements of every
 * render and occurrence compile against one instance and their prepared
 * statements serve later occurrences. A lookup outside a render and a run builds its instance on a
 * `ViewLookupHost`.
 *
 * The instance owns its kept values. Disposing it releases them, and a later
 * read that would build one throws `NodeHostDisposedError`.
 *
 * The discovered resources, the filters, the window, the clock and the
 * candidate resources are inputs of a compile and not parts of
 * the instance (`ViewCompiler`).
 */
export class ViewInstanceNode
  extends QueryObjectNode<'view_instance', ViewInstanceBody>
  implements HostedNode
{
  /** The node host that owns the instance and disposes it. */
  readonly host: NodeHost;
  #disposed = false;
  /** See {@link engineFacts}. */
  #engineFacts: { readonly driver: object; readonly facts: InternedHolder } | undefined;

  constructor(invocation: ViewInvocationNode, route: ViewInstanceRoute | null, host: NodeHost) {
    super('view_instance', { invocation, route });
    this.host = host;
  }

  /** Passes the invocation and the kept engine facts to `mark`. The route is data. */
  override markInterned(mark: InternedMark): void {
    mark.node(this.body.invocation);
    this.#engineFacts?.facts.markInterned(mark);
  }

  /** Whether the instance was disposed. */
  get disposed(): boolean {
    return this.#disposed;
  }

  /** Releases the kept values of the instance. */
  [Symbol.dispose](): void {
    this.#disposed = true;
    this.#engineFacts = undefined;
  }

  /** @throws {NodeHostDisposedError} when the instance is disposed. */
  static #assertLive(node: ViewInstanceNode): void {
    if (node.#disposed) {
      throw new NodeHostDisposedError('A view instance');
    }
  }

  /**
   * The invocation, and the host frame and settings of the route. The key
   * does not hold the descendant routes, which the route tree determines.
   */
  protected override keyContent(): unknown {
    const { invocation, route } = this.body;
    return [invocation, route === null ? null : [route.fileFrame, route.settings]];
  }

  /** See {@link ViewInstanceBody.invocation}. */
  get invocation(): ViewInvocationNode {
    return this.body.invocation;
  }

  /** The parameterized view of {@link invocation}. */
  get parameterized(): ParameterizedViewNode {
    return this.invocation.parameterized;
  }

  /**
   * {@link parameterized} with its measures lowered, which the parameterized
   * view keeps (`ParameterizedViewNode.lower`): where a frame reads its
   * relations and a scalar's title and format.
   */
  get lowered(): LoweredParameterizedViewNode {
    return this.parameterized.lower();
  }

  /**
   * The view node of {@link parameterized}.
   * @throws {TypeError} for the instance of the empty view, which has no view node.
   */
  get view(): ViewNode {
    const { view } = this.parameterized;
    if (view === null) {
      throw new TypeError('The instance of the empty view has no view node.');
    }
    return view;
  }

  /** See {@link ViewInstanceBody.route}. */
  get route(): ViewInstanceRoute | null {
    return this.body.route;
  }

  /**
   * The facts the compiler of `driver` keeps for this instance, which
   * `create` builds on the first read for the driver: the values that depend
   * on the instance and the driver and on no input of a compile.
   *
   * This is a cache of one entry. Its key is the driver, and the instance
   * owns it. A store resolves its views for one engine, so the entry is built
   * once per instance. Disposing the instance releases the entry.
   * @throws {NodeHostDisposedError} for a read that would build the entry of a
   *   disposed instance.
   */
  engineFacts<T extends InternedHolder>(
    driver: object,
    create: (instance: ViewInstanceNode) => T,
  ): T {
    const kept = this.#engineFacts;
    const hit = kept !== undefined && kept.driver === driver;
    this.recordCall('engineFacts', hit);
    if (hit) {
      return kept.facts as T;
    }
    ViewInstanceNode.#assertLive(this);
    const facts = create(this);
    this.#engineFacts = { driver, facts };
    return facts;
  }
}

/**
 * A new instance of the empty view, which no route addresses and no frame
 * hosts: what a statement without a frame compiles against, and what a
 * workflow without a host frame runs on. Each call builds an instance, so
 * an owner that wants its compiler facts built once keeps the one it gets.
 * `host` is the node host that owns the instance.
 */
export function emptyViewInstance(host: NodeHost): ViewInstanceNode {
  return new ViewInstanceNode(emptyViewInvocation(), null, host);
}
