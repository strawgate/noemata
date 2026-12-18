import { BehaviorSubject, distinctUntilChanged, map, type Observable, Subject } from 'rxjs';
import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import { q } from '@noemata/sql/query_node.ts';
import {
  createPathMatcher,
  FileNotFoundError,
  textContents,
  type File,
  type FileContents,
  type FileEntry,
} from '@noemata/cwd/file_system';
import {
  DEPLOYMENT_SETTINGS_PATH,
  isDeploymentSettingsPath,
  parseDeploymentSettings,
  type DeploymentSettings,
} from '@noemata/cwd/deployment/settings';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import { escapePointerSegment, unescapePointerSegment, type JSONDocument } from '@noemata/cwd/json';
import { contentsChanged, type FileTree, type FileTreeUpdate } from '@noemata/cwd/file_tree';
import type { FileSelection } from '@noemata/cwd/layered/selection';
import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';
import type { NodeHost } from '@noemata/std/node_host.ts';
import { NodeHostEntry, type NodeHostLease } from '@noemata/std/node_host_entry.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { ensureError, someError } from '@noemata/std/error.ts';
import { dividesDay } from '@noemata/std/timerange/time_grid.ts';
import {
  frameParamPointer,
  type FrameDefinition,
  type FrameParam,
} from '@noemata/frames-schema/document/frame_definition.ts';
import {
  mergeFrameSettings,
  type FrameSettings,
} from '@noemata/frames-schema/document/frame_settings.ts';
import type {
  AuthoredWorkflowDefinition,
  WorkflowDefinition,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { resolveWorkflowSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import { lowerThen } from '@noemata/frames-schema/workflows/workflow_then.ts';
import { workflowDurationInterval } from '@noemata/frames-schema/workflows/workflow_duration.ts';
import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import {
  findFramePath,
  findPagePath,
  getFramePaths,
  getPagePaths,
  MARKDOWN_EXTENSION,
  pathToFileId,
  pathToFrameDocumentId,
  pathToPageId,
} from '@noemata/frames-store/get_frame_paths.ts';
import { parseConnectorRef } from '@noemata/frames-schema/connectors/connector_ref.ts';
import type { PinnedConnector } from '@noemata/frames-schema/connectors/pinned_connector.ts';
import { TEMPLATE_KINDS } from '@noemata/frames-schema/templates/template_kinds.ts';
import type {
  TemplateKind,
  TemplatesDefinition,
} from '@noemata/frames-schema/templates/templates_definition.ts';
import {
  FILE_KIND_OVERLAY_PATTERNS,
  fileStemOf,
  isFileOfKind,
  isOverlayPath,
  overlayPathFor,
  toBasePath,
  withOverlayPaths,
  type FileKind,
} from '@noemata/frames-store/file_kinds.ts';
import {
  installedPackOf,
  type InstalledPack,
  type InstalledPackFile,
  type PackManifest,
  isPackManifestPath,
  PACK_MANIFEST_PATTERN,
  packDirOf,
  packManifestPathsOf,
  parsePackManifest,
} from '@noemata/frames-store/pack_manifest.ts';
import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';
import type {
  CredentialClient,
  CredentialDeclaration,
} from '@noemata/secrets/shared/credential_client.ts';
import { isAbortError, onAbort, withAbort } from '@noemata/std/abort.ts';
import { templateConfigureIssues } from '@noemata/frames-schema/forms/template_configure_issues.ts';
import type { ViewLevelBody } from '@noemata/frames-schema/view/view_from.ts';
import { withoutWorkflowBranches, workflowBranches } from '../workflows/workflow_branches.ts';
import { notebookTemplateFiles } from '../blocks/nodes/blocks/md/notebook_template_files.ts';
import { WorkflowSecretReferenceError } from '../workflows/workflow_secret_reference_error.ts';
import { workflowSecretPaths } from '../workflows/workflow_secret_paths.ts';
import type { WorkflowDefinitionNode } from '../workflows/workflow_definition_node.ts';
import type { WorkflowInvocationNode } from '../workflows/workflow_invocation_node.ts';
import { WorkflowNode, type WorkflowNodeFiles } from '../workflows/workflow_node.ts';
import { SecretDocument } from '../secrets/secret_document.ts';
import type { SecretEntry, SecretListing } from '../secrets/secret_entry.ts';
import { validateSecretFile } from '../secrets/validate_secret_file.ts';
import { abortableShareReplay } from '../blocks/util/abortable_share_replay.ts';
import { pageIdOf, type PageRouteFacts } from '../document/page_instance_node.ts';
import type { RouteDocument } from '../document/route_document.ts';
import {
  attachParamSources,
  FrameParamError,
  validateFrameParamValues,
} from '../document/frame_param_validation.ts';
import { renderUsedTypes } from '../document/used_fragment_types.ts';
import { type UsedFragmentTypes } from '../document/fragment_types.ts';
import type { SourceDocument, SourceLocatableDocument } from '../document/source_document.ts';
import type { DocumentKindName } from '../document/document_kinds.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templateRefFile } from '../templates/walk_use_refs.ts';
import type { FrameRouteParams } from '../db/frame_route_params.ts';
import { frameRuntimeRoute, type FrameRuntimeRoute } from '../db/frame_runtime_route.ts';
import { resolveViewNode, type HostedResources } from '../view/resolve/resolve_view_node.ts';
import type { ResolvedInlineView } from '../db/resources/inline_view.ts';
import {
  declaredTableName,
  declaredTableOf,
  type PublishedTable,
  type ResolvedTableDeclaration,
} from '../db/resources/table_declaration.ts';
import type { DeclaredTable } from '../view/model/declared_table.ts';
import { NO_PENDING_TABLES, type PendingTables } from '../view/model/pending_table.ts';
import {
  declaredTableConflicts,
  tableDeclarationIssues,
  type HostedTableDeclarations,
} from '../db/resources/check_table_declarations.ts';
import { ViewResolutionError } from '../view/resolve/view_resolution_error.ts';
import { ImportWaits } from '../view/resolve/import_waits.ts';
import { emptyViewInvocation, ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import {
  inheritCut,
  viewScopeFor,
  routeScopeShape,
  invocationValuesFor,
  type ViewScope,
  type ViewInvocationValues,
  viewScope,
} from '../view/model/view_scope.ts';
import {
  createTemplateRegistry,
  contextDocument,
  type TemplateRegistry,
  type ContextDocument,
} from '../templates/template_registry.ts';
import type { TemplateEntry, TemplateListing } from '../templates/template_entry.ts';
import { resolveWorkflowTemplate } from '../workflows/resolve_workflow_template.ts';
import type { WorkflowEntry, WorkflowListing } from '../workflows/workflow_entry.ts';
import { localWorkflowRef, workflowName, workflowRef } from '../workflows/workflow_ref.ts';
import { CatalogEntryError } from '../catalog/catalog_entry_error.ts';
import {
  frameOverlay,
  applyOverlay,
  pageOverlay,
  connectorsOverlay,
  resourcesOverlay,
  templatesOverlay,
  workflowsOverlay,
  type OverlayKind,
} from '../override/apply_overlay.ts';
import { validateViewMeasures } from '../view/measure/validate_measures.ts';
import { resourceIssue } from '../db/resources/resource_issues.ts';
import { checkResources, type ResourceChecks } from '../db/resources/check_resources.ts';
import {
  declaredResources,
  entryPointer,
  evaluatedKindEntry,
  qualifiedResourceName,
  resourceKind,
  splitVariantName,
  type ResolvedResourceEntry,
} from '../db/resources/declared_resources.ts';
import type { ResourceEntry, ResourceListing } from '../db/resources/resource_entry.ts';
import {
  resolveResourceTable,
  type ResourceTable,
  type ResourceTableResolution,
} from '../db/resources/resolve_resource_table.ts';
import { resolveResourceEntries } from '../db/resources/resolve_resource_entries.ts';
import { reachableBindings } from '../db/resources/relation_resources.ts';
import {
  LocalResourcesFileError,
  ResourcesFileHostError,
} from '../db/resources/resources_file_errors.ts';
import { validateResourcesFile } from '../db/resources/validate_resources_file.ts';
import {
  normalizedResourceDefinition,
  normalizedTableDefinition,
  resourceDefinitionKey,
  tableDefinitionKey,
} from '../db/resources/resource_definition_key.ts';
import {
  hostViewHash,
  workflowViewHash,
  workflowViewText,
} from '../workflows/workflow_view_hash.ts';
import type { KeyedObject, KeyedObjectListing } from '../catalog/object_key.ts';
import type { ObjectKind } from '../catalog/object_keys.ts';
import type {
  ConnectorEntry,
  ConnectorListing,
  ResolvedConnectorEntry,
} from '../connectors/connector_entry.ts';
import {
  ConnectorReferenceError,
  ConnectorEntryError,
  ConnectorTemplateError,
  DISABLED_CONNECTOR_REASON,
} from '../connectors/connectors_file_errors.ts';
import { resolveConnectorEntries } from '../connectors/resolve_connector_entries.ts';
import { validateConnectorsFile } from '../connectors/validate_connectors_file.ts';
import { connectorRefsIn, reachableConnectorRefs } from '../workflows/workflow_connector_calls.ts';
import { WorkflowConnectorReferenceError } from '../workflows/workflow_connector_reference_error.ts';
import {
  ALL_CATALOG_FILES,
  catalogFileMatcher,
  type CatalogFilter,
  ownsFrame,
} from '../catalog/catalog_filter.ts';
import {
  cachedCatalogPlanner,
  NO_CATALOG_PLAN,
  type CatalogPlan,
  type CatalogPlanner,
} from '../catalog/catalog_planner.ts';
import { TemplateFileNotFoundError } from '../templates/lazy_template_errors.ts';
import { normalizeTemplateRef } from '../templates/template_ref.ts';
import {
  assertTemplateVisibility,
  TemplateVisibilityError,
} from '../templates/template_visibility_error.ts';
import type { ViewNode } from '../view/model/view_node.ts';
import type { HostedResourceEntries, ResourceHost } from '../view/model/view_relation_node.ts';
import type { ViewDialect } from '../view/measure/view_dialect.ts';
import type { ViewInstanceBody } from '../view/model/view_instance_node.ts';
import { locateDocumentIssue } from './locate_document_issue.ts';
import {
  errorDiagnostics,
  issueDiagnostic,
  sortUniqueDiagnostics,
  type ValidationDiagnostic,
} from './validation_diagnostics.ts';
import {
  authoredWorkflowDefinitionError,
  checkAuthoredWorkflowDefinition,
} from './validate_authored_workflow.ts';
import { FileDependentCache, setsIntersect, type FileDerived } from './file_dependent_cache.ts';
import {
  ResolvedNodeHost,
  ResolvedView,
  UnkeptNodeHost,
  type ResolvedNodeLease,
} from './resolved_node_host.ts';
import type { StoreNodeHost } from './store_node_host.ts';
import { LocalDependencyError } from './local_dependency_errors.ts';
import {
  assertJSONSyntax,
  FrameLoadError,
  FrameNotFoundError,
  FrameValidationError,
  holdsPartialValue,
  OverlayBaseMissingError,
  PackFileMissingError,
  PackFileModifiedError,
  PageViewSourceError,
  RouteLayoutError,
  type DocumentIssue,
  UnboundRouteParamsError,
  WorkflowViewParameterizedError,
} from './frame_store_errors.ts';
import {
  encodeFrameIdSegments,
  isRouteText,
  parseFrameId,
  splitFrameId,
  type RouteSegment,
} from './frame_id.ts';
import {
  findMissingLinkParams,
  getLinkPlaceholders,
  resolveFrameLinkTarget,
} from './link_target.ts';
import {
  formatDynamicSegment,
  INHERITED_ROUTE_SEGMENT,
  inheritedLayerId,
  inheritedSegmentCount,
  parseDynamicSegment,
} from './route_segment.ts';
import type { FrameTree } from './frame_tree.ts';
import {
  buildRouteTrie,
  descendantFrameRoutes,
  routeOverrideSegments,
  type DescendantFrameRoute,
  matchRoute,
  matchRouteOrSection,
  matchScopeChain,
  splitBoundParams,
  type RouteChainEntry,
  type RouteLayoutConflict,
  type RouteMatch,
  type RouteTrie,
} from './route_trie.ts';
import { FRAME_FILE_PATTERNS } from './frame_file_patterns.ts';
import { fileFrameIn, fileFramesIn, routeHostIn } from './route_hosts.ts';
import {
  buildFrameNavTree,
  buildInheritedNavRoutes,
  frameNavHostLayers,
  type FrameNavHost,
  type FrameNavNode,
} from './frame_nav_tree.ts';
import { validateFrameDefinition, viewMatchesSchema } from './validate_frame_definition.ts';
import { isLocalRoute } from './route_locality.ts';
import { literalRouteIds, validateFrameLinks } from './validate_links.ts';
import { markdownIssues, markdownRouteIds } from './validate_markdown.ts';
import { localReferenceIssues } from './validate_local_references.ts';
import { missingFileIssues } from './validate_file_references.ts';
import { documentTemplateUseSites, localTemplateIssues } from './validate_local_templates.ts';
import { validateDeclaredColumns } from './validate_declared_columns.ts';
import { validateViewScalarPlaceholders } from './validate_view_scalars.ts';
import { validateViewTables } from './validate_view_tables.ts';
import { validatePageDefinition } from './validate_page_definition.ts';
import { validatePageSections } from './validate_page_sections.ts';
import { validateSQLText } from './validate_sql_text.ts';
import { isLayoutConflict, layoutIssue, validateRoute } from './validate_route.ts';
import { validateTemplatesFile } from './validate_templates_file.ts';
import { validateWorkflowsFile } from './validate_workflows_file.ts';
import { toFileFrame, ownerFrameId, type FileFrame } from './file_frame.ts';

/** The trailing segment of a frame id, decoded — a crumb's last-resort label. */
function lastSegmentOf(frameId: string): string {
  const segments = splitFrameId(frameId);
  return segments[segments.length - 1] ?? frameId;
}

/** A frame node along a resolved route, paired with its loaded document. */

interface ResolvedChainEntry {
  entry: RouteChainEntry;
  document: MergedDocument<'frame_definition'>;
  /**
   * The title this ancestor's own route shows: its page document's when a page
   * serves that route, else the route's own trailing segment (a frame carries no
   * title). A breadcrumb links to that route, so naming it anything else labels
   * the crumb differently from its destination.
   */
  title: string;
}

/** The resolved workflow of an entry, or the error thrown while resolving it. */
type WorkflowResolution =
  | { workflow: WorkflowNode }
  | {
      error: Error;
      /** The connectors files resolution reached before it failed, for dependency tracking. */
      connectorsFiles: readonly string[];
    };

/** A {@link WorkflowResolution} before the store built the workflow node of a resolved workflow. */
type PendingWorkflowResolution =
  | Extract<WorkflowResolution, { error: Error }>
  | {
      resolved: {
        definition: WorkflowDefinition;
        node: WorkflowDefinitionNode | WorkflowInvocationNode;
        files: WorkflowNodeFiles;
      };
    };

/**
 * The workflows of one `*.workflows.json` file. Disposing the file disposes
 * its workflow nodes.
 */
interface WorkflowFile extends Disposable {
  /**
   * Secret declaration and connector failures of delivery branches, retained
   * for validation. A branch that fails to resolve does not stop the workflow
   * from loading; it fails at dispatch.
   */
  branchErrors: readonly Error[];
  document: MergedDocument<'workflows_file_definition'>;
  /** The resolution of each workflow in `document`, by name. Empty when `document` has syntax errors. */
  workflows: ReadonlyMap<string, WorkflowResolution>;
  /** The files the workflows read: the file itself, the template, connectors, and secret files they use. */
  dependencies: readonly string[];
}

/** Takes a resolved entry that left its cache out of service. */
function retireEntry(entry: NodeHostEntry<Disposable>): void {
  entry.retire();
}

/** The published view node whose relations `hosted` takes its resources from, or `undefined`. */
function publishedViewOf(hosted: HostedResources): ViewNode | undefined {
  for (const sources of hosted.resources.values()) {
    if ('published' in sources) {
      return sources.published.view;
    }
  }
  return undefined;
}

/** The loaded documents that declare templates. */
function withTemplates(sources: readonly ContextDocument[]): ContextDocument[] {
  return sources.filter((source) => source.templates !== undefined);
}

/** The `template_sources` a definition pins for `documents`, each of which declares templates. */
function templateSourcesOf(
  documents: readonly ContextDocument[],
): NonNullable<WorkflowDefinition['template_sources']> {
  return documents.map((source) => ({ file_id: source.fileId, templates: source.templates! }));
}

/**
 * The workflow map of `document` as its files author it, before validation
 * and template expansion, or `undefined` when the root value or the map is no
 * object.
 */
function authoredWorkflows(
  document: MergedDocument<'workflows_file_definition'>,
): Readonly<Record<string, unknown>> | undefined {
  const root: unknown = document.definition;
  const workflows = isPlainObject(root) ? root.workflows : undefined;
  return isPlainObject(workflows) ? workflows : undefined;
}

/** Returns an issue for each duplicate workflow name declared in `document`. */
function duplicateWorkflowIssues(
  document: MergedDocument<'workflows_file_definition'>,
): DocumentIssue[] {
  return [...document.duplicateNames].map((name) => ({
    kind: 'workflow_duplicate_name',
    pointer: `/workflows/${escapePointerSegment(name)}`,
    message:
      'the file declares this workflow more than once; validation uses the last declaration.',
  }));
}

/**
 * The issues of the workflows of `file`: `workflow_duplicate_name` for a name
 * declared more than once, `workflow_template` for a `use` that fails to
 * resolve, and `workflow_schedule` for an `every` that does not divide a day
 * evenly and is not a whole number of days.
 */
function workflowDefinitionIssues(file: WorkflowFile): DocumentIssue[] {
  const duplicates = duplicateWorkflowIssues(file.document);
  const { definitionNode } = file.document;
  const entryIssues = [...definitionNode.definitions].flatMap(([name, node]) => {
    const check = definitionNode.entryCheck(node, checkAuthoredWorkflowDefinition);
    if ('error' in check) {
      return [];
    }
    const { definition } = check;
    const issues: DocumentIssue[] = [];
    const resolution = file.workflows.get(name);
    if ('use' in definition && resolution !== undefined && 'error' in resolution) {
      issues.push({
        kind: 'workflow_template',
        pointer: `/workflows/${name}/use`,
        message: resolution.error.message,
      });
    }
    const every = definition.schedule === false ? undefined : definition.schedule.every;
    if (typeof every === 'string' && !dividesDay(workflowDurationInterval(every))) {
      issues.push({
        kind: 'workflow_schedule',
        pointer: `/workflows/${name}/schedule/every`,
        message: `every "${every}" does not divide a day evenly. Use an interval that divides 24 hours (such as "5m", "1h" or "6h") or a whole number of days (such as "2d").`,
      });
    }
    return issues;
  });
  return [...duplicates, ...entryIssues];
}

/** The entry of a route pattern, which {@link FrameStore} holds by `routeId`. */
interface RoutePatternEntry {
  /** The frame paths of the pattern's scope chain. */
  paths: readonly string[];
  scope: Promise<ViewScope>;
  /** The scope once its build settled, which the mark of the interned nodes reads; `null` while it builds. */
  built: ViewScope | null;
}

/**
 * The marker a frame's view depends on for the set of resources files the
 * frame hosts (see `FrameStore.hostedResourcesOf`).
 */
function hostedResourcesKey(frameDocumentId: string): string {
  return `?hosted-resources:${frameDocumentId}`;
}

/**
 * The marker a host route depends on for the set of frame files. A frame that
 * is created or removed can change which frame hosts a file and the
 * descendant routes of a host route, including a frame at a `{Name}` path
 * that no path of the host route names.
 */
const FRAME_FILES_KEY = '?frame-files';

/**
 * The key of `FrameStore.hostRoutes` for the workflows and resources files
 * without a host frame. No frame ID holds a `?`.
 */
const UNHOSTED_ROUTE_KEY = '?unhosted';

/** The route that `resolveRouteView` resolves a view for. */
export type RouteViewTarget =
  | { frame: { id: string; query: FrameRouteParams } }
  | { route: { id: string; params: FrameRouteParams } };

/** The resolved route, its view node, and the invocation that binds the route's values. */
export interface RouteView {
  route: ResolvedRoute;
  viewNode: ViewNode;
  invocation: ViewInvocationNode;
}

/** Matched route and breadcrumb chain, before view resolution. */
export interface ResolvedRoute {
  /** Route of the rendered leaf (e.g. `services/{ServiceName}`). */
  routeId: string;
  /** Matched path of the rendered leaf (the revision key). */
  matchedPath: string;
  /** Frame id of the rendered leaf. */
  frameId: string;
  /** Frame id whose view the leaf renders against (the chain's deepest). */
  viewSourceId: string;
  /** Whether a file in a local directory serves the route (see `isLocalRoute`). */
  local: boolean;
  /**
   * The document supplying the rendered page/title: the page document when
   * the leaf is page-served, else the frame document of the view source.
   */
  rootDoc: RouteDocument;
  /** Raw (un-substituted) display title, from {@link rootDoc}. */
  title: string;
  /** Chain-inherited render settings (see {@link mergeFrameSettings}). */
  settings: FrameSettings;
  /**
   * The frame params: path params plus any *declared* query param. Undeclared
   * query params (url_state view state) are excluded — see {@link resolveFrame}.
   */
  params: Record<string, string>;
  /**
   * The shape of the route's scope: the params it compares, the params it
   * binds to placeholders, and the filter it applies to the view. Every route
   * of the pattern has the same scope.
   */
  scope: ViewScope;
  /** The values the route binds into its parameterized view. */
  values: ViewInvocationValues;
  /**
   * Workspace paths of the frames {@link scope} was read from, which include
   * the frames of a route that a concrete override shadows.
   */
  scopePaths: string[];
  /** Frame nodes along the route, root-first; the last entry is the view source. */
  chain: ResolvedChainEntry[];
}

export type { WorkflowEntry, WorkflowListing };

/**
 * How a {@link FrameStore} resolves the overlay chain layered onto each base
 * document (base ⊕ overrides). The two fields answer different
 * questions and compose rather than overlap: {@link overrides} selects whether
 * the **on-disk** `.overrides` files participate, {@link injected} supplies
 * overlay **content** the workspace doesn't hold.
 */
interface FrameStoreOverlayOptions {
  /**
   * Whether to read `.overrides` files from disk. Defaults to `true`.
   */
  overrides?: boolean;
  /**
   * Overlay text supplied by the caller, keyed by overlay path. These overlays
   * apply after files read from disk and are unaffected by {@link overrides}.
   */
  injected?: ReadonlyMap<string, string>;
}

export interface FrameStoreOptions {
  /** The dialect the store resolves its views for (`DBDriver.viewDialect`). */
  dialect: ViewDialect;
  overlays?: FrameStoreOverlayOptions;
  /** Whether the store includes local files. Defaults to `true`. */
  local?: boolean;
  /**
   * Local paths absent from the selection. Used during publication to validate
   * references to local files and to exempt omitted local pack files from
   * missing-file errors.
   */
  localPaths?: Iterable<string>;
  /** Identifies the instance whose local workflow history the listing covers. */
  instanceId?: string;
  /** SQL dialect and resource support checks for `*.resources.json` files. */
  resources?: ResourceChecks;
  /**
   * Whether loading validates workflow, resources, connectors, and secret
   * files, template sources, overlays, and the frames of a workflow view against
   * the current schema. Defaults to `true`. Publication comparison disables
   * this for the historical served revision; the proposed revision is validated.
   */
  schemaValidation?: boolean;
  /**
   * Checks the credentials that secret declarations select. Pass `null` when
   * the host checks no credentials; then {@link FrameStore.listSecrets}
   * reports each declaration as `unavailable`.
   */
  credentials: CredentialClient | null;
  /**
   * Compares the draft's workflows, resources, connectors, and secrets with
   * the served revision for the `Change` column of their catalog rows. Pass
   * `null` when the store reads no draft over a deployment, such as a
   * published revision or a checkout without its deployment; then every
   * row's `Change` is `null`.
   */
  planner: CatalogPlanner | null;
  /**
   * The enabled `table` entries whose physical table the next publication
   * creates or adds a declared column to. A view of the store reads each of
   * them as the publication leaves it (`DeclaredTable.pending`). Only
   * `noemata test` passes it, through {@link FrameStore.withPendingTables},
   * after it compared the checkout's entries with the database. Every other
   * store omits it and reads each declared table from the database as it is.
   */
  pendingTables?: PendingTables;
}

/** A validated connectors file and its resolved entries. */
interface ConnectorsFile {
  document: MergedDocument<'connectors_file_definition'>;
  entries: readonly ResolvedConnectorEntry[];
  /** Errors for entries whose templates did not resolve, and duplicate names. */
  errors: Error[];
}

/** A validated resources file and its resolved entries. */
interface ResourcesFile {
  document: MergedDocument<'resources_file_definition'>;
  entries: readonly ResolvedResourceEntry[];
  /** The file's `inline_view` entries, disabled ones included. */
  inlineViews: readonly ResolvedInlineView[];
  /** The file's `table` entries, disabled ones included. */
  tableDeclarations: readonly ResolvedTableDeclaration[];
  /** Issues of the entries whose templates or expressions did not resolve. */
  issues: DocumentIssue[];
  /** The paths the file was derived from: the file, its templates, and their overlays. */
  paths: readonly string[];
}

/** A resources file's resolved entries and its frame. */
interface ResolvedResourcesFileEntries extends Omit<ResourcesFile, 'entries' | 'paths'> {
  entries: readonly ResolvedResourceEntry[];
  /** Frame id of the file's frame. */
  frameId: string;
  /** The frame of the file. */
  fileFrame: FileFrame;
}

/** A resources file's resolved entries and host, as {@link FrameStore.listResourceEntries} returns them. */
export interface ResourceEntriesFile {
  /** Workspace path of the resources file. */
  path: string;
  /** Frame id of the file's frame; `table` aliases of the entries name its view. */
  frameId: string;
  /** The frame of the file. */
  fileFrame: FileFrame;
  /** Whether the file is in a local directory. */
  local: boolean;
  /** The resolved entries, disabled ones included, in file order. */
  entries: readonly ResolvedResourceEntry[];
  /** The `inline_view` entries, disabled ones included, in file order. */
  inlineViews: readonly ResolvedInlineView[];
  /** The `table` entries, disabled ones included, in file order. */
  tableDeclarations: readonly ResolvedTableDeclaration[];
}

/** The files {@link FrameStore.listResourceEntries} resolved, and the errors of the files it could not. */
export interface ResourceEntriesListing {
  files: ResourceEntriesFile[];
  /** Load, host, and entry resolution errors by file path. */
  errors: Map<string, Error[]>;
}

/** A resources file's resolved entries, and the resolution of the table aliases they name. */
interface ResolvedResourcesFile extends ResolvedResourcesFileEntries {
  /** Resolutions by table alias. */
  tables: ReadonlyMap<string, ResourceTableResolution>;
}

export interface ResourceDeclarations {
  /** Declarations by physical table, in file path and then file order, named `<path>#<key>`. */
  tables: ReadonlyMap<string, readonly DeclaredResource[]>;
  /** The view table each declaration's `table` names, by the reference (`<host>#<alias>`). */
  views: ReadonlyMap<string, ResourceTable>;
  /** Errors by resources file path: an unreadable or invalid file, or an entry whose `table` does not resolve. */
  errors: ReadonlyMap<string, readonly Error[]>;
  /** The enabled `table` entries, in file path and then file order. */
  tableDeclarations: readonly PublishedTable[];
}

/** What a route path renders — see {@link FrameStore.resolveRenderedRoute}. */
export interface RenderedRoute {
  /** Route of the rendered route; for a section, the page's route and the section key. */
  routeId: string;
  /** Workspace path of the document that renders: a `*.page.json` or `*.frame.json`. */
  documentPath: string;
  /**
   * Params a concrete segment of the route bound, **decoded**. Empty for a
   * route, whose `{Name}` segments name no instance.
   */
  params: Record<string, string>;
  /**
   * Workspace path of the frame supplying the view — equal to
   * {@link documentPath} for a frame-served route, the borrowed ancestor for a
   * page-served one, and `null` for a page with no frame in its chain. Only a
   * frame's validation resolves a view, so a caller gating a render on static
   * errors validates this alongside the document.
   */
  viewSourcePath: string | null;
}

/**
 * What a route path renders: the page or frame the path mounts, and the section
 * of that page being shown. See {@link FrameStore.resolveRouteDescent}.
 *
 * Two levels and no more. A section is a block inside its page's document, so it
 * declares no sections under it.
 */
export interface RouteDescent {
  /** The route the render mounts, and whose view every query runs against. */
  host: RouteHostLevel;
  /** The section of {@link host} being shown, or `null` when its page renders alone. */
  section: RouteSectionLevel | null;
}

/** The route a {@link RouteDescent} mounts. */
interface RouteHostLevel {
  /** Frame id of the route, e.g. `services/checkout`. */
  frameId: string;
  /** Route of the route, e.g. `services/{ServiceName}`. */
  routeId: string;
  /** Matched path of the route, which keeps a concrete override's text. */
  matchedPath: string;
  /**
   * Frame id whose view this route renders against, or `null` when no frame
   * sits at or above it.
   */
  viewSourceId: string | null;
  /** Raw (un-substituted) title of the route. */
  title: string;
  /**
   * Params a concrete segment of the route bound, **decoded**. Empty for a
   * route, whose `{Name}` segments name no instance.
   */
  params: Record<string, string>;
  /**
   * Workspace path of the `*.page.json` the route renders, or `null` when the
   * route is frame-served.
   */
  pagePath: string | null;
}

/**
 * The section of a page being shown. It carries no view source, params or page
 * path of its own: a section is declared inside its host's page and renders
 * against the view that page already compiled, so those are the host's.
 */
export interface RouteSectionLevel {
  /** The `routes.children` key being rendered. */
  key: string;
  /** Frame id of the section — the host's, plus {@link key}. */
  frameId: string;
  /** Matched path of the section — the host's, plus {@link key}. */
  matchedPath: string;
  /** Raw (un-substituted) title of the section. */
  title: string;
  /**
   * Whether the path named this section. `false` when the page's
   * `routes.default` supplied it, which a host reads to keep a page at its own
   * URL named after the page.
   */
  fromPath: boolean;
}

/** One ancestor frame of a resolved route, as the breadcrumb trail shows it. */
export interface ResolvedBreadcrumb {
  /** Frame id of the ancestor frame. */
  frameId: string;
  /** Path params bound up to this ancestor. */
  params: Record<string, string>;
  /** Raw (un-substituted) title of the route this crumb links to. */
  title: string;
  /** Whether a `*.page.json` sits at this ancestor's id, so its route renders. */
  rendersPage: boolean;
}

/**
 * What the store resolves for the page of one concrete route: the facts a
 * page instance holds, and the invocation its view instance is built from. A
 * `PageRenderHost` builds both instance nodes from this record.
 */
export interface ResolvedPageRoute extends PageRouteFacts<FrameRuntimeRoute> {
  /** The parameterized view of the leaf's pattern bound to the route's values. */
  readonly invocation: ViewInvocationNode;
}

/** The fully resolved frame/page view {@link FrameStore.resolveView} returns. */
export interface ResolvedFrameView {
  /**
   * The route's document, view invocation, route, params and settings. The
   * store builds no instance node for a page route.
   *
   * `page.settings` are folded root-first across the route's frame chain and
   * then the page document, when page-served (see {@link mergeFrameSettings}).
   * The frame boundary seeds `_timerange` from `settings.default_timerange`.
   */
  page: ResolvedPageRoute;
  /**
   * Matched path of the rendered leaf, the key callers pass to
   * {@link FrameStore.getRouteRevision}.
   */
  matchedPath: string;
  /** Raw (un-substituted) display title, from the page's document. */
  title: string;
  breadcrumbs: ResolvedBreadcrumb[];
  usedTypes: UsedFragmentTypes;
}

/**
 * A page resolved without a view — what {@link FrameStore.resolvePage} returns.
 *
 * The half of {@link ResolvedFrameView} a section needs: its page's document and
 * template closure, and none of the view resolution that page already did.
 */
export interface ResolvedPage {
  /**
   * Matched path of the page — the key a caller passes to
   * {@link FrameStore.getRouteRevision}. A section resolves to the page that
   * declares it, so every section of one page shares this key.
   */
  matchedPath: string;
  document: MergedDocument<'page_definition'>;
  /** Raw (un-substituted) display title, from {@link document}. */
  title: string;
  contextDocuments: ContextDocument[];
  usedTypes: UsedFragmentTypes;
}

/** A file resolved at a route path (see {@link FrameStore.resolveRenderable}). */
export interface ResolvedFileView {
  /**
   * Matched path of the file leaf (keeps its extension); the
   * {@link FrameStore.getRouteRevision} key. The concrete instance is the route
   * path the caller already holds.
   */
  matchedPath: string;
  /** Workspace path of the file. */
  path: string;
  /** Filename, for display. */
  title: string;
  /** Raw file contents. */
  text: string;
  /**
   * The nearest-frame view context the file renders within (its route chain's
   * deepest frame), or `null` when there is no surrounding frame. Carried so
   * `@block/*` embedded in the file can resolve later; unused for plain text.
   */
  context: ResolvedFrameView | null;
}

/** Renderable content at a route path: a frame/page view, or a file (e.g. Markdown). */
export type RouteResolution =
  | ({
      kind: 'frame';
      /**
       * The section of the resolved page being shown — either named by the path
       * or supplied by the page's `routes.default` — or `null` when the page
       * renders alone. The view is the page's either way.
       */
      section: RouteSectionLevel | null;
    } & ResolvedFrameView)
  | ({ kind: 'file' } & ResolvedFileView);

/** Returns the route whose instance ID supplies `_host_frame_id`. */
function hostRoute(match: RouteMatch): { frameId: string; params: Record<string, string> } {
  return match.inherited === null
    ? { frameId: match.frameId, params: match.params }
    : match.inherited.host;
}

/**
 * Returns the host route up to its first unbound parameter segment, so the
 * value identifies every instance in the shared scope.
 */
function sharedHostFrameId(match: RouteMatch): string {
  const segments = parseFrameId(hostRoute(match).frameId);
  const unbound = segments.findIndex(
    (segment) => isRouteText(segment) && parseDynamicSegment(segment) !== null,
  );
  return encodeFrameIdSegments(unbound === -1 ? segments : segments.slice(0, unbound));
}

/** Returns candidate page and override files for `match`. */
function candidateRoutePaths(match: RouteMatch): string[] {
  if (match.inherited === null) {
    return [
      ...(match.pagePath === undefined ? getPagePaths(match.matchedPath) : []),
      ...overridePaths(match.matchedPath, match.frameId),
      ...match.chain.flatMap((entry) => overridePaths(entry.matchedPath, entry.frameId)),
    ];
  }
  const segments = match.inherited.path === '' ? [] : match.inherited.path.split('/');
  return match.inherited.layers.flatMap((layer) => {
    const base = inheritedLayerId(layer);
    const ids = [
      base,
      ...segments.map((_, index) => [base, ...segments.slice(0, index + 1)].join('/')),
    ];
    return [...ids.flatMap((id) => getFramePaths(id)), ...getPagePaths(ids[ids.length - 1]!)];
  });
}

/** Returns concrete override paths along `frameId` that match `routeId`. */
function overridePaths(routeId: string, frameId: string): string[] {
  const values = frameId === '' ? [] : splitFrameId(frameId);
  return (routeId === '' ? [] : routeId.split('/')).flatMap((segment, index) => {
    if (parseDynamicSegment(segment) === null || values[index] === segment) {
      return [];
    }
    const id = values.slice(0, index + 1).join('/');
    return [...getFramePaths(id), ...getPagePaths(id)];
  });
}

/**
 * The dependency-path set of a resolved route, assembled from its parts: the
 * file it renders (`rootDoc`), its route-chain frames, its view-ref
 * (`from.frame`) closure, and its template (`@block/use` / `@expr/use`) closure.
 *
 * The single definition of *what a route depends on*:
 * {@link FrameStore.resolveView} records it for HMR and
 * {@link FrameStore.getRouteDependencies} inverts it for the reverse index (see
 * {@link resolveAffectedTargets}). Feeding both from here keeps them in
 * agreement — a new dependency kind is added once, as another argument.
 *
 * `viewGraph` / `templateSources` are optional so `resolveView` can record the
 * baseline (leaf + chain only) before its view compiles.
 */
function dependencyPathsFrom(parts: {
  rootDoc?: { path: string };
  chainPaths: Iterable<string>;
  viewGraph?: Iterable<{ path: string }>;
  templateSources?: Iterable<{ fileId: string }>;
  /** Candidate paths whose creation can change the documents serving this route. */
  absentPaths?: Iterable<string>;
  /** The paths the hosted resources of the view graph's frames are read from. */
  resourcePaths?: Iterable<string>;
}): Set<string> {
  const paths = new Set<string>([...parts.chainPaths, ...(parts.resourcePaths ?? [])]);
  if (parts.rootDoc) {
    paths.add(parts.rootDoc.path);
  }
  for (const path of parts.absentPaths ?? []) {
    paths.add(path);
  }
  for (const document of parts.viewGraph ?? []) {
    paths.add(document.path);
  }
  for (const source of parts.templateSources ?? []) {
    paths.add(source.fileId);
  }
  return paths;
}

/** An overlay's contents, with the path it came from for diagnostics. */
interface OverlayText {
  text: string;
  path: string;
}

/**
 * A base file's text and the overlay chain to layer onto it, in apply order
 * (base ⊕ overrides, then injected overlays), so a later entry wins.
 */
interface BaseWithOverlay {
  baseText: string;
  overlays: readonly OverlayText[];
}

/**
 * How the store loads the documents of one file kind. The store holds one
 * record per kind, so a load allocates no function beside its loader.
 */
interface OverlaidFiles<K extends DocumentKindName> {
  /** The overlay of the kind, which names the kind that parses the base file. */
  readonly overlay: OverlayKind<K>;
  /** The cache of `store` that holds the documents of the kind. */
  cache(store: FrameStore): FileDependentCache<MergedDocument<K>>;
  /** The path of the file that `key` names in `tree`. Throws when the tree holds none. */
  resolvePath(tree: FrameTree, key: string): string;
  /** Every path at which the file that `key` names can exist. */
  candidates(key: string): string[];
}

/** The paths of a file kind whose documents are keyed by the workspace path of the file. */
const KEYED_BY_PATH = {
  resolvePath: (_tree: FrameTree, path: string): string => path,
  candidates: (path: string): string[] => [path],
};

/** A parsed pack manifest, with each listed file's hash by pack-relative path. */
interface LoadedPackManifest extends Pick<
  PackManifest,
  'integrationId' | 'version' | 'title' | 'icon'
> {
  hashes: ReadonlyMap<string, string>;
}

/** One overlay's contents in hand, or the path still to be read for them. */
type OverlaySource = { text: OverlayText } | { read: { path: string } };

/** The frame files of one file tree and the values derived from them alone. */
interface FrameStoreState {
  files: FileTree;
  tree: FrameTree;
  routeTrie: RouteTrie | null;
  /** {@link FrameStore.referenceTrie}, built on first use. */
  referenceTrie: RouteTrie | null;
  frameDocumentIds: Set<string> | null;
  navTree: FrameNavNode[] | null;
  /** {@link FrameStore.getInheritedNavRoutes} results, keyed by host route and layer routes. */
  inheritedNavRoutes: Map<string, FrameNavNode[]>;
  /**
   * The paths of the resources files each frame hosts, by frame document id,
   * as {@link FrameStore.getFileFrame} assigns them; built on first use.
   */
  hostedResources: ReadonlyMap<string, readonly string[]> | null;
  /** {@link FrameStore.importGraph}, built on first use. */
  importGraph: Promise<ImportGraph> | null;
}

/** The view imports among the tree's frames, by frame document id. */
interface ImportGraph {
  /** The frames each frame's view imports. */
  imports: ReadonlyMap<string, readonly string[]>;
  /** The frames whose views import each frame. */
  importers: ReadonlyMap<string, readonly string[]>;
}

/** A credential check that concurrent secret listings share. */
interface SharedCredentialRead {
  statuses: Promise<CredentialAvailability[]>;
  controller: AbortController;
  /** The listings waiting for `statuses` whose signals have not aborted. */
  waiting: number;
}

export class FrameStore {
  /** The files this store reads, and the changes among them. */
  private readonly files: FileSelection;
  private state: FrameStoreState;
  private readonly tree$: BehaviorSubject<FrameTree>;
  /** The frame tree; re-emits after each update that changed a frame file. */
  readonly frameTree$: Observable<FrameTree>;
  /** Aborted by {@link dispose}, which ends the reads in flight. */
  private readonly reads = new AbortController();
  /** Ends the subscription to {@link files}. `null` for the `shared` member, which its owner moves. */
  private readonly unsubscribe: Unsubscribe | null;
  /**
   * The store from which this store was derived. This store reuses its
   * documents when their injected overlays match. `null` when it loads every
   * document itself.
   */
  private readonly base: FrameStore | null;

  private readonly documents = new FileDependentCache<MergedDocument<'frame_definition'>>();
  private readonly pageDocuments = new FileDependentCache<MergedDocument<'page_definition'>>();
  /** Keyed by the workspace path of the `*.templates.json` file. */
  private readonly templatesDocuments = new FileDependentCache<
    MergedDocument<'templates_file_definition'>
  >();
  private readonly secretDocuments = new FileDependentCache<SecretDocument>();
  /** Keyed by the workspace path of the `*.workflows.json` file. */
  private readonly workflowsDocuments = new FileDependentCache<
    MergedDocument<'workflows_file_definition'>
  >();
  /** Keyed by the workspace path of the `*.resources.json` file. */
  private readonly resourcesDocuments = new FileDependentCache<
    MergedDocument<'resources_file_definition'>
  >();
  /** Keyed by the workspace path of the `*.connectors.json` file. */
  private readonly connectorsDocuments = new FileDependentCache<
    MergedDocument<'connectors_file_definition'>
  >();
  /**
   * The validated document and resolved entries of each `*.connectors.json`
   * file, keyed by the file's workspace path. An entry is dropped when the
   * file, one of its overlays, or a template file it uses is created or changes.
   */
  private readonly connectorsFiles = new FileDependentCache<ConnectorsFile>();
  /**
   * The node host of the resolved tier: the view nodes and the workflow
   * nodes of this store. The `shared` member holds the host of its owner,
   * because a view node of one of the two stores reads view nodes of the
   * other.
   */
  private readonly nodeHost: NodeHost;
  /**
   * The node host of the workflow nodes of the workflows files that the cache
   * does not keep ({@link loadWorkflowFile}). The `shared` member holds the
   * host of its owner.
   */
  private readonly unkeptHost: NodeHost;
  /** Whether this store created {@link nodeHost} and {@link unkeptHost} and disposes them. */
  private readonly ownsNodeHosts: boolean;
  /**
   * The resolved workflows of each `*.workflows.json` file. This is a cache.
   * Its key is the file's workspace path, and its bound is the workflows
   * files of the selection. Each value is a leased entry: an update retires
   * the entry when the file changes, or when a template, connectors, or
   * secret file one of its workflows reads is created or changes, and
   * {@link dispose} disposes the entries in service. The workflow nodes of a
   * retired entry are disposed when its last lease is released
   * ({@link leaseWorkflow}). A file whose resolutions failed is kept with its
   * errors, unless a read failed (see {@link loadWorkflowFile}).
   */
  private readonly workflowFiles = new FileDependentCache<NodeHostEntry<WorkflowFile>>(retireEntry);
  /**
   * The validated document and resolved entries of each `*.resources.json`
   * file with their issues, keyed by the file's workspace path. An entry is
   * dropped when the file, one of its overlays, or a template file it uses is
   * created or changes.
   */
  private readonly resourcesFiles = new FileDependentCache<ResourcesFile>();
  /**
   * The view nodes of the frames this store loads. This is a cache. Its key
   * is the frame document ID, and its bound is the frames of the selection.
   * Each value is a leased entry: an update retires the entry when a file
   * changes that the view node was resolved from, and {@link dispose}
   * disposes the entries in service. The view node of a retired entry is
   * disposed when its last lease is released ({@link leaseView}).
   */
  private readonly viewNodes = new FileDependentCache<NodeHostEntry<ResolvedView>>(retireEntry);
  /**
   * The resolved host route of each frame that hosts a workflows or resources
   * file: the invocation of the route and the host route record with its view
   * hash, which a node host builds the view instance of the host frame from.
   * This is a cache. Its key is the frame ID of the host frame, and
   * {@link UNHOSTED_ROUTE_KEY} for the files without a host frame. Its bound
   * is the frames of the selection that host such a file. An update drops an
   * entry when it changes a file of the host route's chain or scope, the page
   * that serves the route or a path that a page or an override of the route
   * can be created at, a frame of the view's import closure, a path that the
   * closure's hosted resources were read from or the deployment settings
   * file, and when it creates or removes a frame file. {@link dispose} drops
   * every entry. An entry holds no instance node and no lease: each of the
   * changes that retire the entry of its view node also drops the entry.
   */
  private readonly hostRoutes = new FileDependentCache<ViewInstanceBody>();
  /** The latest build of {@link hostedResources}, which {@link hostedResourcesChanges} compares with. */
  private hosted: ReadonlyMap<string, readonly string[]> = new Map();
  /** Records imports awaited by view resolutions in flight. */
  private readonly importWaits = new ImportWaits();
  /**
   * The store's entry of each route pattern by `routeId`: the scope of the
   * pattern and the frame paths of its scope chain. A route of the pattern
   * binds the parameterized view the view node keeps for the scope
   * (`ViewNode.parameterize`). An entry is built again when a file of its
   * chain changes or the chain itself changes.
   */
  private readonly routePatterns = new Map<string, RoutePatternEntry>();
  /** Keyed by the workspace path of the published `.pack.json` manifest. */
  private readonly packManifests = new FileDependentCache<LoadedPackManifest>();
  /** Keyed by `DEPLOYMENT_SETTINGS_PATH`; `null` while the files hold no settings file. */
  private readonly settingsFiles = new FileDependentCache<DeploymentSettings | null>();

  private readonly listeners = new Set<() => void>();
  /**
   * The node hosts built on this store ({@link attachNodeHost}). A host
   * leaves the set at its disposal, so the set holds the hosts in use.
   */
  private readonly nodeHosts = new Set<WeakRef<StoreNodeHost>>();
  /**
   * Whether an owner of interned nodes left since the latest release: an
   * update dropped a document or retired a resolved entry, or a node host
   * retired an entry or was detached. The next update that changes a frame
   * file releases the interning table and resets it.
   */
  private releaseDue = false;
  /** The latest release of {@link interning}; `null` before the first. */
  private readonly changedFiles = new Subject<ReadonlySet<string>>();
  /**
   * Emits the paths whose contents changed in each update, after the store
   * moved to the update's tree, so a read of one of them returns the new
   * contents. Covers every file the store's selection holds: frame files and
   * the files the table-factory expressions and `@block/md` read. Never errors.
   */
  readonly fileChanges$: Observable<ReadonlySet<string>> = this.changedFiles.asObservable();
  /** Ticks after an update bumped the revisions, so {@link revision$} reads the new values. */
  private readonly revisionsRefreshed$ = new BehaviorSubject<void>(undefined);
  /**
   * The paths each resolved route depends on, keyed by `routeId` (like
   * `services/{ServiceName}`): the documents it renders, its route-chain
   * ancestors, its view-ref closure, its template files, and the overlay paths
   * of each of those, whether or not they exist. The `*.page.json` a
   * frame-served route waits for is included, so writing it counts as a change.
   * These depend on the route alone, so every instance of a `routeId` shares
   * one entry.
   */
  private readonly routeDependencies = new Map<string, ReadonlySet<string>>();
  /** Per-`routeId` revision, bumped only when that route's dependencies change. */
  private readonly routeRevisions = new Map<string, number>();
  /** Bumped by every update that changed a frame file; see {@link getInvalidationEpoch}. */
  private invalidationEpoch = 0;

  /** {@link FrameStoreOverlayOptions.injected}, defaulted. */
  private readonly injectedOverlays: ReadonlyMap<string, string>;
  /** {@link FrameStoreOverlayOptions.overrides}, defaulted. */
  private readonly readsOverrides: boolean;
  /**
   * Selects frame files, overlays, and pack manifests, excluding local files
   * when configured.
   */
  private readonly selectsFrameFile = (path: string): boolean =>
    this.matchesFrameFile(path) && (this.includeLocal || !isLocalPath(path));

  private readonly includeLocal: boolean;
  /** {@link FrameStoreOptions.localPaths}, defaulted. */
  private readonly absentLocalPaths: ReadonlySet<string>;
  /** Whether the selection omits local files: `local: false` or `localPaths` is set. */
  private readonly excludesLocal: boolean;
  /** Matches frame files, overlays, and pack manifests before locality filtering. */
  private readonly matchesFrameFile: (path: string) => boolean;
  /** {@link FrameStoreOptions.resources}, or `null` when absent. */
  private readonly resourceChecks: ResourceChecks | null;
  private readonly credentials: CredentialClient | null;
  /** Catalog plans cached against the current file tree. */
  private readonly planner: CatalogPlanner | null;
  /** Credential checks in flight, by their serialized declarations. */
  private readonly credentialReads = new Map<string, SharedCredentialRead>();
  /** Null for offline authoring; set by an instance to identify local workflow history. */
  private readonly instanceId: string | null;
  /** {@link FrameStoreOptions.schemaValidation}, defaulted. */
  private readonly validatesSchema: boolean;
  /** {@link FrameStoreOptions.pendingTables}, defaulted to none. */
  private readonly pendingTables: PendingTables;
  /** The options the store was built with, which {@link withPendingTables} builds its store with. */
  private readonly options: FrameStoreOptions;
  /** {@link FrameStoreOptions.dialect}. */
  readonly dialect: ViewDialect;
  /** Store view that excludes local files. */
  readonly shared: FrameStore;
  /**
   * The interning table of the store: the query nodes and syntaxes that the
   * store's documents, their definition nodes and the nodes resolved from
   * them build with its cached builders. A child of the process table, so a
   * build reads this table and then the module constants. The `shared`
   * member uses the table of its owner, because both load the shared files.
   * The store never bounds the table by count.
   */
  readonly interning: QueryInterningTable;

  /**
   * Builds the store on the current tree of `files` and follows its changes
   * until {@link dispose}. `owner` is the store whose `shared` member this is;
   * that store forwards its updates, so the member holds no subscription.
   * `base` is the store from which this store was derived with
   * {@link withInjectedOverlays}.
   */
  constructor(
    files: FileSelection,
    options: FrameStoreOptions,
    owner: FrameStore | null = null,
    base: FrameStore | null = null,
  ) {
    this.files = files;
    this.base = base;
    this.ownsNodeHosts = owner === null;
    this.nodeHost = owner === null ? new ResolvedNodeHost() : owner.nodeHost;
    this.unkeptHost = owner === null ? new UnkeptNodeHost() : owner.unkeptHost;
    this.options = options;
    this.dialect = options.dialect;
    this.pendingTables = options.pendingTables ?? NO_PENDING_TABLES;
    this.interning = owner?.interning ?? q.table();
    this.includeLocal = options.local ?? true;
    this.absentLocalPaths = new Set(options.localPaths);
    this.excludesLocal = options.local === false || options.localPaths !== undefined;
    this.resourceChecks = options.resources ?? null;
    this.credentials = options.credentials;
    // The shared member reads through its owner's plans, which the owner keeps
    // and drops.
    this.planner =
      owner !== null
        ? owner.planner
        : options.planner === null
          ? null
          : // The tree id hashes the layer tokens, so it changes with the
            // draft and with the served revision.
            cachedCatalogPlanner(options.planner, () => this.files.tree.id, this.reads.signal);
    this.instanceId = options.instanceId ?? null;
    this.validatesSchema = options.schemaValidation ?? true;
    this.injectedOverlays = options.overlays?.injected ?? new Map();
    this.readsOverrides = options.overlays?.overrides ?? true;
    this.matchesFrameFile = createPathMatcher({
      patterns: [
        ...FRAME_FILE_PATTERNS,
        ...(this.readsOverrides ? FILE_KIND_OVERLAY_PATTERNS : []),
        PACK_MANIFEST_PATTERN,
      ],
    });
    this.state = this.stateOf(files.tree);
    this.tree$ = new BehaviorSubject(this.state.tree);
    this.frameTree$ = this.tree$.asObservable();
    this.shared = this.includeLocal
      ? new FrameStore(
          files,
          {
            dialect: this.dialect,
            local: false,
            localPaths: this.absentLocalPaths,
            credentials: this.credentials,
            planner: this.planner,
            overlays: { overrides: this.readsOverrides, injected: this.injectedOverlays },
            resources: options.resources,
            schemaValidation: this.validatesSchema,
            pendingTables: this.pendingTables,
          },
          this,
          base?.shared ?? null,
        )
      : this;
    this.unsubscribe =
      owner === null
        ? files.subscribe((update) => {
            this.update(update);
          })
        : null;
  }

  /**
   * A store over the same files and with the same options whose views read
   * each `table` entry of `pending` as the next publication leaves it
   * ({@link FrameStoreOptions.pendingTables}). `noemata test` renders with
   * the returned store. The stores share no resolved node, and the caller
   * disposes the returned store.
   */
  withPendingTables(pending: PendingTables): FrameStore {
    return new FrameStore(this.files, { ...this.options, pendingTables: pending });
  }

  /**
   * Returns a store over the same files and options with `injected`
   * ({@link FrameStoreOverlayOptions.injected}) applied. An entry replaces
   * this store's injected overlay at the same path. The returned store reuses
   * this store's document when the injected overlay is unchanged. The stores
   * do not share resolved nodes. Dispose the returned store before this store.
   */
  withInjectedOverlays(injected: ReadonlyMap<string, string>): FrameStore {
    const overlays = {
      ...this.options.overlays,
      injected: new Map([...this.injectedOverlays, ...injected]),
    };
    return new FrameStore(this.files, { ...this.options, overlays }, null, this);
  }

  /**
   * Moves the store to the tree of `update`. A change to the contents of a
   * frame file drops the values derived from that file, bumps the revision of
   * each definition that depends on it, and notifies the subscribers. A change
   * that only moved a file between layers, and every change to another file,
   * only moves the reads to the new tree.
   *
   * A publication moves draft files into the deployment layer without
   * changing their contents. A frame file that moved between layers notifies
   * the subscribers, so catalog consumers list again and plan against the new
   * served revision.
   *
   * Returns the markers that the update changed in this store: those of the
   * frames whose set of hosted resources files changed, and the marker of the
   * set of frame files. A store with a `shared` member also drops the values
   * that depend on a marker of that member. The two stores derive the markers
   * from different route tries, and a view node of the member that such a
   * marker retires is read by host routes of this store.
   */
  private update(update: FileTreeUpdate): readonly string[] {
    const sharedMarkers = this.shared === this ? [] : this.shared.update(update);
    const changedFiles = new Set(
      update.changes.flatMap((change) => (contentsChanged(change) ? [change.path] : [])),
    );
    const changed = new Set(
      [...changedFiles].filter(
        (path) => this.selectsFrameFile(path) || isDeploymentSettingsPath(path),
      ),
    );
    if (changed.size === 0) {
      this.state = { ...this.state, files: update.next };
      if (update.changes.some((change) => this.selectsFrameFile(change.path))) {
        this.listeners.forEach((listener) => listener());
      }
      this.publishFileChanges(changedFiles);
      return [];
    }
    const previous = this.state;
    this.state = this.stateOf(update.next);
    this.invalidationEpoch += 1;
    // The markers of frames whose set of hosted resources files changed reach
    // every cache that reads the hosted files.
    const markers = [
      ...this.hostedResourcesChanges(previous, changed),
      ...(framesDiffer(previous.tree, this.state.tree, changed) ? [FRAME_FILES_KEY] : []),
    ];
    const affected = new Set([...changed, ...markers, ...sharedMarkers]);
    const drops = this.ownerDrops();
    this.documents.invalidate(changed);
    this.pageDocuments.invalidate(changed);
    this.templatesDocuments.invalidate(changed);
    this.workflowsDocuments.invalidate(changed);
    this.secretDocuments.invalidate(changed);
    this.resourcesDocuments.invalidate(changed);
    this.workflowFiles.invalidate(changed);
    this.resourcesFiles.invalidate(changed);
    this.connectorsDocuments.invalidate(changed);
    this.connectorsFiles.invalidate(changed);
    this.viewNodes.invalidate(affected);
    this.hostRoutes.invalidate(affected);
    this.packManifests.invalidate(changed);
    this.settingsFiles.invalidate(changed);
    for (const [routeId, { paths }] of this.routePatterns) {
      if (setsIntersect(withOverlayPaths(paths), changed)) {
        this.routePatterns.delete(routeId);
        this.releaseDue = true;
      }
    }
    if (this.ownerDrops() !== drops) {
      this.releaseDue = true;
    }
    this.bumpRouteRevisions(affected);
    this.tree$.next(this.state.tree);
    for (const host of this.attachedHosts()) {
      if (host.storeUpdated()) {
        this.releaseDue = true;
      }
    }
    // The `shared` member retired its entries and its hosts theirs before this store did.
    if (this.ownsNodeHosts && (this.releaseDue || this.shared.releaseDue)) {
      this.releaseInterned();
    }
    this.listeners.forEach((listener) => listener());
    this.revisionsRefreshed$.next();
    this.publishFileChanges(changedFiles);
    return markers;
  }

  /**
   * The number of documents, resolved files, view nodes and host routes that
   * the caches of this store dropped so far. Each of them owns interned
   * nodes.
   */
  private ownerDrops(): number {
    return (
      this.documents.drops +
      this.pageDocuments.drops +
      this.templatesDocuments.drops +
      this.workflowsDocuments.drops +
      this.secretDocuments.drops +
      this.resourcesDocuments.drops +
      this.connectorsDocuments.drops +
      this.connectorsFiles.drops +
      this.resourcesFiles.drops +
      this.workflowFiles.drops +
      this.viewNodes.drops +
      this.hostRoutes.drops
    );
  }

  /**
   * Attaches `host`, a node host built on this store, until the returned
   * function is called. The store calls `host.storeUpdated()` at each update
   * that changed a frame file, and reads the host's entries when it marks
   * its interned nodes ({@link markLiveOwners}). The host calls the returned
   * function at its disposal. A detached host disposed its entries, so the
   * next update that changes a frame file releases the interning table. The
   * store references the host weakly, so a host that is dropped without
   * disposal is collected and counted (`undisposedNodeHostCount`).
   */
  attachNodeHost(host: StoreNodeHost): () => void {
    const attached = new WeakRef(host);
    this.nodeHosts.add(attached);
    return () => {
      if (this.nodeHosts.delete(attached)) {
        this.releaseDue = true;
      }
    };
  }

  /**
   * The attached hosts. Removes the reference to a host that was collected
   * without disposal, whose instances then left without a release.
   */
  private *attachedHosts(): IterableIterator<StoreNodeHost> {
    for (const attached of this.nodeHosts) {
      const host = attached.deref();
      if (host === undefined) {
        this.nodeHosts.delete(attached);
        this.releaseDue = true;
      } else {
        yield host;
      }
    }
  }

  /**
   * Passes each live owner of this store's interned nodes to `mark`: the
   * documents, the resolved connectors, resources and workflows files, the
   * view nodes, the host routes and the route pattern scopes that the caches
   * hold, and the entries of the attached node hosts. A resolved entry that
   * an update retired while a lease is open is in no cache. A node host holds
   * the lease for an instance node that it built in the same synchronous step,
   * and the host passes that instance.
   */
  private markOwners(mark: InternedMark): void {
    const documents: Iterable<InternedHolder>[] = [
      this.documents.values(),
      this.pageDocuments.values(),
      this.templatesDocuments.values(),
      this.workflowsDocuments.values(),
      this.secretDocuments.values(),
      this.resourcesDocuments.values(),
      this.connectorsDocuments.values(),
    ];
    for (const held of documents) {
      for (const document of held) {
        document.markInterned(mark);
      }
    }
    for (const { document, entries } of this.connectorsFiles.values()) {
      document.markInterned(mark);
      for (const { body, parameterized } of entries) {
        mark.node(body);
        mark.value(parameterized);
      }
    }
    for (const { document } of this.resourcesFiles.values()) {
      document.markInterned(mark);
    }
    for (const entry of this.workflowFiles.values()) {
      const { document, workflows } = entry.value;
      document.markInterned(mark);
      for (const resolution of workflows.values()) {
        if ('workflow' in resolution) {
          resolution.workflow.markInterned(mark);
        }
      }
    }
    for (const entry of this.viewNodes.values()) {
      mark.node(entry.value.view);
    }
    // The route record of a host route is data.
    for (const { invocation } of this.hostRoutes.values()) {
      mark.node(invocation);
    }
    for (const { built } of this.routePatterns.values()) {
      if (built !== null) {
        mark.value(built.where);
        mark.value(built.predicates);
      }
    }
    for (const host of this.attachedHosts()) {
      host.markEntries(mark);
    }
  }

  /**
   * Passes each live owner of the interned nodes of this store and of its
   * `shared` member to `mark`, a mark of {@link interning}. It deletes
   * nothing.
   * @throws {TypeError} on a `shared` member, whose owners are part of the
   *   live owners of the store that created it.
   */
  markLiveOwners(mark: InternedMark): void {
    this.assertOwnsTable();
    this.markOwners(mark);
    if (this.shared !== this) {
      this.shared.markOwners(mark);
    }
  }

  /**
   * Marks the interned nodes and syntaxes that the live owners reach
   * ({@link markLiveOwners}), deletes every other entry of
   * {@link interning}, and returns the number of deleted entries. An update
   * calls it when an owner left since the latest release. A released node
   * stays usable: an owner that the mark did not reach, such as a
   * computation in flight that stores a node in an owner afterwards, keeps
   * its nodes, and a later build of an equal body stores a second node.
   * @throws {TypeError} on a `shared` member.
   */
  releaseInterned(): number {
    const mark = this.interning.mark();
    this.markLiveOwners(mark);
    this.releaseDue = false;
    this.shared.releaseDue = false;
    return this.interning.release(mark);
  }

  /** @throws {TypeError} on a `shared` member, which marks and releases through the store that created it. */
  private assertOwnsTable(): void {
    if (!this.ownsNodeHosts) {
      throw new TypeError('A shared member store does not mark or release the interning table.');
    }
  }

  /** Bumps the revision of each route whose dependencies include one of `paths`. */
  private bumpRouteRevisions(paths: ReadonlySet<string>): void {
    for (const [routeId, dependencies] of this.routeDependencies) {
      if (setsIntersect(dependencies, paths)) {
        this.routeRevisions.set(routeId, (this.routeRevisions.get(routeId) ?? 0) + 1);
        this.routeDependencies.delete(routeId);
      }
    }
  }

  private publishFileChanges(paths: ReadonlySet<string>): void {
    if (paths.size > 0) {
      this.changedFiles.next(paths);
    }
  }

  private stateOf(files: FileTree): FrameStoreState {
    const tree: FrameTree = { entries: new Map(), overlays: new Map(), packs: new Map() };
    for (const { path, hash } of files.entries.values()) {
      if (this.selectsFrameFile(path)) {
        frameTreeMapOf(tree, path).set(path, { path, hash });
      }
    }
    return {
      files,
      tree,
      routeTrie: null,
      referenceTrie: null,
      frameDocumentIds: null,
      navTree: null,
      inheritedNavRoutes: new Map(),
      hostedResources: null,
      importGraph: null,
    };
  }

  /**
   * Reads a workspace file for a store-backed runtime expression: at the
   * current tree when the store's selection holds the path, and as the
   * current contents of the path otherwise, so an input outside the frame
   * scope, such as `@data/sample.csv`, reads without being listed. A store
   * without local files refuses a file in a local directory with
   * `LocalDependencyError`.
   */
  async read(path: string): Promise<FileContents> {
    if (!this.includeLocal && isLocalPath(path)) {
      throw new LocalDependencyError(path);
    }
    const [file] = await this.files.current([path], this.reads.signal);
    return file!.contents;
  }

  /** Whether the store's selection covers `path` and the current tree doesn't hold it. */
  private readonly isMissingFile = (path: string): boolean =>
    this.files.selects(path) && !this.state.files.entries.has(path);

  /** Throws `FileNotFoundError` for a path the tree does not hold. */
  private async readFile(path: string): Promise<File> {
    const [file] = await this.files.read([path], this.reads.signal);
    return file!;
  }

  /**
   * Ends the subscription and the reads in flight, drops the subscribers,
   * and disposes the resolved tier: every view node and workflow node in a
   * cache entry, whether or not a lease is open on the entry, and then the
   * node host and the interning table that the store created. A resolved
   * node of an entry that an update retired earlier is disposed when the
   * last lease on the entry is released. Call when the owner of this store
   * is torn down, after it disposed the node hosts that read this store.
   */
  dispose(): void {
    this.disposeEntries(this.viewNodes);
    this.disposeEntries(this.workflowFiles);
    this.hostRoutes.clear();
    this.routePatterns.clear();
    if (this.shared !== this) {
      this.shared.dispose();
    }
    this.unsubscribe?.();
    this.reads.abort();
    this.listeners.clear();
    this.nodeHosts.clear();
    if (this.ownsNodeHosts) {
      this.nodeHost[Symbol.dispose]();
      this.unkeptHost[Symbol.dispose]();
      // A store without an owner created the interning table, whose kept region holds AST fragments.
      this.interning[Symbol.dispose]();
    }
  }

  /** Disposes the entries that `cache` holds and empties it. */
  private disposeEntries<T extends Disposable>(cache: FileDependentCache<NodeHostEntry<T>>): void {
    for (const entry of cache.values()) {
      entry[Symbol.dispose]();
    }
    cache.clear();
  }

  /**
   * Subscribe to store updates, shaped for React's `useSyncExternalStore`:
   * `onStoreChange` fires after an update has bumped the revisions, so a
   * consumer re-reads {@link getRouteRevision} for the `routeId` it displays
   * and re-resolves only if that route changed. Returns an unsubscribe
   * function.
   */
  subscribe(onStoreChange: () => void): () => void {
    this.listeners.add(onStoreChange);
    return () => {
      this.listeners.delete(onStoreChange);
    };
  }

  /**
   * Revision of the route `routeId`. Bumped only when one of the route's
   * recorded dependencies changed in an update; the `getSnapshot` companion to
   * {@link subscribe}. An unrelated route changing leaves it untouched. `0`
   * until the route has been resolved at least once. Callers hold the `routeId`
   * from a prior {@link resolveView} (which returns it); mapping a route path
   * to a `routeId` is their concern.
   */
  getRouteRevision(routeId: string): number {
    return this.routeRevisions.get(routeId) ?? 0;
  }

  /**
   * A never-erroring HMR signal for the route a route path resolves to: emits
   * that route's current {@link getRouteRevision} and re-emits whenever it
   * changes, so when a document it renders, a frame it references, or a
   * templates file it pulls in is edited, added or removed. A `routeId` that
   * matches no frame reports a sentinel distinct from every real revision, so a
   * delete followed by a re-add still ticks. The RxJS companion of
   * {@link subscribe} and {@link getRouteRevision}: the render engine folds
   * this into `@block/frame`'s resolve so an edited frame hot-reloads in place.
   */
  revision$(routeId: string): Observable<number> {
    const segments = parseFrameId(routeId);
    const UNRESOLVED = -1;
    return this.revisionsRefreshed$.pipe(
      map(() => {
        // Sections included: a section is declared inside its page, so it has
        // no revision of its own and an `@block/outlet` resolving one has to
        // re-resolve when that page is edited.
        const match = matchRouteOrSection(this.getRouteTrie(), segments);
        return match ? this.getRouteRevision(match.matchedPath) : UNRESOLVED;
      }),
      distinctUntilChanged(),
      abortableShareReplay(),
    );
  }

  /**
   * A counter bumped by every update that changed a frame file, where
   * {@link getRouteRevision} moves only for the definitions whose dependencies
   * changed. A consumer that caches resolved state reads it before an async
   * resolve and again after: a changed value means files changed while the
   * resolve ran, so the resolved value may be built from stale inputs.
   */
  getInvalidationEpoch(): number {
    return this.invalidationEpoch;
  }

  /**
   * Records the files the route `routeId` depends on, with the overlay paths
   * of each. Every route depends on the deployment settings file.
   */
  private recordRouteDependencies(routeId: string, paths: Iterable<string>): void {
    this.routeDependencies.set(routeId, withOverlayPaths([...paths, DEPLOYMENT_SETTINGS_PATH]));
  }

  /**
   * The settings that the deployment settings file of the store's files
   * records, or `null` when the files hold none. Every view node the store
   * builds carries them.
   */
  deploymentSettings(): Promise<DeploymentSettings | null> {
    const store = this.shared;
    return store.settingsFiles.load(DEPLOYMENT_SETTINGS_PATH, async () => ({
      value: store.files.tree.entries.has(DEPLOYMENT_SETTINGS_PATH)
        ? parseDeploymentSettings(await store.readFile(DEPLOYMENT_SETTINGS_PATH))
        : null,
      paths: [DEPLOYMENT_SETTINGS_PATH],
    }));
  }

  /** The view invocation of `routePath`: its parameterized view bound to the route's values. */
  async getRouteInvocation(
    routePath: string,
    params: Record<string, string> = {},
  ): Promise<ViewInvocationNode> {
    return (await this.resolveView(routePath, params)).page.invocation;
  }

  /**
   * Resolves a concrete frame URL to the facts of its page and the
   * breadcrumb chain. `page` holds the document the page renders against (the
   * matched leaf), the view invocation (the view bound to the route params),
   * the route and the bound params. `title` is the route's own name and the
   * document carries its page (via {@link pageOf}), so a caller needs neither
   * to read the raw definition.
   *
   * `page.route.frameId` is the leaf's frame id; `page.params` are the
   * frame params — path params plus the chain's *declared* query params
   * (undeclared query params are url_state view state and are excluded).
   * `breadcrumbs` are the ancestor frame nodes (leaf excluded), each already
   * loaded.
   *
   * Validates every frame in the route chain and every transitive
   * `view`-ref before compiling.
   */
  async resolveView(
    routePath: string,
    params: Record<string, string> = {},
  ): Promise<ResolvedFrameView> {
    const match = await this.resolveRoute(routePath);
    // The dependencies are recorded in a `finally`, from the route's own files
    // up, so a frame whose file fails to load or whose view fails to compile
    // still tracks them. Without this a failed resolve records nothing, its
    // prior set was already dropped by the bump that surfaced the break, and
    // the fix would not bump the revision, so the frame could never re-resolve
    // in place. The full set, with the view-ref and template closures,
    // replaces the baseline on success. A frame-served route renders nothing;
    // the page that would serve it is not on disk, so tracking its candidate
    // paths is what makes authoring that page reload the open route. The
    // baseline includes the hosted resources paths of the chain's frames, and
    // a failed compile adds those of the frames the view imports, so fixing a
    // resources file that broke the compile reloads the route.
    const absentPaths = candidateRoutePaths(match);
    const chainResourcePaths = match.chain.flatMap((entry) =>
      this.hostedResourcesPaths(entry.frameDocumentId),
    );
    let dependencyPaths: Iterable<string> = [
      ...match.chain.map((entry) => entry.framePath),
      ...(match.pagePath === undefined ? [] : [match.pagePath]),
      ...absentPaths,
      ...chainResourcePaths,
    ];
    try {
      const route = await this.resolveFrame({ frame: { id: routePath, query: params } });
      const chainPaths = [
        ...new Set([...route.chain.map((node) => node.document.path), ...route.scopePaths]),
      ];
      dependencyPaths = dependencyPathsFrom({
        rootDoc: route.rootDoc,
        chainPaths,
        absentPaths,
        resourcePaths: chainResourcePaths,
      });
      const [{ viewNode, invocation }, closure] = await Promise.all([
        this.bindRouteView(route),
        this.loadTemplateClosure(route.rootDoc),
      ]);
      dependencyPaths = dependencyPathsFrom({
        rootDoc: route.rootDoc,
        chainPaths,
        viewGraph: Array.from(viewNode.closure.values(), ({ document }) => document),
        templateSources: closure.sources,
        absentPaths,
        resourcePaths: resourcePathsOf(viewNode),
      });

      // Breadcrumbs are the chain's frames excluding the rendered leaf itself
      // (the frame at the leaf's route, when there is one); a page-served leaf
      // keeps its whole frame chain as ancestors.
      const breadcrumbs = route.chain
        .filter(({ entry }) => entry.frameId !== route.frameId)
        .map(({ entry, title }) => ({
          frameId: entry.frameId,
          params: entry.params,
          title,
          rendersPage: entry.pagePath !== undefined,
        }));

      // Only the root document's page renders (overrides replace it rather
      // than merge), so the render-module set is that document's own types
      // unioned with those of every template the closure *contributes* — its
      // `templates` subtree, not a host file's whole (unrendered) page.
      const usedTypes = renderUsedTypes(route.rootDoc, closure.sources);

      return {
        page: {
          document: route.rootDoc,
          invocation,
          contextDocuments: closure.sources,
          route: runtimeRouteOf(route),
          stateKey: route.frameId,
          params: route.params,
          settings: route.settings,
          local: route.local,
          pageId: pageIdOf(route.rootDoc),
        },
        matchedPath: route.matchedPath,
        title: route.title,
        breadcrumbs,
        usedTypes,
      };
    } catch (error) {
      dependencyPaths = [...dependencyPaths, ...(await this.importedResourcesPaths(match))];
      throw error;
    } finally {
      this.recordRouteDependencies(match.matchedPath, dependencyPaths);
    }
  }

  /**
   * The hosted resources paths of the frames the view source of `match` imports,
   * directly or through other imports. The walk reads frame documents and
   * doesn't compile, so it finds the frames of a compile that failed in an
   * import. A frame that fails to load ends the walk there; the result is empty
   * when the view source itself fails to load.
   */
  private async importedResourcesPaths(match: RouteMatch): Promise<string[]> {
    const viewSource = match.chain[match.chain.length - 1];
    if (viewSource === undefined) {
      return [];
    }
    try {
      const document = await this.loadDocument(viewSource.frameDocumentId);
      const graph = await this.loadViewGraph(viewSource.frameDocumentId, document, new Set());
      return [...graph.keys()].flatMap((frame) => this.hostedResourcesPaths(frame));
    } catch {
      return [];
    }
  }

  /**
   * Resolve a route path to its renderable content. A `.md` path is a file
   * (see {@link resolveFile}); anything else is a frame/page view (see
   * {@link resolveView}). This is the entry point the route host calls; it is
   * the one place that knows a route may resolve to something other than a
   * frame. Markdown is the only file type routed today.
   *
   * A path naming a section resolves to the view of the page that declares it,
   * with the section reported alongside: the page is what renders, and the
   * section fills its `@block/outlet`. The descent runs first because it names
   * the route whose view to resolve, and it loads the frame chain and the page
   * on the way, so the {@link resolveView} behind it reads from warm caches.
   */
  async resolveRenderable(
    routePath: string,
    params: Record<string, string> = {},
  ): Promise<RouteResolution> {
    if (routePath.endsWith(`.${MARKDOWN_EXTENSION}`)) {
      return { kind: 'file', ...(await this.resolveFile(routePath, params)) };
    }
    const { host, section } = await this.resolveRouteDescent(routePath);
    return {
      kind: 'frame',
      section,
      ...(await this.resolveView(host.frameId, params)),
    };
  }

  /**
   * Resolve a file route path to its contents. The file read and the
   * nearest-frame view-context resolution run concurrently; the surrounding
   * frame is best-effort — a missing one (no frame in the chain, or one that
   * 404s) just means the file renders on its own, while any other resolution
   * failure (e.g. a malformed ancestor frame) propagates.
   *
   * Throws {@link FileNotFoundError} when no file exists at the path — it is a
   * missing file, not a missing frame.
   *
   * The file's dependencies (itself plus its route-chain frames) are recorded
   * under its route, so editing the file — or an ancestor frame — bumps its
   * {@link getRouteRevision} and re-renders it, exactly like a frame.
   */
  private async resolveFile(
    routePath: string,
    params: Record<string, string>,
  ): Promise<ResolvedFileView> {
    const match = await this.resolveRoute(routePath).catch((error: unknown) => {
      // No route matched a file path: the file doesn't exist.
      if (FrameNotFoundError.is(error)) {
        throw new FileNotFoundError(`No file at "${routePath}"`);
      }
      throw error;
    });
    const filePath = match.filePath;
    if (filePath === undefined) {
      // A file path that matched a non-file leaf is degenerate; no file here.
      throw new FileNotFoundError(`No file at "${routePath}"`);
    }
    const viewSource = match.chain[match.chain.length - 1];
    const [file, context] = await Promise.all([
      this.readFile(filePath),
      viewSource === undefined
        ? Promise.resolve(null)
        : this.resolveView(viewSource.frameId, params).catch((error: unknown) => {
            if (FrameNotFoundError.is(error)) {
              return null;
            }
            throw error;
          }),
    ]);

    const text = textContents(file.contents);
    const templates = await this.loadNotebookTemplates(filePath, text);
    this.recordRouteDependencies(match.matchedPath, [
      filePath,
      ...match.chain.map((entry) => entry.framePath),
      ...templates.map((source) => source.fileId),
    ]);

    return {
      matchedPath: match.matchedPath,
      path: filePath,
      title: filePath.slice(filePath.lastIndexOf('/') + 1),
      text,
      context,
    };
  }

  /**
   * Loads template files referenced by `block` cells in the notebook at
   * workspace path `path`, including files referenced by those templates.
   * Relative refs resolve against the notebook's directory.
   *
   * Adds the notebook and loaded templates to the route dependencies, so an
   * edit changes {@link getRouteRevision}.
   *
   * Throws {@link FileNotFoundError} when no file exists at `path`.
   */
  async resolveNotebookTemplates(path: string): Promise<ContextDocument[]> {
    const file = await this.readFile(path);
    const templates = await this.loadNotebookTemplates(path, textContents(file.contents));
    this.addTemplateDependencies(path, templates);
    return templates;
  }

  /**
   * Loads the template file at workspace path `fileId` and the template files
   * it references, transitively, for `@block/use_lazy` and `@expr/use_lazy`.
   *
   * Adds the loaded files to the dependencies of route `pathToFileId(fileId)`,
   * so an edit changes {@link getRouteRevision} for that id.
   *
   * Throws {@link TemplateFileNotFoundError} when no template file exists at
   * `fileId`.
   */
  async resolveTemplateFile(fileId: string): Promise<ContextDocument[]> {
    const templates = await (isLocalPath(fileId) ? this : this.shared).loadTemplateSources(
      [fileId],
      this.getFrameTree(),
      new Set(),
      null,
    );
    this.addTemplateDependencies(fileId, templates);
    if (!templates.some((source) => source.fileId === fileId)) {
      throw new TemplateFileNotFoundError(fileId);
    }
    return templates;
  }

  /**
   * Adds the file at `path` and `templates` to the dependencies of route
   * `pathToFileId(path)`, so an edit to one of them changes its revision.
   */
  private addTemplateDependencies(path: string, templates: readonly ContextDocument[]): void {
    const routeId = pathToFileId(path);
    this.routeDependencies.set(
      routeId,
      new Set([
        ...(this.routeDependencies.get(routeId) ?? []),
        ...withOverlayPaths([path, ...templates.map((source) => source.fileId)]),
      ]),
    );
  }

  /** Loads the template files referenced by cells in notebook `text`. */
  private loadNotebookTemplates(path: string, text: string): Promise<ContextDocument[]> {
    return (isLocalPath(path) ? this : this.shared).loadTemplateSources(
      notebookTemplateFiles(text, path),
      this.getFrameTree(),
      new Set(),
      null,
    );
  }

  /**
   * Loads `frameDocumentId` and resolves its view node from the view nodes
   * of its imports. The result has no route scope applied; callers read it
   * under a scope with `ViewNode.parameterize`.
   *
   * The store caches the view node per frame id and revision. A local frame
   * that imports a shared frame uses the shared store's view node. The view
   * node depends on both candidate paths and overlays for every frame in the
   * import closure.
   *
   * Throws {@link FrameNotFoundError} when the frame does not exist and
   * {@link ViewResolutionError} with kind `cyclic_frame` for an import cycle.
   */
  getViewNode(frameDocumentId: string): Promise<ViewNode> {
    const path = findFramePath(this.state.tree, frameDocumentId);
    if (path !== undefined && this.sharedLoads(path)) {
      return this.shared.getViewNode(frameDocumentId);
    }
    const loading = this.viewNodes.load(frameDocumentId, async () => {
      this.nodeHost.assertLive();
      const [document, hosted, settings] = await Promise.all([
        this.loadDocument(frameDocumentId),
        this.hostedResourcesOf(frameDocumentId),
        this.deploymentSettings(),
      ]);
      const view = await resolveViewNode(
        document,
        (name) => this.importedViewNode(frameDocumentId, document, name),
        this.dialect,
        hosted,
        settings,
        this.nodeHost,
      );
      const paths = [
        ...withOverlayPaths([...view.closure.keys()].flatMap((id) => getFramePaths(id))),
        ...resourcePathsOf(view),
        DEPLOYMENT_SETTINGS_PATH,
      ];
      // The view node reads the view nodes of its imports and the published
      // view of its frame, so its entry keeps their entries undisposed. A
      // view node that an update retired during this resolution gives no
      // lease, and the same update keeps this entry out of the cache.
      const published = publishedViewOf(hosted);
      const reads = [...view.imports.values(), ...(published === undefined ? [] : [published])]
        .map((read) => this.leaseView(read))
        .filter((lease): lease is NodeHostLease => typeof lease === 'object');
      return { value: new NodeHostEntry(new ResolvedView(view, reads)), paths };
    });
    return loading.then((entry) => {
      if (this.viewNodes.kept(frameDocumentId) === entry) {
        return entry.value.view;
      }
      // An update during the resolution kept the entry out of the cache, or
      // an update after it retired the entry. Only this load holds an entry
      // that the cache did not keep, so it retires the entry and reads the
      // view node of the new files.
      entry.retire();
      return this.getViewNode(frameDocumentId);
    });
  }

  /**
   * Opens a lease on the cache entry of `view` in this store or its `shared`
   * member. While the lease is open, an update that retires the entry leaves
   * `view` and the view nodes it reads undisposed. A node host takes one
   * lease for each instance node that it builds from `view` and releases the
   * lease when it disposes the instance.
   *
   * Returns `'retired'` for a view node of this store whose entry an update
   * retired: the caller resolves the view again. Returns `'unheld'` for a
   * view node that code outside the store built.
   */
  leaseView(view: ViewNode): ResolvedNodeLease {
    if (view.host !== this.nodeHost) {
      return 'unheld';
    }
    return this.viewEntryOf(view)?.lease() ?? 'retired';
  }

  /**
   * The entry in service that holds `view`, in this store or its `shared`
   * member. {@link getViewNode} keys an entry by the ID it was asked for,
   * which is the frame ID of the view or that ID with `/index`.
   */
  private viewEntryOf(view: ViewNode): NodeHostEntry<ResolvedView> | undefined {
    for (const id of [view.frame, `${view.frame}/index`]) {
      const entry = this.viewNodes.kept(id);
      if (entry?.value.view === view) {
        return entry;
      }
    }
    return this.shared === this ? undefined : this.shared.viewEntryOf(view);
  }

  /**
   * The view node of the frame `name` that `document`, the frame `frame`,
   * imports. Throws {@link LocalDependencyError} at once for a shared document
   * that imports a local frame, and a `cyclic_frame`
   * {@link ViewResolutionError} at once for an import that waits for `frame`.
   * Rejects with a {@link FrameNotFoundError} located at the import when no
   * frame `name` exists.
   */
  private importedViewNode(
    frame: string,
    document: MergedDocument<'frame_definition'>,
    name: string,
  ): Promise<ViewNode> {
    if (!document.local && this.isLocalFrame(name)) {
      throw new LocalDependencyError(name, document.path);
    }
    return this.importWaits
      .wait(frame, name, () => this.getViewNode(name))
      .catch((error: unknown) => {
        // A missing frame further down the closure is already located at the
        // import that names it.
        if (FrameNotFoundError.is(error) && error.importedBy === null) {
          throw new FrameNotFoundError(name, {
            cause: error,
            importedBy: { document, pointer: `/view/imports/${escapePointerSegment(name)}` },
          });
        }
        throw error;
      });
  }

  /** Returns a route's view source, declared params, and merged settings. */
  async resolveRoutePlan(
    routeId: string,
  ): Promise<{ viewSourceId: string; params: FrameParam[]; settings: FrameSettings }> {
    // Sections included: a section renders against its page's view and binds
    // the same chain params, so a caller holding one gets the plan it renders
    // under rather than a "no such route".
    const match = await this.resolveRouteOrSection(routeId);
    const viewSource = match.chain[match.chain.length - 1];
    if (viewSource === undefined) {
      throw new PageViewSourceError(match.matchedPath, match.pagePath ?? routeId);
    }
    const [documents, pageDoc] = await Promise.all([
      Promise.all(match.chain.map((entry) => this.loadDocument(entry.frameDocumentId))),
      match.pageId === undefined ? undefined : this.loadPageDocument(match.pageId),
    ]);
    if (this.includeLocal && !isLocalRoute(match)) {
      return this.shared.resolveRoutePlan(routeId);
    }
    const byName = new Map<string, FrameParam>();
    for (const document of documents) {
      for (const param of document.definitionNode.view.params) {
        byName.set(param.name, param);
      }
    }
    return {
      viewSourceId: viewSource.frameDocumentId,
      params: [...byName.values()],
      settings: foldRouteSettings(
        documents.map((document) => document.definition.settings),
        pageDoc?.definition.settings,
      ),
    };
  }

  /**
   * The view of the frame `viewSourceId` as a lookup reads it for the
   * unresolved instances of the route `routeId`, and the comparisons the
   * lookup applies. The view binds the route's fixed params as placeholders
   * without comparing them and applies the `scope.where` of the chain's
   * frames whose routes have no unbound param. `equals` compares each fixed
   * param with its declared column, respecting `scope.inherit` cuts; the
   * lookup applies it outside the table CTEs. The scope is built once.
   */
  async resolveSharedView(
    viewSourceId: string,
    routeId: string,
  ): Promise<{ view: ViewInvocationNode; equals: Readonly<Record<string, string>> }> {
    const match = await this.resolveRouteOrSection(routeId);
    const entries = matchScopeChain(this.getRouteTrie(), parseFrameId(match.frameId));
    const [loaded, documents] = await Promise.all([
      this.getViewNode(viewSourceId),
      Promise.all(entries.map((entry) => this.loadDocument(entry.frameDocumentId))),
    ]);
    // An update while the documents loaded retires the view node, which is
    // then resolved again. Each pass follows such an update.
    let viewNode = loaded;
    while (this.viewEntryOf(viewNode) === undefined) {
      viewNode = await this.getViewNode(viewSourceId);
    }
    // The `scope.inherit` cut is found over the whole chain first: a frame that
    // cuts may itself bind a placeholder and drop out below, and the frames
    // above it must still stay out.
    const cut = inheritCut(documents.map((document) => document.definition));
    const bound = splitBoundParams(match.params).bound;
    const compared = routeScopeShape(documents, bound, bound);
    const scope = viewScope(viewNode.cached, {
      params: {},
      bindings: compared.bindings,
      where: documents.flatMap((document, index) =>
        index >= cut &&
        splitBoundParams(entries[index]!.params).unbound.length === 0 &&
        document.definitionNode.scopeWhere !== undefined
          ? [document.definitionNode.scopeWhere]
          : [],
      ),
    });
    return {
      view: new ViewInvocationNode(
        viewNode.parameterize(scope),
        invocationValuesFor(bound, bound, {
          frameId: match.frameId,
          hostFrameId: sharedHostFrameId(match),
        }),
      ),
      equals: Object.fromEntries(
        Object.entries(compared.params).map(([name, { column }]) => [column, bound[name]!]),
      ),
    };
  }

  /** Returns the merged settings for `routeId` without compiling its view. */
  async resolveSettings(routeId: string): Promise<FrameSettings> {
    return (await this.resolveRoutePlan(routeId)).settings;
  }

  /**
   * The transitive set of workspace file paths a routable target (a frame or
   * page route) depends on: its route-chain frames, the frame/page file it
   * renders, the view-ref (`from.frame`) closure of its view source, and its
   * template (`@block/use` / `@expr/use`) closure — assembled by the same
   * {@link dependencyPathsFrom} {@link resolveView} records for HMR, but
   * computed **param-free** so it is safe for parameterized frames (no
   * required-param binding, no compile).
   *
   * Inverting this over every routable target yields the reverse index that
   * decides which frames an edited file affects (see
   * {@link resolveAffectedTargets}). Shared documents load through the store's
   * cache, so overlapping closures don't re-read.
   *
   * Throws {@link FrameNotFoundError} when `routeId` matches no routable leaf.
   */
  async getRouteDependencies(routeId: string): Promise<Set<string>> {
    const match = await this.resolveRoute(routeId);
    const viewSource = match.chain[match.chain.length - 1];

    // Load the view-source frame and (when page-served) the page file together;
    // the rendered root is the page file, else the view-source frame. The view
    // source is loaded once here and reused for the view graph below.
    const [viewSourceDoc, pageDoc] = await Promise.all([
      viewSource !== undefined ? this.loadDocument(viewSource.frameDocumentId) : undefined,
      match.pageId !== undefined ? this.loadPageDocument(match.pageId) : undefined,
    ]);
    const rootDoc = pageDoc ?? viewSourceDoc;

    const viewPaths = new Set<string>();
    const [viewGraph, templatePaths] = await Promise.all([
      viewSource !== undefined && viewSourceDoc !== undefined
        ? this.loadViewGraph(viewSource.frameDocumentId, viewSourceDoc, viewPaths)
        : new Map<string, MergedDocument<'frame_definition'>>(),
      rootDoc !== undefined
        ? this.loadTemplateClosure(rootDoc).then((closure) => closure.requested)
        : [],
    ]);

    const scopeChain = matchScopeChain(this.getRouteTrie(), parseFrameId(match.frameId));
    return dependencyPathsFrom({
      rootDoc,
      chainPaths: [...new Set([...match.chain, ...scopeChain].map((entry) => entry.framePath))],
      viewGraph: viewGraph.values(),
      absentPaths: [...candidateRoutePaths(match), ...viewPaths, ...templatePaths],
      resourcePaths: [...viewGraph.keys()].flatMap((frame) => this.hostedResourcesPaths(frame)),
    });
  }

  /**
   * Load a single frame's document by frame id without walking the route
   * chain — returns the document at exactly that id, or `null` when no frame
   * exists there. Used by callers that want to probe a specific frame id without
   * triggering the route resolution that {@link resolveView} performs.
   */
  async tryGetDocument(
    frameDocumentId: string,
  ): Promise<MergedDocument<'frame_definition'> | null> {
    try {
      return await this.loadDocument(frameDocumentId);
    } catch (error) {
      if (FrameNotFoundError.is(error)) {
        return null;
      }
      throw error;
    }
  }

  /** Whether the tree holds a frame with frame id `frameDocumentId`; reads no contents. */
  hasDocument(frameDocumentId: string): boolean {
    return findFramePath(this.state.tree, frameDocumentId) !== undefined;
  }

  /**
   * Like {@link tryGetDocument} but for a `*.page.json` — returns the page
   * document with page id `pageId`, or `null` when no page exists there.
   */
  async tryGetPageDocument(pageId: string): Promise<MergedDocument<'page_definition'> | null> {
    try {
      return await this.loadPageDocument(pageId);
    } catch (error) {
      if (FrameNotFoundError.is(error)) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Bulk variant of {@link tryGetDocument}: every id that is not cached is read
   * in the same microtask, which a layered working directory serves as one
   * request per layer. An id with no frame maps to `null`, as in
   * `tryGetDocument`; any other read failure rejects, since a malformed frame
   * is not a missing one.
   */
  async tryGetDocuments(
    ids: string[],
  ): Promise<Map<string, MergedDocument<'frame_definition'> | null>> {
    const unique = [...new Set(ids)];
    const documents = await Promise.all(unique.map((id) => this.tryGetDocument(id)));
    return new Map(unique.map((id, index) => [id, documents[index]!]));
  }

  async getTemplateRegistry(
    routePath: string,
    params: Record<string, string> = {},
  ): Promise<TemplateRegistry> {
    const { rootDoc } = await this.resolveFrame({ frame: { id: routePath, query: params } });
    const { sources } = await this.loadTemplateClosure(rootDoc);
    return createTemplateRegistry(rootDoc, sources);
  }

  /**
   * Walk the transitive `@block/use` / `@expr/use` closure reachable
   * from `rootDoc`: a templates file's own templates may reference
   * further files, so we BFS over each document's `refs.templateFiles`
   * (a single-walk byproduct of construction), loading each level's files
   * concurrently. Returns the template `sources` used both to build a
   * {@link TemplateRegistry} and to scope render-module preloading.
   */
  private async loadTemplateClosure(
    rootDoc: RouteDocument,
  ): Promise<{ sources: ContextDocument[]; requested: Set<string> }> {
    const requested = new Set<string>();
    // Private templates are registered from the root document itself.
    return {
      sources: await (rootDoc.local ? this : this.shared).loadTemplateSources(
        rootDoc.refs.templateFiles,
        this.getFrameTree(),
        new Set([rootDoc.path]),
        requested,
      ),
      requested,
    };
  }

  /**
   * Loads the template files in `fileIds` and the template files they
   * reference, transitively. Each file is loaded once, and the files of one
   * level load concurrently. Unless `requested` is `null`, the id of every
   * file looked up is added to it, including files missing from the tree.
   */
  private async loadTemplateSources(
    fileIds: Iterable<string>,
    tree: FrameTree,
    excluded: ReadonlySet<string>,
    requested: Set<string> | null,
  ): Promise<ContextDocument[]> {
    const sources: ContextDocument[] = [];
    const seen = new Set<string>();
    let frontier = [...new Set(fileIds)].map((fileId) => ({ fileId, store: this as FrameStore }));
    while (frontier.length > 0) {
      const requests = frontier.filter(({ fileId, store }) => {
        if (!store.includeLocal && isLocalPath(fileId)) {
          throw new LocalDependencyError(fileId);
        }
        assertTemplateVisibility(fileId, null);
        if (seen.has(fileId) || excluded.has(fileId)) {
          return false;
        }
        seen.add(fileId);
        requested?.add(fileId);
        return true;
      });
      const loaded = await Promise.all(
        requests.map(({ fileId, store }) => store.loadTemplateSourceWithRefs(fileId, tree)),
      );
      const next: typeof frontier = [];
      for (const entry of loaded) {
        if (entry === null) {
          continue;
        }
        sources.push(entry.source);
        const store = entry.local ? this : this.shared;
        next.push(...[...entry.refs].map((fileId) => ({ fileId, store })));
      }
      frontier = next;
    }

    return sources;
  }

  /** Loads a shared template library and the libraries it references. */
  private async loadTemplateSourceWithRefs(
    fileId: string,
    tree: FrameTree,
  ): Promise<{ source: ContextDocument; refs: ReadonlySet<string>; local: boolean } | null> {
    if (!tree.entries.has(fileId)) {
      return null;
    }
    const document = await this.loadTemplatesDocument(fileId);
    return {
      source: contextDocument(fileId, document.definition.templates, document),
      refs: document.refs.templateFiles,
      local: document.local,
    };
  }

  /**
   * The workflows of the `*.workflows.json` file at `path`,
   * each validated and with its template use expanded. The result is cached
   * until the file, or a template, connectors, or secret file one of its
   * workflows reads, is created or changes; a failed resolution is cached
   * with its error. A result with an error caused by a failed read is not
   * cached, because the next load may read the file: {@link unkeptHost} hosts
   * its workflow nodes. A file that an update overtook during its load is
   * returned to the load that started it and not cached: the store grants no
   * lease on its workflow nodes (`'retired'`) and does not dispose them.
   * Validation checks the containing document before resolving its workflows.
   */
  private loadWorkflowFile(
    path: string,
    purpose: 'loading' | 'validation' = 'loading',
  ): Promise<WorkflowFile> {
    const loading = this.workflowFiles.load(path, async () => {
      this.nodeHost.assertLive();
      const document = await this.loadWorkflowsDocument(path);
      if (purpose === 'validation') {
        // checkWorkflowFile collects the cached diagnostics from this same document.
        workflowDocumentSchemaError(document, path);
      }
      const requested = new Set([path]);
      const authored = authoredWorkflows(document);
      const { definitionNode } = document;
      const tree = this.getFrameTree();
      const branchErrors: Error[] = [];
      const resolutions = await Promise.all(
        (document.syntaxError() !== null || authored === undefined
          ? []
          : Object.entries(authored)
        ).map(async ([name, definition]): Promise<[string, PendingWorkflowResolution]> => {
          const attemptedConnectorsFiles = new Set<string>();
          try {
            const node = definitionNode.definitions.get(name);
            if (node === undefined) {
              // Only an entry that is no object has no node, and it fails the schema.
              throw authoredWorkflowDefinitionError(definition);
            }
            const check = this.validatesSchema
              ? definitionNode.entryCheck(node, checkAuthoredWorkflowDefinition)
              : undefined;
            if (check !== undefined && 'error' in check) {
              throw check.error;
            }
            const authoredDefinition =
              check === undefined ? (definition as AuthoredWorkflowDefinition) : check.definition;
            const { connectorErrors, ...resolution } = await this.resolveWorkflow(
              authoredDefinition,
              node,
              tree,
              document,
              requested,
              attemptedConnectorsFiles,
            );
            for (const error of connectorErrors) {
              branchErrors.push(
                new WorkflowConnectorReferenceError(workflowRef(path, name), error.ref, error),
              );
            }
            const secretPaths = workflowSecretPaths(resolution.definition, document.path);
            const requiredSecrets = new Set(
              workflowSecretPaths(resolution.definition, document.path, 'execution'),
            );
            const secretStore = document.local ? this : this.shared;
            let requiredSecretError: Error | null = null;
            const loadedSecrets = await Promise.all(
              secretPaths.map(async (secretPath) => {
                requested.add(secretPath);
                try {
                  const secret = await secretStore.loadSecretDocument(secretPath);
                  return [secretPath, structuredClone(secret.definition)] as const;
                } catch (error) {
                  branchErrors.push(
                    new WorkflowSecretReferenceError(workflowRef(path, name), secretPath, error),
                  );
                  if (requiredSecrets.has(secretPath)) {
                    requiredSecretError ??= ensureError(error);
                  }
                  // An unpinned branch credential fails at dispatch without stopping detection.
                  return null;
                }
              }),
            );
            if (requiredSecretError !== null) {
              throw requiredSecretError;
            }
            const secrets = loadedSecrets.filter((secret) => secret !== null);
            const resolved =
              secrets.length === 0
                ? resolution.definition
                : { ...resolution.definition, secret_sources: Object.fromEntries(secrets) };
            const files = {
              ref: this.runWorkflowRef(path, name),
              contextDocuments: resolution.contextDocuments,
              connectors: resolution.connectors,
            };
            return [name, { resolved: { definition: resolved, node: resolution.node, files } }];
          } catch (error) {
            return [
              name,
              { error: ensureError(error), connectorsFiles: [...attemptedConnectorsFiles] },
            ];
          }
        }),
      );
      const transient =
        branchErrors.some(failedRead) ||
        resolutions.some(([, resolution]) => 'error' in resolution && failedRead(resolution.error));
      // The cache does not keep a transient file, so no entry holds its workflow nodes.
      const host = transient ? this.unkeptHost : this.nodeHost;
      const workflows = new Map(
        resolutions.map(([name, resolution]): [string, WorkflowResolution] => [
          name,
          'error' in resolution
            ? resolution
            : {
                workflow: new WorkflowNode(
                  resolution.resolved.definition,
                  resolution.resolved.node,
                  resolution.resolved.files,
                  host,
                ),
              },
        ]),
      );
      const entry = new NodeHostEntry<WorkflowFile>({
        document,
        workflows,
        branchErrors,
        dependencies: [...requested],
        [Symbol.dispose]: () => {
          for (const resolution of workflows.values()) {
            if ('workflow' in resolution) {
              resolution.workflow[Symbol.dispose]();
            }
          }
        },
      });
      const paths = withOverlayPaths(requested);
      return transient ? { transient: entry, paths } : { value: entry, paths };
    });
    return loading.then((entry) => entry.value);
  }

  /**
   * Expands one authored workflow's template use and pins the
   * connectors it calls. A connector the execution calls must resolve; a
   * connector only a branch calls is reported in `connectorErrors` and fails
   * at dispatch. Returns the definition with the template sources it reads,
   * the node the workflow executes, and the loaded documents those sources
   * come from.
   */
  private async resolveWorkflow(
    authored: AuthoredWorkflowDefinition,
    node: WorkflowDefinitionNode,
    tree: FrameTree,
    document: MergedDocument<'workflows_file_definition'>,
    requested: Set<string>,
    attemptedConnectorsFiles: Set<string>,
  ): Promise<{
    definition: WorkflowDefinition;
    node: WorkflowDefinitionNode | WorkflowInvocationNode;
    contextDocuments: readonly ContextDocument[];
    /** The resolved entries of the connectors the definition pins, by ref. */
    connectors: ReadonlyMap<string, ResolvedConnectorEntry>;
    connectorErrors: readonly ConnectorReferenceError[];
  }> {
    const resolved = await this.resolveWorkflowDefinition(
      authored,
      node,
      tree,
      document,
      requested,
    );
    const execute = withoutWorkflowBranches(resolved.node.execute);
    const branches = Object.values(workflowBranches(resolved.definition)).map(lowerThen);
    const store = document.local ? this : this.shared;
    const contextDocuments = [...resolved.contextDocuments];
    const sources = new Map(contextDocuments.map((source) => [source.fileId, source.templates]));
    const loaded = new Set([document.path, ...sources.keys()]);
    const connectorErrors: ConnectorReferenceError[] = [];
    const pinned: Record<string, PinnedConnector> = {};
    const connectors = new Map<string, ResolvedConnectorEntry>();
    // Connectors are pinned in waves: the refs the execution reaches, then the
    // refs each pinned connector's body and configuration reach, until none are
    // new. A connector the execution reaches must resolve and be enabled; one
    // only a branch reaches is reported and fails at dispatch.
    const pin = async (roots: readonly unknown[], rootPath: string, required: boolean) => {
      let wave = reachableConnectorRefs(roots, rootPath, sources).filter((ref) => !(ref in pinned));
      while (wave.length > 0) {
        const results = await Promise.all(
          wave.map(async (ref) => {
            const parsed = parseConnectorRef(ref);
            if (parsed !== null) {
              attemptedConnectorsFiles.add(parsed.fileId);
            }
            try {
              const { entry, templateFiles } = await store.resolveConnector(ref, requested);
              if (!entry.connector.enabled) {
                throw new ConnectorReferenceError(ref, DISABLED_CONNECTOR_REASON);
              }
              return { ref, entry, templateFiles };
            } catch (error) {
              const failure = ConnectorReferenceError.is(error)
                ? error
                : new ConnectorReferenceError(ref, ensureError(error).message, { cause: error });
              if (required) {
                throw failure;
              }
              connectorErrors.push(failure);
              return null;
            }
          }),
        );
        const next: string[] = [];
        for (const result of results) {
          if (result === null) {
            continue;
          }
          // Templates a connector body uses must be in the run's registry too.
          const extra = withTemplates(
            await store.loadTemplateSources(result.templateFiles, tree, loaded, requested),
          );
          for (const source of extra) {
            contextDocuments.push(source);
            sources.set(source.fileId, source.templates);
            loaded.add(source.fileId);
          }
          const { execute: body, params, path } = result.entry.connector;
          pinned[result.ref] = result.entry.connector;
          connectors.set(result.ref, result.entry);
          next.push(
            ...reachableConnectorRefs([body, params], path, sources).filter(
              (ref) => !(ref in pinned) && !next.includes(ref),
            ),
          );
        }
        wave = next;
      }
    };
    await pin([execute], document.path, true);
    await pin(branches, document.path, false);
    if (Object.keys(pinned).length === 0 && connectorErrors.length === 0) {
      return { ...resolved, connectors, connectorErrors };
    }
    const templateSources = templateSourcesOf(withTemplates(contextDocuments));
    return {
      definition: {
        ...resolved.definition,
        ...(templateSources.length === 0 ? {} : { template_sources: templateSources }),
        connector_sources: pinned,
      },
      node: resolved.node,
      contextDocuments,
      connectors,
      connectorErrors,
    };
  }

  /**
   * Expands the template use of the authored workflow `definition`, whose
   * definition node is `node`. Returns the definition with the template
   * sources it reads, the node the workflow executes, and the loaded documents
   * those sources come from. An entry with an `execute` executes its own node.
   * An entry with a `use` executes the node its template's document built, or
   * an invocation of that node with the params of the use.
   */
  private async resolveWorkflowDefinition(
    definition: AuthoredWorkflowDefinition,
    node: WorkflowDefinitionNode,
    tree: FrameTree,
    document: MergedDocument<'workflows_file_definition'>,
    requested: Set<string>,
  ): Promise<{
    definition: WorkflowDefinition;
    node: WorkflowDefinitionNode | WorkflowInvocationNode;
    contextDocuments: readonly ContextDocument[];
  }> {
    const { use } = node;
    const fileIds =
      use === null ? document.refs.templateFiles : [use.fileId, ...document.refs.templateFiles];
    const sources = await (document.local ? this : this.shared).loadTemplateSources(
      [...fileIds].filter((fileId) => fileId !== document.path),
      tree,
      new Set([document.path]),
      requested,
    );
    // The workflows file's own document comes first. A run reads the query
    // definition nodes of its steps from it, whether or not it declares templates.
    sources.unshift(contextDocument(document.path, document.definition.templates, document));
    const contextDocuments = sources;
    const templateSources = templateSourcesOf(withTemplates(sources));
    if (!('use' in definition)) {
      const resolved = { ...definition, schedule: resolveWorkflowSchedule(definition.schedule) };
      return {
        definition:
          templateSources.length === 0
            ? resolved
            : { ...resolved, template_sources: templateSources },
        node,
        contextDocuments,
      };
    }
    return {
      ...resolveWorkflowTemplate(definition, node, document, sources, templateSources, {
        validate: this.validatesSchema,
      }),
      contextDocuments,
    };
  }

  private static readonly frameFiles: OverlaidFiles<'frame_definition'> = {
    overlay: frameOverlay,
    cache: (store) => store.documents,
    resolvePath: resolveFramePath,
    candidates: getFramePaths,
  };
  private static readonly pageFiles: OverlaidFiles<'page_definition'> = {
    overlay: pageOverlay,
    cache: (store) => store.pageDocuments,
    resolvePath: resolvePagePath,
    candidates: getPagePaths,
  };
  private static readonly templatesFiles: OverlaidFiles<'templates_file_definition'> = {
    overlay: templatesOverlay,
    cache: (store) => store.templatesDocuments,
    ...KEYED_BY_PATH,
  };
  private static readonly workflowsFiles: OverlaidFiles<'workflows_file_definition'> = {
    overlay: workflowsOverlay,
    cache: (store) => store.workflowsDocuments,
    ...KEYED_BY_PATH,
  };
  private static readonly resourcesFiles: OverlaidFiles<'resources_file_definition'> = {
    overlay: resourcesOverlay,
    cache: (store) => store.resourcesDocuments,
    ...KEYED_BY_PATH,
  };
  private static readonly connectorsFiles: OverlaidFiles<'connectors_file_definition'> = {
    overlay: connectorsOverlay,
    cache: (store) => store.connectorsDocuments,
    ...KEYED_BY_PATH,
  };

  /**
   * Loads the document of the file that `key` names and applies its overlays
   * in order, validating each overlay when schema validation is enabled.
   * Concurrent calls for one key share one read. The cache entry depends on
   * the overlay paths of every candidate path, which are computed on a cache
   * miss only. The path is resolved from the current tree again when a failed
   * load retries. A shared file is the document of the shared store.
   */
  private loadOverlaid<K extends DocumentKindName>(
    files: OverlaidFiles<K>,
    key: string,
  ): Promise<MergedDocument<K>> {
    return files.cache(this).load(key, async () => {
      const state = this.state;
      const path = files.resolvePath(state.tree, key);
      const paths = withOverlayPaths(files.candidates(key));
      if (this.sharedLoads(path)) {
        return { value: await this.shared.loadOverlaid(files, key), paths };
      }
      if (this.base !== null && this.baseLoads(this.base, path)) {
        return { value: await this.base.loadOverlaid(files, key), paths };
      }
      try {
        const { baseText, overlays } = await this.readBaseWithOverlay(path, state);
        const options = { schemaValidation: this.validatesSchema };
        return {
          value: overlays.reduce(
            (document, overlay) =>
              applyOverlay(files.overlay, document, overlay.text, overlay.path, options),
            MergedDocument.fromText(files.overlay.kind, baseText, {
              path,
              cached: this.interning.cached,
            }),
          ),
          paths,
        };
      } catch (error) {
        throw toFrameLoadFailure(key, path, error);
      }
    });
  }

  /** `fileId` is a fully-qualified workspace path (`@frames/...`); it is both the cache key and the path read. */
  private loadTemplatesDocument(
    fileId: string,
  ): Promise<MergedDocument<'templates_file_definition'>> {
    return this.loadOverlaid(FrameStore.templatesFiles, fileId);
  }

  /**
   * `fileId` is a fully-qualified workspace path (`@frames/...workflows.json`);
   * it is both the cache key and the path read from the tree.
   */
  private loadWorkflowsDocument(
    fileId: string,
  ): Promise<MergedDocument<'workflows_file_definition'>> {
    return this.loadOverlaid(FrameStore.workflowsFiles, fileId);
  }

  /** `fileId` is the workspace path of a `*.resources.json` file; it is both the cache key and the path read. */
  private loadResourcesDocument(
    fileId: string,
  ): Promise<MergedDocument<'resources_file_definition'>> {
    return this.loadOverlaid(FrameStore.resourcesFiles, fileId);
  }

  /** `fileId` is the workspace path of a `*.connectors.json` file; it is both the cache key and the path read. */
  private loadConnectorsDocument(
    fileId: string,
  ): Promise<MergedDocument<'connectors_file_definition'>> {
    return this.loadOverlaid(FrameStore.connectorsFiles, fileId);
  }

  /**
   * Loads and validates the connectors file at `path`, then resolves its
   * entries against their templates. Caches the result until the file, one
   * of its overlays, or a referenced template changes. Results with
   * resolution errors are not cached. Throws when validation fails.
   */
  private loadConnectorsFile(path: string): Promise<ConnectorsFile> {
    return this.connectorsFiles.load(path, async () => {
      const document = await this.loadConnectorsDocument(path);
      if (this.validatesSchema) {
        validateConnectorsFile(document, path);
      }
      const requested = new Set([path]);
      const templates = await this.loadTemplateSources(
        document.refs.templateFiles,
        this.getFrameTree(),
        new Set([path]),
        requested,
      );
      const file: ConnectorsFile = {
        document,
        ...resolveConnectorEntries(document, templates, { validate: this.validatesSchema }),
      };
      const paths = withOverlayPaths(requested);
      return file.errors.length > 0 ? { transient: file, paths } : { value: file, paths };
    });
  }

  /**
   * Resolves a connector ref, `<path>#<name>`, to the resolved entry of its
   * connectors file, which holds the pinned connector and its nodes, and the
   * template files the connectors file uses. Throws
   * {@link ConnectorReferenceError} when the ref is malformed, the file is
   * missing or invalid, the entry is absent, or the file is local and this
   * store excludes local files. `requested` collects the paths read.
   */
  async resolveConnector(
    ref: string,
    requested: Set<string> | null = null,
  ): Promise<{ entry: ResolvedConnectorEntry; templateFiles: ReadonlySet<string> }> {
    const parsed = parseConnectorRef(ref);
    if (parsed === null) {
      throw new ConnectorReferenceError(ref, 'expected "<path>.connectors.json#<name>".');
    }
    const { fileId, name } = parsed;
    if (!this.includeLocal && isLocalPath(fileId)) {
      throw new ConnectorReferenceError(ref, LocalDependencyError.describe(fileId), {
        cause: new LocalDependencyError(fileId),
      });
    }
    requested?.add(fileId);
    if (!this.getFrameTree().entries.has(fileId)) {
      throw new ConnectorReferenceError(ref, `connectors file "${fileId}" does not exist.`);
    }
    let file: ConnectorsFile;
    try {
      file = await this.loadConnectorsFile(fileId);
    } catch (error) {
      throw new ConnectorReferenceError(ref, ensureError(error).message, { cause: error });
    }
    const entry = file.entries.find((candidate) => candidate.key === name);
    if (entry === undefined) {
      const failed = file.errors.find(
        (error) => ConnectorTemplateError.is(error) && error.connector === name,
      );
      throw new ConnectorReferenceError(
        ref,
        failed === undefined
          ? `connectors file "${fileId}" has no entry "${name}".`
          : failed.message,
        failed === undefined ? undefined : { cause: failed },
      );
    }
    return { entry, templateFiles: file.document.refs.templateFiles };
  }

  /**
   * Returns resolved connector entries in the files `filter` selects and
   * `only` contains, disabled ones included, sorted by ref. `null` for `only`
   * lists every selected file. Files and entries that fail to load or resolve
   * are reported in `errors`.
   */
  async listConnectors(
    filter: CatalogFilter = ALL_CATALOG_FILES,
    only: ReadonlySet<string> | null = null,
  ): Promise<ConnectorListing> {
    const { files, failed } = await this.loadCatalogFiles(
      (path) => isFileOfKind(path, 'connectors'),
      filter,
      only,
      async (path) => {
        const file = await this.loadConnectorsFile(path);
        assertJSONSyntax(path, file.document);
        return file;
      },
    );
    const entries: ConnectorEntry[] = [];
    const errors = failureErrors(failed);
    for (const { path, loaded } of files) {
      if (loaded.errors.length > 0) {
        errors.set(
          path,
          loaded.errors.map((error) =>
            ConnectorEntryError.is(error)
              ? new CatalogEntryError(`${path}#${error.connector}`, error.connector, error)
              : error,
          ),
        );
      }
      const fileFrame = this.fileFrameOf(path);
      for (const entry of loaded.entries) {
        entries.push({
          ref: `${path}#${entry.key}`,
          name: entry.key,
          path,
          fileFrame,
          local: loaded.document.local,
          template: entry.template,
          description: entry.connector.description ?? null,
          enabled: entry.connector.enabled,
          definition: entry.connector,
        });
      }
    }
    entries.sort((a, b) => a.ref.localeCompare(b.ref));
    return { entries, errors };
  }

  /** Lists public templates from template libraries, with load failures grouped by path. */
  async listTemplates(filter: CatalogFilter): Promise<TemplateListing> {
    const { files, failed } = await this.loadCatalogFiles(
      (path) => isFileOfKind(path, 'templates'),
      filter,
      null,
      async (path) => {
        const document = await this.loadTemplatesDocument(path);
        assertJSONSyntax(path, document);
        return { document, templates: document.definition.templates };
      },
    );
    const entries: TemplateEntry[] = [];
    const errors = failureErrors(failed);
    for (const { path, loaded: holder } of files) {
      const fileFrame = this.fileFrameOf(path);
      const local = holder.document.local;
      for (const kind of Object.keys(TEMPLATE_KINDS) as TemplateKind[]) {
        const { section, segment } = TEMPLATE_KINDS[kind];
        for (const [name, definition] of Object.entries(holder.templates?.[section] ?? {})) {
          entries.push({
            ref: `${path}#/${segment}/${name}`,
            kind,
            name,
            path,
            fileFrame,
            local,
            definition,
          });
        }
      }
      for (const issue of templateConfigureIssues(holder.templates)) {
        const ref = `${path}#/${TEMPLATE_KINDS[issue.kind].segment}/${issue.name}`;
        const error = new CatalogEntryError(ref, issue.name, new Error(issue.messages.join('\n')));
        errors.set(path, [...(errors.get(path) ?? []), error]);
      }
    }
    entries.sort((a, b) => a.ref.localeCompare(b.ref));
    return { entries, errors };
  }

  /** The objects of `kind` in the selected files that a publication would add or modify, or none when the store has no planner. */
  planChanges(kind: ObjectKind, filter: CatalogFilter, signal: AbortSignal): Promise<CatalogPlan> {
    return this.planner === null
      ? Promise.resolve(NO_CATALOG_PLAN)
      : this.planner.plan(kind, filter, signal);
  }

  /**
   * Lists declarations in the files `filter` selects and `only` contains,
   * sorted by path, with each credential's availability. `null` for `only`
   * lists every selected file. Checks all declarations in one call, which ends
   * when `signal` or the store's reads abort. Each declaration's `status` is
   * `null` when the check fails.
   */
  async listSecrets(
    filter: CatalogFilter,
    signal: AbortSignal,
    only: ReadonlySet<string> | null = null,
  ): Promise<SecretListing> {
    const { files, failed } = await this.loadCatalogFiles(
      (path) => isFileOfKind(path, 'secret'),
      filter,
      only,
      async (path) => {
        const document = await this.loadSecretDocument(path);
        assertJSONSyntax(path, document);
        const { definition } = document;
        // Without schema validation, a declaration without a source throws
        // here; the error is reported for its file.
        const { source } = definition;
        return {
          path,
          description: definition.description ?? null,
          source,
          revision: 'managed' in source ? source.managed.revision : null,
          env: 'env' in source ? source.env.name : null,
        };
      },
    );
    const errors = failureErrors(failed);
    const declarations = files.map(({ loaded }) => loaded);
    let statuses: (CredentialAvailability | null)[];
    try {
      statuses = await this.readCredentialStatuses(
        declarations.map(({ path, source }) => ({ path, source })),
        signal,
      );
    } catch {
      signal.throwIfAborted();
      this.reads.signal.throwIfAborted();
      statuses = declarations.map(() => null);
    }
    // Paths are sorted.
    const entries = declarations.map(
      ({ path, description, source, revision, env }, index): SecretEntry => {
        return {
          ref: path,
          name: fileStemOf(path),
          path,
          fileFrame: this.fileFrameOf(path),
          local: isLocalPath(path),
          description,
          source: 'managed' in source ? 'managed' : 'env',
          revision,
          env,
          status: statuses[index]!,
        };
      },
    );
    return { entries, errors };
  }

  /**
   * Checks `declarations` until `signal` aborts. Listings that
   * check the same declarations at the same time share one read, which aborts
   * when every listing that waits for it has aborted or the store's reads end.
   * The read's signal also aborts when the read settles, so requests the client
   * still has in flight stop.
   */
  private async readCredentialStatuses(
    declarations: readonly CredentialDeclaration[],
    signal: AbortSignal,
  ): Promise<CredentialAvailability[]> {
    if (this.credentials === null || declarations.length === 0) {
      return declarations.map((): CredentialAvailability => 'unavailable');
    }
    // A listing cancelled while its declarations loaded starts no read.
    signal.throwIfAborted();
    const key = JSON.stringify(declarations);
    let read = this.credentialReads.get(key);
    if (read === undefined) {
      const controller = new AbortController();
      const removeStoreListener = onAbort(this.reads.signal, () => controller.abort());
      const created: SharedCredentialRead = {
        controller,
        waiting: 0,
        statuses: this.credentials.statuses(declarations, controller.signal).finally(() => {
          removeStoreListener();
          controller.abort();
          if (this.credentialReads.get(key) === created) {
            this.credentialReads.delete(key);
          }
        }),
      };
      // Every listing can stop waiting before the read settles.
      created.statuses.catch(() => {});
      read = created;
      this.credentialReads.set(key, read);
    }
    const shared = read;
    shared.waiting += 1;
    const removeListener = onAbort(signal, () => {
      shared.waiting -= 1;
      if (shared.waiting === 0) {
        // A later listing starts a new read instead of joining an aborted one.
        if (this.credentialReads.get(key) === shared) {
          this.credentialReads.delete(key);
        }
        shared.controller.abort();
      }
    });
    try {
      return await withAbort(shared.statuses, signal);
    } finally {
      removeListener();
    }
  }

  /** The frame and route hosting `path`, or `null` when no frame hosts it. */
  fileFrameOf(path: string): FileFrame | null {
    const location = this.getFileFrame(path);
    return location === null ? null : toFileFrame(location);
  }

  descendantRoutesOf(frameDocumentId: string): readonly DescendantFrameRoute[] {
    return descendantFrameRoutes(this.getRouteTrie(), frameDocumentId);
  }

  /** The static segments beside each `{Name}` segment of `routePath`; see {@link routeOverrideSegments}. */
  routeOverrideSegmentsOf(routePath: string): Map<string, string[]> {
    return routeOverrideSegments(this.getRouteTrie(), parseFrameId(routePath));
  }

  private async loadSecretDocument(fileId: string): Promise<SecretDocument> {
    return this.secretDocuments.load(fileId, async () => {
      const paths = new Set([fileId]);
      if (this.sharedLoads(fileId)) {
        return { value: await this.shared.loadSecretDocument(fileId), paths };
      }
      try {
        const { baseText } = await this.readBaseWithOverlay(fileId, this.state);
        const value = SecretDocument.fromText(baseText, { path: fileId });
        if (this.validatesSchema) {
          validateSecretFile(value);
        }
        return { value, paths };
      } catch (error) {
        throw toFrameLoadFailure(fileId, fileId, error);
      }
    });
  }

  /** Locates a workflow checkpoint, falling back to its execute field or authored template use. */
  async locateWorkflowStep(
    path: string,
    name: string,
    stepIndex: number | null,
  ): Promise<{
    path: string;
    line: number;
    column: number;
  }> {
    const { document } = await this.loadWorkflowFile(path);
    const root = `/workflows/${escapePointerSegment(name)}`;
    const pointer = stepIndex === null ? root : `${root}/execute/steps/${stepIndex}`;
    const source = locateDocumentIssue(document, { pointer, message: '' }, false);
    return { path: source.path, line: source.line, column: source.column };
  }

  /**
   * Returns the files the workflows of the `*.workflows.json` or
   * `*.frame.json` file at `path` depend on through connectors: the
   * connectors files their definitions and pinned connectors name, and the
   * template files those connectors files use. A workflow that failed to
   * resolve contributes the connectors files its authored definition names.
   */
  async getWorkflowConnectorFiles(path: string): Promise<string[]> {
    const file = await this.loadWorkflowFile(path);
    const connectorsFiles = new Set<string>();
    const authored = authoredWorkflows(file.document);
    for (const [name, resolution] of file.workflows) {
      const refs =
        'error' in resolution
          ? connectorRefsIn([authored === undefined ? null : authored[name]])
          : [
              ...Object.keys(resolution.workflow.definition.connector_sources ?? {}),
              ...connectorRefsIn([resolution.workflow.definition]),
            ];
      for (const ref of refs) {
        const parsed = parseConnectorRef(ref);
        if (parsed !== null) {
          connectorsFiles.add(parsed.fileId);
        }
      }
      if ('error' in resolution) {
        for (const fileId of resolution.connectorsFiles) {
          connectorsFiles.add(fileId);
        }
      }
    }
    const dependencies = await Promise.all(
      [...connectorsFiles].map((fileId) => this.getConnectorsTemplateFiles(fileId)),
    );
    return [...new Set([...connectorsFiles, ...dependencies.flat()])];
  }

  /**
   * Returns the template files the connectors file at `path` uses, directly
   * and through the templates those files use, or none when it cannot load.
   */
  async getConnectorsTemplateFiles(path: string): Promise<string[]> {
    try {
      const document = await this.loadConnectorsDocument(path);
      const requested = new Set<string>();
      await this.loadTemplateSources(
        document.refs.templateFiles,
        this.getFrameTree(),
        new Set([path]),
        requested,
      );
      return [...requested];
    } catch {
      return [];
    }
  }

  /**
   * Returns the workflow file and its template, connector, and secret
   * dependencies. With `lazyTemplates`, also includes templates loaded lazily
   * by workflow guides, directly or through another template. If loading fails,
   * returns only `path`.
   */
  async getWorkflowFileDependencies(
    path: string,
    options: { lazyTemplates: boolean },
  ): Promise<readonly string[]> {
    try {
      const file = await this.loadWorkflowFile(path);
      if (!options.lazyTemplates) {
        return file.dependencies;
      }
      const lazy = await this.lazyTemplateClosure([
        ...file.document.refs.lazyTemplateFiles,
        ...file.dependencies.filter((dependency) => isFileOfKind(dependency, 'templates')),
      ]);
      return [...new Set([...file.dependencies, ...lazy])];
    } catch {
      return [path];
    }
  }

  /**
   * Returns `fileIds` and templates referenced by those files, directly or
   * through other templates. Unreadable files contribute no references.
   */
  private async lazyTemplateClosure(fileIds: Iterable<string>): Promise<string[]> {
    const tree = this.getFrameTree();
    const seen = new Set<string>();
    let frontier = [...new Set(fileIds)];
    while (frontier.length > 0) {
      const requests = frontier.filter((fileId) => !seen.has(fileId));
      for (const fileId of requests) {
        seen.add(fileId);
      }
      const loaded = await Promise.all(
        requests.map((fileId) =>
          tree.entries.has(fileId) ? this.loadTemplatesDocument(fileId).catch(() => null) : null,
        ),
      );
      frontier = loaded.flatMap((document) =>
        document === null
          ? []
          : [...document.refs.templateFiles, ...document.refs.lazyTemplateFiles],
      );
    }
    return [...seen];
  }

  /**
   * Returns the template files the resources file at `path` uses, directly
   * and through the templates those files use. A template file that fails to
   * load is listed without the files it uses.
   */
  async getResourcesTemplateFiles(path: string): Promise<string[]> {
    const document = await this.loadResourcesDocument(path);
    const requested = new Set<string>();
    await this.loadTemplateSources(
      document.refs.templateFiles,
      this.getFrameTree(),
      new Set([path]),
      requested,
    ).catch(() => null);
    return [...requested];
  }

  /**
   * Resolves a route's scoped view with the resources declared on its chains.
   * Throws if the route is missing or its parameters are unbound.
   */
  async resolveResourceInvocation(frameId: string): Promise<ViewInvocationNode> {
    const unbound = getLinkPlaceholders(frameId);
    if (unbound.length > 0) {
      throw new UnboundRouteParamsError(frameId, unbound);
    }
    const store = this.shared;
    const route = await store.resolveFrame({ frame: { id: frameId, query: {} } });
    return (await store.bindRouteView(route)).invocation;
  }

  /**
   * What the view of the frame `frame` reads from the resources files the
   * frame hosts: the enabled inline views by name, the enabled `table`
   * entries by table name, the resource sources of each relation by relation
   * name, and the paths they were read from. The paths are the marker of the
   * set of files the frame hosts, each file with its overlays, the templates
   * and the settings file a file read, and the files of each file's host
   * route.
   *
   * A view of a local store reads the inline views and `table` entries of
   * its own files and the resources of the published relation of each name.
   * A file that fails to parse or validate, or whose host route does not
   * resolve, gives none; validation reports the file. The paths then hold
   * what the failed load or resolution requested, so the result stands until
   * one of them changes. A failed read or an abort is rethrown. Throws a
   * `duplicate_inline_view` {@link ViewResolutionError} when two enabled
   * inline views define one name, and a `duplicate_table_declaration` one
   * when an enabled `table` entry has the name of another enabled `table`
   * entry or of an enabled inline view.
   */
  private async hostedResourcesOf(frame: string): Promise<HostedResources> {
    const paths = new Set(this.hostedResourcesPaths(frame));
    const files = (
      await Promise.all(
        this.filesHostedBy(frame).map(async (path) => {
          try {
            const file = await this.loadResourcesFile(path);
            file.paths.forEach((dependency) => paths.add(dependency));
            return [{ path, file }];
          } catch (error) {
            if (failedRead(error)) {
              throw error;
            }
            const requested = await this.failedResourcesFilePaths(path);
            requested.forEach((dependency) => paths.add(dependency));
            return [];
          }
        }),
      )
    ).flat();
    const defined = new Map<string, { ref: string; query: ViewLevelBody }>();
    for (const { path, file } of files) {
      for (const inline of file.inlineViews) {
        if (!inline.enabled) {
          continue;
        }
        const ref = qualifiedResourceName(path, inline.key);
        const known = defined.get(inline.name);
        if (known !== undefined) {
          throw new ViewResolutionError({
            kind: 'duplicate_inline_view',
            name: inline.name,
            refs: [known.ref, ref],
          });
        }
        defined.set(inline.name, { ref, query: inline.query });
      }
    }
    const inlineViews = new Map([...defined].map(([name, { query }]) => [name, query]));
    const declared = new Map<string, { ref: string; table: DeclaredTable }>();
    for (const { path, file } of files) {
      for (const declaration of file.tableDeclarations) {
        if (!declaration.enabled) {
          continue;
        }
        const ref = qualifiedResourceName(path, declaration.key);
        const known = declared.get(declaration.name) ?? defined.get(declaration.name);
        if (known !== undefined) {
          throw new ViewResolutionError({
            kind: 'duplicate_table_declaration',
            name: declaration.name,
            refs: [known.ref, ref],
          });
        }
        declared.set(declaration.name, {
          ref,
          table: declaredTableOf(declaration, this.pendingTables.get(ref) ?? null),
        });
      }
    }
    const tables = new Map([...declared].map(([name, { table }]) => [name, table]));
    if (this.shared !== this) {
      const published = await this.shared.getViewNode(frame).catch((error: unknown) => {
        if (FrameNotFoundError.is(error) || ViewResolutionError.is(error)) {
          return undefined;
        }
        throw error;
      });
      published?.resourcePaths.forEach((dependency) => paths.add(dependency));
      return {
        inlineViews,
        tables,
        resources: new Map(
          Array.from(published?.relations ?? [], ([name, relation]) => [
            name,
            { published: relation },
          ]),
        ),
        paths: [...paths],
      };
    }
    const resources = new Map<string, { hosted: HostedResourceEntries[] }>();
    await Promise.all(
      files.map(async ({ path, file }) => {
        let location: RouteChainEntry;
        try {
          location = this.resourcesFileHost(path);
        } catch (error) {
          // No route hosts the file. A change of the set of hosted files
          // changes the marker among `paths`.
          if (ResourcesFileHostError.is(error)) {
            return;
          }
          throw error;
        }
        const { frameId } = location;
        let host: ResourceHost;
        try {
          const route = await this.resolveFrame({ frame: { id: frameId, query: {} } });
          withOverlayPaths([
            ...route.chain.map((entry) => entry.document.path),
            ...route.scopePaths,
          ]).forEach((dependency) => paths.add(dependency));
          host = { frameId, scope: route.scope, values: route.values };
        } catch (error) {
          if (failedRead(error)) {
            throw error;
          }
          this.routeFilePaths(frameId).forEach((dependency) => paths.add(dependency));
          return;
        }
        for (const [alias, entries] of Map.groupBy(file.entries, (entry) => entry.table)) {
          let sources = resources.get(alias);
          if (sources === undefined) {
            sources = { hosted: [] };
            resources.set(alias, sources);
          }
          sources.hosted.push({ path, host, entries });
        }
      }),
    );
    // The files resolve concurrently; the entries of a relation are in file path order.
    for (const sources of resources.values()) {
      sources.hosted.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    }
    return { inlineViews, tables, resources, paths: [...paths] };
  }

  /**
   * The paths a failed load of the resources file at `path` depends on beside
   * the file and its overlays: the template files it requested, each with its
   * overlays, and the deployment settings file.
   */
  private async failedResourcesFilePaths(path: string): Promise<string[]> {
    const templates = await this.getResourcesTemplateFiles(path).catch((error: unknown) => {
      if (failedRead(error)) {
        throw error;
      }
      return [];
    });
    return [...withOverlayPaths(templates), DEPLOYMENT_SETTINGS_PATH];
  }

  /**
   * The files a resolution of the route `frameId` reads, each with its
   * overlays: the frames of its chain and of its scope chain, and the page
   * that serves it. For a resolution that failed, whose own paths are unknown.
   */
  private routeFilePaths(frameId: string): string[] {
    const trie = this.getRouteTrie();
    const match = matchRoute(trie, parseFrameId(frameId));
    if (match === null) {
      return [];
    }
    return [
      ...withOverlayPaths([
        ...match.chain.map((entry) => entry.framePath),
        ...matchScopeChain(trie, parseFrameId(match.frameId)).map((entry) => entry.framePath),
        ...(match.pagePath === undefined ? [] : [match.pagePath]),
      ]),
    ];
  }

  /**
   * The paths that decide which resources files the frame `frame` hosts and
   * what they hold: the marker of the set of hosted files, and each hosted
   * file with its overlays.
   */
  private hostedResourcesPaths(frame: string): string[] {
    return [hostedResourcesKey(frame), ...withOverlayPaths(this.filesHostedBy(frame))];
  }

  /** The paths of the resources files the frame `frame` hosts, in path order. */
  private filesHostedBy(frame: string): readonly string[] {
    return this.hostedResources().get(frame) ?? [];
  }

  /**
   * The paths of the resources files each frame hosts, by frame document id,
   * built once per state. The latest build is kept in {@link hosted} for
   * {@link hostedResourcesChanges} to compare with.
   */
  private hostedResources(): ReadonlyMap<string, readonly string[]> {
    const state = this.state;
    if (state.hostedResources === null) {
      const paths = [...state.tree.entries.keys()]
        .filter((path) => isFileOfKind(path, 'resources') && !isLocalPath(path))
        .sort();
      const hosted = new Map<string, string[]>();
      for (const path of paths) {
        const host = this.getFileFrame(path);
        if (host === null) {
          continue;
        }
        const files = hosted.get(host.frameDocumentId);
        if (files === undefined) {
          hosted.set(host.frameDocumentId, [path]);
        } else {
          files.push(path);
        }
      }
      state.hostedResources = hosted;
      this.hosted = hosted;
    }
    return state.hostedResources;
  }

  /**
   * The markers of the frames whose set of hosted resources files changed
   * since the latest build of {@link hostedResources} (see
   * {@link hostedResourcesOf}). Only a created or deleted resources, frame,
   * or page file among `changed` can change a set.
   */
  private hostedResourcesChanges(
    previous: FrameStoreState,
    changed: ReadonlySet<string>,
  ): string[] {
    const hosting = [...changed].some(
      (path) =>
        previous.tree.entries.has(path) !== this.state.tree.entries.has(path) &&
        (isFileOfKind(path, 'resources') ||
          isFileOfKind(path, 'frame') ||
          isFileOfKind(path, 'page')),
    );
    if (!hosting) {
      return [];
    }
    const before = this.hosted;
    const after = this.hostedResources();
    return [...new Set([...before.keys(), ...after.keys()])]
      .filter((frame) => {
        const was = before.get(frame) ?? [];
        const is = after.get(frame) ?? [];
        return was.length !== is.length || was.some((path, i) => path !== is[i]);
      })
      .map(hostedResourcesKey);
  }

  /**
   * Loads and validates the resources file at `path`, then resolves its
   * templates and expressions. Caches the result with the issues of the
   * entries that do not resolve until the file, one of its overlays, a
   * referenced template, or the deployment settings file is created or
   * changes. Throws when validation fails.
   */
  private loadResourcesFile(path: string): Promise<ResourcesFile> {
    return this.resourcesFiles.load(path, async () => {
      const [document, settings] = await Promise.all([
        this.loadResourcesDocument(path),
        this.deploymentSettings(),
      ]);
      if (this.validatesSchema) {
        validateResourcesFile(document, path);
      }
      const requested = new Set([path]);
      const templates = await this.loadTemplateSources(
        document.refs.templateFiles,
        this.getFrameTree(),
        new Set([path]),
        requested,
      );
      const { entries, inlineViews, tableDeclarations, issues } = await resolveResourceEntries(
        document,
        templates,
        { validate: this.validatesSchema, settings },
      );
      const paths = [...withOverlayPaths(requested), DEPLOYMENT_SETTINGS_PATH];
      const file: ResourcesFile = {
        document,
        entries,
        inlineViews,
        tableDeclarations,
        issues,
        paths,
      };
      return { value: file, paths };
    });
  }

  /**
   * The resources file at `path` and the frame hosting it, without the host's
   * view. Throws the file's validation error, or {@link ResourcesFileHostError}
   * if the file has no host or its host route has unbound parameters.
   */
  private async resolveResourcesFileEntries(path: string): Promise<ResolvedResourcesFileEntries> {
    const file = await this.loadResourcesFile(path);
    const location = this.resourcesFileHost(path);
    return {
      ...file,
      frameId: location.frameId,
      fileFrame: toFileFrame(location),
    };
  }

  /**
   * The frame hosting the resources file at `path`. Throws
   * {@link ResourcesFileHostError} if the file has no host or its host route
   * has unbound parameters.
   */
  private resourcesFileHost(path: string): RouteChainEntry {
    const location = this.getFileFrame(path);
    if (location === null) {
      throw new ResourcesFileHostError(path, 'no frame holds the file.');
    }
    const { unbound } = splitBoundParams(location.params);
    if (unbound.length > 0) {
      throw new ResourcesFileHostError(
        path,
        `the route "${location.routeId}" has no value for ${unbound.map(formatDynamicSegment).join(', ')}. Move the file under a concrete route, such as \`services/checkout\`.`,
      );
    }
    return location;
  }

  /** Resolves each table alias in `entries` against the view of the frame `frameId`. */
  private async resolveResourceTables(
    frameId: string,
    entries: readonly ResolvedResourceEntry[],
  ): Promise<ReadonlyMap<string, ResourceTableResolution>> {
    const aliases = [...new Set(entries.map((entry) => entry.table))];
    if (aliases.length === 0) {
      return new Map();
    }
    const view = this.resolveResourceInvocation(frameId);
    // Report view-resolution failures for each alias instead of leaking a rejected promise.
    view.catch(() => {});
    const resolutions = await Promise.all(
      aliases.map((alias) => resolveResourceTable(frameId, alias, () => view)),
    );
    return new Map(aliases.map((alias, i) => [alias, resolutions[i]!]));
  }

  /**
   * Resolves the resource entries and table aliases in `path` against the
   * frame hosting the file. Throws {@link ResourcesFileHostError} if the file
   * has no host or its host route has unbound parameters.
   */
  private async resolveResourcesFile(path: string): Promise<ResolvedResourcesFile> {
    const file = await this.resolveResourcesFileEntries(path);
    return { ...file, tables: await this.resolveResourceTables(file.frameId, file.entries) };
  }

  /**
   * Resolves the resources files `filter` selects and `only` contains, in
   * path order, and retains load or resolution errors.
   */
  private async resolveResourcesFiles<T>(
    filter: CatalogFilter,
    only: ReadonlySet<string> | null,
    resolve: (store: FrameStore, path: string) => Promise<T>,
  ): Promise<CatalogFileLoads<T>> {
    const store = this.shared;
    return store.loadCatalogFiles(
      (path) => isFileOfKind(path, 'resources'),
      filter,
      only,
      async (path) => {
        assertJSONSyntax(path, await store.loadResourcesDocument(path));
        return resolve(store, path);
      },
    );
  }

  /**
   * Returns successfully resolved resource entries in the files `filter`
   * selects, disabled ones included, in file path and entry order. Files and
   * entries that fail to load or resolve are reported in `errors`.
   */
  async listResources(filter: CatalogFilter = ALL_CATALOG_FILES): Promise<ResourceListing> {
    const [{ files, errors }, graph] = await Promise.all([
      this.listResourceEntries(filter),
      this.importGraph(),
    ]);
    const importers = new Map<string, string[]>();
    const entries: ResourceEntry[] = files.flatMap(
      ({ path, fileFrame, local, entries, inlineViews, tableDeclarations }) => {
        let imported = importers.get(fileFrame.frameDocumentId);
        if (imported === undefined) {
          imported = [...reachFrames([fileFrame.frameDocumentId], graph.importers)].sort();
          importers.set(fileFrame.frameDocumentId, imported);
        }
        const listed = [
          ...entries.map((entry) => ({
            key: entry.key,
            kind: resourceKind(entry.resource),
            table: entry.table,
            enabled: entry.enabled,
            async: entry.async,
            definition: { enabled: entry.enabled, ...evaluatedKindEntry(entry) },
          })),
          ...inlineViews.map(({ key, name, query, enabled }) => ({
            key,
            kind: 'inline_view' as const,
            table: name,
            enabled,
            async: false,
            definition: { enabled, inline_view: { name, query } },
          })),
          ...tableDeclarations.map((declaration) => ({
            key: declaration.key,
            kind: 'table' as const,
            table: declaredTableName(declaration),
            enabled: declaration.enabled,
            async: false,
            definition: {
              enabled: declaration.enabled,
              table: { ...declaration.table, name: declaration.name },
            },
          })),
        ];
        return listed.map(({ key, ...entry }) => ({
          ...entry,
          ref: qualifiedResourceName(path, key),
          name: key,
          path,
          fileFrame,
          local,
          importers: imported,
        }));
      },
    );
    return { entries, errors };
  }

  /**
   * The frame document IDs of the frames hosted by the route `frameId` or a
   * route below it, and of the frames their views import, directly or through
   * other imports.
   */
  async importedFrames(frameId: string): Promise<Set<string>> {
    const graph = await this.importGraph();
    const roots = [...this.getFrameDocumentIds()].filter((id) => ownsFrame(id, frameId, 'subtree'));
    return reachFrames(roots, graph.imports);
  }

  /**
   * The view imports among the tree's frames, built once per tree. A frame
   * whose document does not load has no imports; validation reports the
   * document.
   */
  private importGraph(): Promise<ImportGraph> {
    const state = this.state;
    state.importGraph ??= (async () => {
      const ids = [...this.getFrameDocumentIds()];
      const imports = new Map<string, readonly string[]>(
        await Promise.all(
          ids.map(async (id): Promise<[string, readonly string[]]> => {
            try {
              return [id, getViewFrameRefs((await this.loadDocument(id)).definition)];
            } catch {
              return [id, []];
            }
          }),
        ),
      );
      const importers = new Map<string, string[]>();
      for (const [importer, imported] of imports) {
        for (const id of imported) {
          const list = importers.get(id);
          if (list === undefined) {
            importers.set(id, [importer]);
          } else {
            list.push(importer);
          }
        }
      }
      return { imports, importers };
    })();
    return state.importGraph;
  }

  /**
   * Returns the resolved entries of the resources files `filter` selects,
   * disabled ones included, with the frame hosting each file. Files
   * that fail to load or resolve, and entries whose templates or expressions
   * do not resolve, are reported in `errors`.
   */
  async listResourceEntries(filter: CatalogFilter): Promise<ResourceEntriesListing> {
    const { files, failed } = await this.resolveResourcesFiles(filter, null, (store, path) =>
      store.resolveResourcesFileEntries(path),
    );
    const errors = failureErrors(failed);
    for (const { path, loaded } of files) {
      if (loaded.issues.length > 0) {
        errors.set(path, resourceEntryErrors(path, loaded.document, loaded.issues));
      }
    }
    return {
      files: files.map(({ path, loaded }) => ({
        path,
        frameId: loaded.frameId,
        fileFrame: loaded.fileFrame,
        local: loaded.document.local,
        entries: loaded.entries,
        inlineViews: loaded.inlineViews,
        tableDeclarations: loaded.tableDeclarations,
      })),
      errors,
    };
  }

  /**
   * Returns each `table` and `inline_view` entry from resources files outside
   * local directories, with the frame hosting the file. Omits files that fail
   * to load or have no host frame; validation reports those files separately.
   */
  private async hostedTableDeclarations(): Promise<
    Array<HostedTableDeclarations & { document: MergedDocument<'resources_file_definition'> }>
  > {
    const paths = [...this.getFrameTree().entries.keys()]
      .filter((path) => isFileOfKind(path, 'resources') && !isLocalPath(path))
      .sort();
    const files = await Promise.all(
      paths.map(async (path) => {
        try {
          const file = await this.resolveResourcesFileEntries(path);
          return [
            {
              path,
              frame: file.fileFrame.frameDocumentId,
              document: file.document,
              tableDeclarations: file.tableDeclarations,
              inlineViews: file.inlineViews,
            },
          ];
        } catch (error) {
          if (failedRead(error)) {
            throw error;
          }
          return [];
        }
      }),
    );
    return files.flat();
  }

  /**
   * Returns the definition key of each resource entry, `table` entries and
   * disabled ones included, in the files `filter` selects and `only` contains. `null` for
   * `only` keys every selected file. Files that fail to load or resolve are
   * reported in `errors`.
   */
  async listResourceKeys(
    filter: CatalogFilter,
    only: ReadonlySet<string> | null,
  ): Promise<KeyedObjectListing> {
    const { files, failed } = await this.resolveResourcesFiles(
      filter,
      only,
      async (store, path) => {
        const [file, view] = await Promise.all([
          store.resolveResourcesFileEntries(path),
          store.resolveHostRoute(path),
        ]);
        return { ...file, view };
      },
    );
    const entries: KeyedObject[] = [];
    const errors = failureErrors(failed);
    for (const file of files) {
      // An entry that fails to resolve is missing from `entries`, so the
      // file's objects cannot be compared.
      if (file.loaded.issues.length > 0) {
        errors.set(file.path, [
          new FrameValidationError(file.path, file.loaded.document, file.loaded.issues),
        ]);
        continue;
      }
      for (const entry of file.loaded.entries) {
        entries.push({
          ref: qualifiedResourceName(file.path, entry.key),
          path: file.path,
          name: entry.key,
          key: resourceDefinitionKey(entry, workflowViewHash(file.loaded.view)),
          definition: () => normalizedResourceDefinition(entry, workflowViewText(file.loaded.view)),
        });
      }
      for (const declaration of file.loaded.tableDeclarations) {
        entries.push({
          ref: qualifiedResourceName(file.path, declaration.key),
          path: file.path,
          name: declaration.key,
          key: tableDefinitionKey(declaration),
          definition: () => normalizedTableDefinition(declaration),
        });
      }
    }
    entries.sort((a, b) => a.ref.localeCompare(b.ref));
    return { entries, errors };
  }

  /**
   * Returns the loaded `column`, `projection`, and `rollup` declarations
   * grouped by physical table, and the enabled `table` entries.
   */
  async resourceDeclarations(): Promise<ResourceDeclarations> {
    // Disabled entries declare nothing, so a file without enabled entries does not resolve its host's view.
    const { files, failed } = await this.resolveResourcesFiles(
      ALL_CATALOG_FILES,
      null,
      async (store, path) => {
        const file = await store.resolveResourcesFileEntries(path);
        const entries = file.entries.filter((entry) => entry.enabled);
        return {
          ...file,
          entries,
          tables: await store.resolveResourceTables(file.frameId, entries),
        };
      },
    );
    const tables = new Map<string, DeclaredResource[]>();
    const views = new Map<string, ResourceTable>();
    const errors = failureErrors(failed);
    const tableDeclarations: PublishedTable[] = [];
    files.forEach((file) => {
      const { path } = file;
      const { frameId, entries, tables: resolutions } = file.loaded;
      // A file in a local directory enters no revision, so publication does not read its tables.
      for (const declaration of file.loaded.document.local ? [] : file.loaded.tableDeclarations) {
        if (declaration.enabled) {
          tableDeclarations.push({
            resource: qualifiedResourceName(path, declaration.key),
            name: declaration.name,
            table: declaration.table,
          });
        }
      }
      const issues: DocumentIssue[] = [...file.loaded.issues];
      const declared = Map.groupBy(
        declaredResources(path, entries, frameId),
        (declaration) => splitVariantName(declaration.name).entry,
      );
      for (const entry of entries) {
        const resolution = resolutions.get(entry.table)!;
        if (!('table' in resolution)) {
          issues.push(
            resourceIssue(
              'resource_table',
              entry.key,
              entryPointer(entry, 'table'),
              ('missing' in resolution ? resolution.missing : resolution.unsupported).reason,
            ),
          );
          continue;
        }
        const physical = resolution.table.physical;
        for (const declaration of declared.get(qualifiedResourceName(path, entry.key)) ?? []) {
          tables.set(physical, [...(tables.get(physical) ?? []), declaration]);
          views.set(declaration.table, resolution.table);
        }
      }
      if (issues.length > 0) {
        errors.set(path, [new FrameValidationError(path, file.loaded.document, issues)]);
      }
    });
    return { tables, views, errors, tableDeclarations };
  }

  /**
   * Every named workflow in the tree's `*.workflows.json` files as
   * `<workspace path>#<name>` refs, sorted by ref. Template uses are resolved to concrete definitions before
   * they leave the store. A file or template that fails to load is skipped and
   * reported in `errors`. `validateAll` reports the full diagnosis. The
   * resolved workflows of each file come from {@link workflowFiles}.
   *
   * Only the files `filter` selects and `only` contains are loaded; `null`
   * for `only` loads every selected file. With `files: 'local'`, lists
   * workflows from local directories and does not load workflow files
   * elsewhere in the tree.
   */
  async listWorkflows(
    filter: CatalogFilter = ALL_CATALOG_FILES,
    files: 'all' | 'local' = 'all',
    only: ReadonlySet<string> | null = null,
  ): Promise<WorkflowListing> {
    return this.listEffectiveWorkflows(filter, files, only, (path, name) =>
      this.runWorkflowRef(path, name),
    );
  }

  /**
   * The ref that runs of the workflow `name` in `path` carry: the workspace
   * ref, scoped to this store's instance for a local file.
   */
  private runWorkflowRef(path: string, name: string): string {
    const { instanceId } = this;
    return instanceId === null || !this.includeLocal || !isLocalPath(path)
      ? workflowRef(path, name)
      : localWorkflowRef(workflowRef(path, name), instanceId);
  }

  /** {@link listWorkflows} with `refOf` building each workflow's ref from its path and name. */
  private async listEffectiveWorkflows(
    filter: CatalogFilter,
    files: 'all' | 'local',
    only: ReadonlySet<string> | null,
    refOf: (path: string, name: string) => string,
  ): Promise<WorkflowListing> {
    const { files: loaded, failed } = await this.loadCatalogFiles(
      (path) => isFileOfKind(path, 'workflows') && (files === 'all' || isLocalPath(path)),
      filter,
      only,
      async (path) => {
        const file = await this.loadWorkflowFile(path);
        assertJSONSyntax(path, file.document);
        return file;
      },
    );
    const errors = failureErrors(failed);
    const entries: WorkflowEntry[] = [];
    for (const { path, loaded: file } of loaded) {
      const fileFrame = this.fileFrameOf(path);
      for (const [name, resolution] of file.workflows) {
        if ('error' in resolution) {
          errors.set(path, [
            ...(errors.get(path) ?? []),
            new CatalogEntryError(refOf(path, name), name, resolution.error),
          ]);
          continue;
        }
        entries.push({
          ref: refOf(path, name),
          name,
          path,
          local: file.document.local,
          fileFrame,
          resolved: resolution.workflow,
        });
      }
    }
    entries.sort((a, b) => a.ref.localeCompare(b.ref));
    return { entries, errors };
  }

  /**
   * The frame that hosts the workflows or resources file at `path`, or `null`
   * when no frame is at or above the file. Throws {@link RouteLayoutError}
   * when the file conflicts with a `{Name}` folder, and
   * {@link WorkflowViewParameterizedError} when the host route has unbound
   * params.
   */
  private hostFrameOf(path: string): RouteChainEntry | null {
    const layout = this.layoutConflictAt(path);
    if (layout !== null) {
      throw new RouteLayoutError(layout);
    }
    const host = this.getFileFrame(path);
    if (host === null) {
      // TODO: throw for a workflow file with no frame at or above it, and make
      // the host route of a run and the records' `frame` non-nullable.
      return null;
    }
    const { unbound } = splitBoundParams(host.params);
    if (unbound.length > 0) {
      throw new WorkflowViewParameterizedError(path, host.frameDocumentId, unbound);
    }
    return host;
  }

  /**
   * The ID of the frame that hosts the workflows file at `path`, or `null`
   * when no frame is at or above the file. A node host keys the view instance
   * of the host frame by this ID. Throws as {@link resolveHostRoute} does for
   * a file that no host route can run.
   */
  workflowHostFrameId(path: string): string | null {
    return this.hostFrameOf(path)?.frameId ?? null;
  }

  /**
   * What the view instance of the frame hosting the workflows or resources
   * file at `path` is built from: the invocation of the host route and the
   * host route record with its view hash. Returns the invocation of the
   * empty view and no host route when no frame hosts the file. The store
   * keeps the result per host frame ({@link hostRoutes}) and no view
   * instance; the node host that runs the files of the frame builds and owns
   * the instance.
   *
   * Validates the frames of the view's import closure. A result that an
   * update overtook is returned to the caller that started its resolution
   * and not kept. A caller that builds an instance node from the result
   * checks {@link holdsHostRoute}. A caller that reads only the view hash and
   * the view text, as the key listings do, needs no check: both stay
   * readable, and they describe the files that the listing started from. Throws
   * {@link WorkflowViewParameterizedError} when the host route has unbound
   * params, and {@link RouteLayoutError} when the file conflicts with a
   * `{Name}` folder.
   */
  async resolveHostRoute(path: string): Promise<ViewInstanceBody> {
    const host = this.hostFrameOf(path);
    return host === null
      ? this.hostRoutes.load(UNHOSTED_ROUTE_KEY, async () => ({
          value: { invocation: emptyViewInvocation(), route: null },
          paths: [FRAME_FILES_KEY],
        }))
      : this.hostRoutes.load(host.frameId, () => this.hostRoute(host));
  }

  /** The resolved host route of the frame `host`, with the paths it depends on. */
  private async hostRoute(host: RouteChainEntry): Promise<FileDerived<ViewInstanceBody>> {
    const [match, route] = await Promise.all([
      this.resolveRoute(host.frameId),
      this.resolveFrame({ frame: { id: host.frameId, query: {} } }),
    ]);
    const { viewNode, invocation } = await this.bindRouteView(route);
    // A workflow runs only on a view whose frames pass the schema check. The
    // check's result is memoized on each document.
    if (this.validatesSchema) {
      for (const [id, { document }] of viewNode.closure) {
        validateFrameDefinition(document, id);
      }
    }
    return {
      value: {
        invocation,
        route: {
          fileFrame: toFileFrame(host),
          runtimeRoute: runtimeRouteOf(route),
          settings: route.settings,
          descendants: descendantFrameRoutes(this.getRouteTrie(), host.frameDocumentId),
          viewHash: hostViewHash(invocation, host.frameDocumentId),
        },
      },
      paths: [
        ...withOverlayPaths([
          ...hostRoutePaths(route, viewNode),
          // The page that serves the host route contributes to the route's settings.
          route.rootDoc.path,
          ...candidateRoutePaths(match),
        ]),
        DEPLOYMENT_SETTINGS_PATH,
        FRAME_FILES_KEY,
      ],
    };
  }

  /**
   * Whether `route` is the result that {@link resolveHostRoute} returns for
   * its host frame now. `false` after the update that dropped the entry of
   * `route` (see {@link hostRoutes}), and for a result that an update
   * overtook during its resolution.
   */
  holdsHostRoute(route: ViewInstanceBody): boolean {
    const key = route.route === null ? UNHOSTED_ROUTE_KEY : route.route.fileFrame.frameId;
    return this.hostRoutes.kept(key) === route;
  }

  /**
   * Opens a lease on the cache entry of the workflows file at `path` that
   * holds `workflow`. While the lease is open, an update that retires the
   * entry leaves the workflow nodes of the file undisposed. A node host takes
   * one lease for each workflow instance that it builds from `workflow`.
   *
   * Returns `'retired'` for a workflow node of this store whose entry an
   * update retired: the caller reads the workflow from the next listing.
   * Returns `'unheld'` for a workflow node that code built, and for one of a
   * workflows file with a failed read ({@link loadWorkflowFile}).
   */
  leaseWorkflow(path: string, workflow: WorkflowNode): ResolvedNodeLease {
    if (workflow.host !== this.nodeHost) {
      return 'unheld';
    }
    const entry = this.workflowFiles.kept(path);
    const resolution = entry?.value.workflows.get(workflowName(workflow.ref));
    return entry !== undefined &&
      resolution !== undefined &&
      'workflow' in resolution &&
      resolution.workflow === workflow
      ? entry.lease()
      : 'retired';
  }

  /**
   * Selects tree files accepted by `include`, `filter`, and `only`, then loads
   * them in parallel. A `null` `only` includes every file selected by the
   * other arguments. Returns successful loads and failures in path order.
   */
  private async loadCatalogFiles<T>(
    include: (path: string) => boolean,
    filter: CatalogFilter,
    only: ReadonlySet<string> | null,
    load: (path: string) => Promise<T>,
  ): Promise<CatalogFileLoads<T>> {
    const matches = catalogFileMatcher(
      filter,
      filter.owner?.scope === 'imports' ? await this.importedFrames(filter.owner.frameId) : null,
    );
    const paths = [...this.getFrameTree().entries.keys()]
      .filter(
        (path) =>
          include(path) &&
          (only === null || only.has(path)) &&
          matches(path, () => this.getFileFrame(path)),
      )
      .sort();
    const results = await Promise.all(
      paths.map(async (path): Promise<LoadedCatalogFile<T> | FailedCatalogFile> => {
        try {
          return { path, loaded: await load(path) };
        } catch (error) {
          return { path, error: ensureError(error) };
        }
      }),
    );
    const loads: CatalogFileLoads<T> = { files: [], failed: [] };
    for (const result of results) {
      if ('error' in result) {
        loads.failed.push(result);
      } else {
        loads.files.push(result);
      }
    }
    return loads;
  }

  /** Returns the deepest frame hosting `path`, or `null` when no frame applies. */
  getFileFrame(path: string): RouteChainEntry | null {
    return fileFrameIn(this.getRouteTrie(), path);
  }

  /** Returns the frames hosting `path`, outermost first and the deepest host last. */
  getFileFrames(path: string): RouteChainEntry[] {
    return fileFramesIn(this.getRouteTrie(), path);
  }

  /** Returns the deepest frame hosting `routeId`, or `null` when no frame applies. */
  getRouteHost(routeId: string): RouteChainEntry | null {
    return routeHostIn(this.getRouteTrie(), routeId);
  }

  /** The {@link RouteLayoutConflict} of the file at `path`, or `null`. */
  private layoutConflictAt(path: string): RouteLayoutConflict | null {
    return (
      this.getRouteTrie().conflicts.find(
        (conflict): conflict is RouteLayoutConflict =>
          isLayoutConflict(conflict) && conflict.path === path,
      ) ?? null
    );
  }

  /**
   * Returns placement issues for the workflow file at `path`. These include
   * layout conflicts and unbound host route params for each valid workflow.
   */
  private workflowPlacementIssues(path: string, file: WorkflowFile): DocumentIssue[] {
    const layout = this.layoutConflictAt(path);
    return [
      ...(layout === null || layout.document !== 'workflows' ? [] : [layoutIssue(layout)]),
      ...this.parameterizedWorkflowViewIssues(path, file),
    ];
  }

  /** Returns an issue for each valid workflow whose host route has unbound params. */
  private parameterizedWorkflowViewIssues(path: string, file: WorkflowFile): DocumentIssue[] {
    const host = this.getFileFrame(path);
    if (host === null) {
      return [];
    }
    const { unbound } = splitBoundParams(host.params);
    if (unbound.length === 0) {
      return [];
    }
    return [...file.workflows].flatMap(([name, resolution]): DocumentIssue[] =>
      'error' in resolution
        ? []
        : [
            {
              kind: 'workflow_parameterized_view',
              pointer: `/workflows/${name}`,
              message: WorkflowViewParameterizedError.describe(
                workflowRef(path, name),
                host.frameDocumentId,
                unbound,
              ),
            },
          ],
    );
  }

  /**
   * Groups same-name workflows by owner, the frame whose
   * `+/detections/workflows/<name>` page shows them.
   */
  private async workflowNameConflicts(): Promise<
    Array<{ path: string; name: string; ownerFrameId: string; others: string[] }>
  > {
    const { entries } = await this.listEffectiveWorkflows(
      ALL_CATALOG_FILES,
      'all',
      null,
      workflowRef,
    );
    const byOwnerAndName = new Map<string, Array<{ entry: WorkflowEntry; owner: string }>>();
    for (const entry of entries) {
      const owner = ownerFrameId(entry.fileFrame);
      if (owner === null) {
        continue;
      }
      const key = JSON.stringify([owner, entry.name]);
      byOwnerAndName.set(key, [...(byOwnerAndName.get(key) ?? []), { entry, owner }]);
    }
    return [...byOwnerAndName.values()]
      .filter((group) => group.length > 1)
      .flatMap((group) =>
        group.map(({ entry, owner }) => ({
          path: entry.path,
          name: entry.name,
          ownerFrameId: owner,
          others: group.filter((other) => other.entry !== entry).map((other) => other.entry.ref),
        })),
      );
  }

  /** Every frame document id in the tree, built once per tree. */
  private getFrameDocumentIds(): Set<string> {
    const state = this.state;
    state.frameDocumentIds ??= new Set(
      [...state.tree.entries.keys()]
        .filter((path) => isFileOfKind(path, 'frame'))
        .map((path) => pathToFrameDocumentId(path)),
    );
    return state.frameDocumentIds;
  }

  // TODO: Resolve route parts lazily and track the files they read.
  // Pages need frames, pages, and templates; workflows need frames, workflows,
  // and templates; resources need frames and resources. Cache each part on
  // first use and derive dependencies from the parts each consumer reads.
  // Replace the separate walks in resolveFrame, resolveRoutePlan,
  // resolveSharedView, getRouteDependencies, resolveRouteDescent, and
  // resolvePage. Resource resolution should not load page titles or depend on
  // page files.
  /** Resolves `target` to a matched route and its breadcrumb chain. */
  private async resolveFrame(target: RouteViewTarget): Promise<ResolvedRoute> {
    const { match, id, query } = await this.matchTarget(target);
    // The trie says which ids a page serves, so those reads join the chain's
    // rather than trailing it — one round trip per resolution, which in the
    // browser is one bulk request rather than one per document. An ancestor's
    // page is read for its title alone, so a broken one degrades that crumb's
    // label instead of failing the route being rendered.
    const [documents, pageDoc, chainPages] = await Promise.all([
      Promise.all(match.chain.map((entry) => this.loadDocument(entry.frameDocumentId))),
      match.pageId === undefined ? undefined : this.loadPageDocument(match.pageId),
      Promise.all(
        match.chain.map((entry) =>
          entry.pageId === undefined
            ? undefined
            : this.loadPageDocument(entry.pageId).catch(() => undefined),
        ),
      ),
    ]);
    if (this.includeLocal && !isLocalRoute(match)) {
      return this.shared.resolveFrame(target);
    }
    const chain: ResolvedChainEntry[] = match.chain.map((entry, i) => ({
      entry,
      document: documents[i]!,
      title: chainPages[i]?.definition.title ?? lastSegmentOf(entry.frameId),
    }));
    // The view source is the chain's deepest frame — the leaf frame itself for a
    // frame-served route, or the nearest ancestor frame for a page-served one.
    const viewSource = chain[chain.length - 1];
    if (viewSource === undefined) {
      // No frame in the chain: a page with no frame to render against, or the
      // degenerate empty-id root. Both are dead routes.
      if (match.pagePath !== undefined) {
        throw new PageViewSourceError(match.matchedPath, match.pagePath);
      }
      throw new FrameNotFoundError(id);
    }

    // Every param the chain declares, keyed by name, remembering the declaring
    // document so a validation issue can be pointed back at its source.
    // Validate the bound values (path + explicit query) against them — the
    // canonical place both the page and `@block/frame` (each call
    // `resolveView`) check.
    const declaredByName = new Map<
      string,
      { param: FrameParam; document: MergedDocument<'frame_definition'> }
    >();
    for (const { document } of chain) {
      for (const param of document.definitionNode.view.params) {
        declaredByName.set(param.name, { param, document });
      }
    }
    // Frame params are the route's path params plus any query param the chain
    // *declares* (`definition.params`). Undeclared query params are
    // `@expr/url_state`-owned view state (tab, timerange, …) — not
    // frame-defining — so they are dropped here and never seeded into the
    // frame's context or threaded into `@block/frame`; those bindings read
    // them from the URL directly. Path params win over a same-named query.
    const boundParams: Record<string, string> = {};
    for (const [name, value] of Object.entries(query)) {
      if (declaredByName.has(name)) {
        boundParams[name] = value;
      }
    }
    Object.assign(boundParams, match.params);

    const issues = validateFrameParamValues(
      [...declaredByName.values()].map((declared) => declared.param),
      boundParams,
    );
    if (issues.length > 0) {
      throw new FrameParamError(
        match.matchedPath,
        attachParamSources(issues, (issue) => {
          const declared = declaredByName.get(issue.name);
          if (!declared) {
            return undefined;
          }
          const pointer = frameParamPointer(declared.document.definition, issue.name);
          const location = declared.document.getLocation(pointer);
          return {
            documentPath: declared.document.path,
            pointer,
            ...(location ? { line: location.line, column: location.column } : {}),
          };
        }),
      );
    }

    // TODO(param-where-validation): cross-check that every author-written
    // `{Name:Type}` placeholder in a view table's `where` resolves to a param
    // declared somewhere in this chain (`declaredByColumn`). Today an
    // undeclared/typo'd placeholder (e.g. `{SrvName:String}` for a
    // `ServiceName` param) slips through compile + resolve and fails opaquely
    // at the database ("parameter not set"), with no document pointer. The
    // check belongs here because the declared-param set is chain-aware
    // (spans the route), while the placeholders live in the view node's
    // table `where`s (scan via `scanPlaceholders`); on a miss, raise a
    // `FrameParamError` with a `FrameParamSource` pointing at the offending
    // `where` (and ideally a "did you mean <closest declared>?" hint).

    // Path params reach the view for auto-scoping. Query-only params stay
    // out — they reach the page via the seeded context, not the auto-WHERE.
    const { scope, paths: scopePaths } = await this.routeScope(match);
    const values = invocationValuesFor(
      match.params,
      {},
      {
        frameId: match.frameId,
        hostFrameId: hostRoute(match).frameId,
      },
    );

    // A page-served leaf renders the page document's page over the view
    // source's view, under the page's own title; a frame-served leaf renders
    // nothing and takes the frame's title. `resolveRenderedRoute` answers the
    // same page-beats-frame question in paths, for callers that want the file
    // without loading it.
    let rootDoc: RouteDocument;
    let title: string;
    let pageSettings: FrameSettings | undefined;
    if (pageDoc !== undefined) {
      rootDoc = pageDoc;
      title = pageDoc.definition.title;
      pageSettings = pageDoc.definition.settings;
    } else {
      // A frame-served leaf renders nothing and has no title of its own, so the
      // route names itself.
      rootDoc = viewSource.document;
      title = match.frameId;
    }

    const settings = foldRouteSettings(
      chain.map(({ document }) => document.definition.settings),
      pageSettings,
    );

    return {
      routeId: match.routeId,
      matchedPath: match.matchedPath,
      frameId: match.frameId,
      viewSourceId: viewSource.entry.frameDocumentId,
      local: isLocalRoute(match),
      rootDoc,
      title,
      settings,
      params: boundParams,
      scope,
      values,
      scopePaths,
      chain,
    };
  }

  /**
   * Resolves `target` and applies its route scope. Throws when the route is
   * missing or has unbound params.
   */
  async resolveRouteView(target: RouteViewTarget): Promise<RouteView> {
    const route = await this.resolveFrame(target);
    return { route, ...(await this.bindRouteView(route)) };
  }

  /**
   * Compiles the route's view and binds the route's values into the
   * parameterized view of the route's scope. Each call creates one
   * invocation node.
   */
  private async bindRouteView(route: ResolvedRoute): Promise<Omit<RouteView, 'route'>> {
    for (;;) {
      const viewNode = await this.resolveRouteViewNode(route);
      // An update can dispose the view node in the microtask between its
      // resolution and this read. The view node is then resolved again, and
      // each further pass follows such an update.
      if (!viewNode.disposed) {
        return {
          viewNode,
          invocation: new ViewInvocationNode(viewNode.parameterize(route.scope), route.values),
        };
      }
    }
  }

  /** The view node of the view source of `route`. */
  private resolveRouteViewNode(route: ResolvedRoute): Promise<ViewNode> {
    return (route.local ? this : this.shared).getViewNode(route.viewSourceId);
  }

  /** Matches `target` and returns its route and query params. */
  private async matchTarget(
    target: RouteViewTarget,
  ): Promise<{ match: RouteMatch; id: string; query: FrameRouteParams }> {
    if ('frame' in target) {
      const { id, query } = target.frame;
      return { match: await this.resolveRoute(id), id, query };
    }
    const { id, params } = target.route;
    const unbound = findMissingLinkParams(id, Object.keys(params));
    if (unbound.length > 0) {
      throw new UnboundRouteParamsError(id, unbound);
    }
    const { segments, query } = resolveFrameLinkTarget(id, params);
    const match = matchRoute(this.getRouteTrie(), id === '' ? [] : segments);
    if (match === null) {
      throw new FrameNotFoundError(id);
    }
    return { match, id, query };
  }

  /**
   * Returns the scope of the route's pattern and the frame paths used to
   * build it. The scope is built once per pattern while its chain and the
   * chain's files are unchanged; a rejected build is dropped so the next
   * resolution retries it.
   */
  private async routeScope(match: RouteMatch): Promise<{ scope: ViewScope; paths: string[] }> {
    const entries = matchScopeChain(this.getRouteTrie(), parseFrameId(match.frameId));
    const paths = entries.map((entry) => entry.framePath);
    let entry = this.routePatterns.get(match.routeId);
    if (
      entry === undefined ||
      entry.paths.length !== paths.length ||
      entry.paths.some((path, index) => path !== paths[index])
    ) {
      const created: RoutePatternEntry = {
        paths,
        scope: this.buildRouteScope(match, entries),
        built: null,
      };
      created.scope.then(
        (scope) => {
          created.built = scope;
        },
        () => {
          if (this.routePatterns.get(match.routeId) === created) {
            this.routePatterns.delete(match.routeId);
          }
        },
      );
      this.routePatterns.set(match.routeId, created);
      entry = created;
    }
    return { scope: await entry.scope, paths };
  }

  /** Builds the scope of `match`'s pattern from the frames of its scope chain. */
  private async buildRouteScope(
    match: RouteMatch,
    entries: ReturnType<typeof matchScopeChain>,
  ): Promise<ViewScope> {
    const documents = await Promise.all(
      entries.map((entry) => this.loadDocument(entry.frameDocumentId)),
    );
    return viewScopeFor(
      this.interning.cached,
      documents,
      match.params,
      {},
      {
        frameId: '',
        hostFrameId: '',
      },
    ).scope;
  }

  private async resolveRoute(routePath: string): Promise<RouteMatch> {
    return this.matchOrThrow(routePath, matchRoute);
  }

  /**
   * {@link resolveRoute}, with a page's `routes.children` considered too — the
   * descent is the only caller that can act on {@link RouteMatch.section}, so
   * every other entry point keeps answering for the routes files define rather
   * than silently substituting a section's host.
   */
  private async resolveRouteOrSection(routePath: string): Promise<RouteMatch> {
    return this.matchOrThrow(routePath, matchRouteOrSection);
  }

  private async matchOrThrow(
    routePath: string,
    matcher: (trie: RouteTrie, segments: readonly RouteSegment[]) => RouteMatch | null,
  ): Promise<RouteMatch> {
    const match = matcher(this.getRouteTrie(), parseFrameId(routePath));
    if (match === null) {
      throw new FrameNotFoundError(routePath);
    }
    return match;
  }

  /**
   * The navigable frame hierarchy: route shape and routes only. Titles
   * live in the frame and page documents, so a caller that renders them
   * resolves those itself. Built once per tree, like {@link getRouteTrie}.
   */
  getNavTree(): FrameNavNode[] {
    const state = this.state;
    state.navTree ??= buildFrameNavTree(this.getRouteTrie());
    return state.navTree;
  }

  /**
   * The inherited routes of `host`, as nav nodes, or `null` when the host has
   * an unbound param or is itself an inherited route. A host without a frame,
   * such as a workspace root without one, lists only the pages that a frame
   * in their layer supplies a view for. Built once per host route and set of
   * `+` layers per tree, so the instances of one entity share their routes.
   */
  getInheritedNavRoutes(host: FrameNavHost): FrameNavNode[] | null {
    const layers = frameNavHostLayers(this.getRouteTrie(), host);
    if (layers === null) {
      return null;
    }
    const state = this.state;
    const key = [host.matchedPath, ...layers.map((layer) => layer.routeId)].join('\u0000');
    let routes = state.inheritedNavRoutes.get(key);
    if (routes === undefined) {
      routes = buildInheritedNavRoutes(
        host.matchedPath,
        layers,
        this.getRouteHost(host.matchedPath) !== null,
      );
      state.inheritedNavRoutes.set(key, routes);
    }
    return routes;
  }

  /**
   * Returns validation routes for a frame or page file. An inherited file
   * includes each host route that serves it unless a frame below `+` sets
   * `scope.inherit: false`. A frame load error returns only the declared route.
   */
  async inheritedTestRoutes(routeId: string): Promise<string[]> {
    if (inheritedSegmentCount(routeId) === 0) {
      return [routeId];
    }
    const match = await this.matchRoutePath(routeId);
    const inherited = match?.inherited;
    if (match == null || inherited == null) {
      return [routeId];
    }
    const own = match.chain.filter((entry) => inheritedSegmentCount(entry.matchedPath) > 0);
    // A frame that fails to load is rendered once, where its own route
    // reports the error, rather than aborting the enumeration of every route.
    const documents = await Promise.all(
      own.map((entry) => this.loadDocument(entry.frameDocumentId).catch(() => null)),
    );
    if (
      documents.some(
        (document) => document === null || document.definition.scope?.inherit === false,
      )
    ) {
      return [routeId];
    }
    const host = inherited.host.matchedPath;
    const tree = this.state.tree;
    const hosts = [...this.getFrameDocumentIds()].filter(
      (id) =>
        inheritedSegmentCount(id) === 0 &&
        (host === '' || id === host || id.startsWith(`${host}/`)) &&
        findPagePath(tree, id) !== undefined,
    );
    const trie = this.getRouteTrie();
    const servedBy = (candidate: RouteMatch) =>
      candidate.pageId ?? candidate.chain.at(-1)?.frameDocumentId;
    const served = (candidate: RouteMatch | null) =>
      candidate !== null && candidate.chain.length > 0 && servedBy(candidate) === servedBy(match);
    const routes = [
      routeId,
      ...hosts.map((id) => `${id}/${INHERITED_ROUTE_SEGMENT}/${inherited.path}`),
    ];
    return [...new Set(routes)].filter((route) => served(matchRoute(trie, parseFrameId(route))));
  }

  /**
   * Resolves a concrete route path against the workspace, or `null` when
   * nothing is routed there. The read-only counterpart to {@link resolveView}:
   * it answers *what* a path names — route, bound params, frame chain —
   * without loading documents or compiling anything.
   *
   * A path naming a section reports the page that declares it, with the key in
   * {@link RouteMatch.section}: the page is the route, and a caller that ignores
   * the field gets the same answer for a section as for its page. The key is a
   * candidate — confirming that the page declares it means reading the page
   * document, and this reads none. It matches against the loaded frame tree,
   * so it answers synchronously.
   */
  matchRoutePath(routePath: string): RouteMatch | null {
    return matchRouteOrSection(this.getRouteTrie(), parseFrameId(routePath));
  }

  /**
   * The document a route path renders, and the params that route binds — `null`
   * when nothing renders there. A `*.page.json` at the route wins over the
   * `*.frame.json`, matching the `rootDoc` choice {@link resolveFrame} makes;
   * this is that choice stated in paths rather than loaded documents, so a
   * caller outside the store never has to restate the precedence.
   *
   * `params` carries only what a concrete segment bound
   * ({@link splitBoundParams}): matching a route binds each `{Name}`
   * segment to its own placeholder text, and a caller that passed that on as a
   * value would scope the view to an entity that cannot exist.
   *
   * A file leaf (`*.md`) renders through {@link resolveFile}, not a frame
   * document, so it resolves to `null` here rather than to the frame it renders
   * within — a caller that wants that frame reads {@link RouteMatch.chain}.
   *
   * A path naming a section reports the page that declares it, which is the file
   * the section was authored in and the document a `--page` override replaces.
   * The page is read to confirm the section, so a last segment that is no
   * `routes.children` key of the page resolves to `null`, as
   * {@link resolveRouteDescent} throws for it.
   */
  async resolveRenderedRoute(routePath: string): Promise<RenderedRoute | null> {
    const match = this.matchRoutePath(routePath);
    if (match === null || match.filePath !== undefined) {
      return null;
    }
    if (match.section !== null && match.pageId !== undefined) {
      const page = await this.loadPageDocument(match.pageId);
      if (page.definition.routes?.children?.[match.section] === undefined) {
        return null;
      }
    }
    const viewSourcePath = match.chain.at(-1)?.framePath ?? null;
    const documentPath = match.pagePath ?? viewSourcePath;
    if (documentPath === null) {
      return null;
    }
    return {
      routeId: match.section === null ? match.routeId : `${match.routeId}/${match.section}`,
      documentPath,
      params: splitBoundParams(match.params).bound,
      viewSourcePath,
    };
  }

  /**
   * What a route path renders: the page or frame it mounts, and the section of
   * that page being shown.
   *
   * Both come out of one document. A page's `routes.children` supplies its
   * sections, and `routes.default` names the one filling the outlet at the
   * page's own URL, so a route showing a section reads the frame chain and one
   * page — what a route showing a whole page already reads.
   *
   * The default section is resolved in place rather than redirected to, so a
   * page's own URL and that section's URL render the same tree.
   *
   * Throws {@link FrameNotFoundError} when nothing is routed at `routePath`,
   * including a path that names a section the page does not declare. A
   * `routes.default` naming no key renders the page alone: a mistyped default
   * should not take the page down with it, and `validateAll` reports it.
   */
  async resolveRouteDescent(routePath: string): Promise<RouteDescent> {
    const match = await this.resolveRouteOrSection(routePath);
    // One round trip for both: the frame chain, which the caller's follow-up
    // `resolveView` needs, and the page this route renders.
    const [, page] = await Promise.all([
      Promise.all(match.chain.map((entry) => this.loadDocument(entry.frameDocumentId))),
      match.pageId === undefined ? undefined : this.loadPageDocument(match.pageId),
    ]);

    // Every chain entry is an ancestor of the matched node, so the deepest is
    // the view source — for the section too, which renders against it.
    const host: RouteHostLevel = {
      frameId: match.frameId,
      routeId: match.routeId,
      matchedPath: match.matchedPath,
      viewSourceId: match.chain[match.chain.length - 1]?.frameDocumentId ?? null,
      title: page?.definition.title ?? match.frameId,
      params: splitBoundParams(match.params).bound,
      pagePath: match.pagePath ?? null,
    };

    const key = match.section ?? page?.definition.routes?.default;
    const section = key === undefined ? undefined : page?.definition.routes?.children?.[key];
    if (key === undefined || section === undefined) {
      if (match.section !== null) {
        throw new FrameNotFoundError(routePath);
      }
      return { host, section: null };
    }
    return {
      host,
      section: {
        key,
        // A section key admits no `/`, so appending it to an encoded frame id
        // keeps that id encoded.
        frameId: `${host.frameId}/${key}`,
        matchedPath: `${host.matchedPath}/${key}`,
        title: section.title,
        fromPath: match.section !== null,
      },
    };
  }

  /**
   * Resolve a route path to its page and template closure, without resolving a
   * view for it.
   *
   * For a section, an `@block/outlet` needs the document its block was authored
   * in and that document's `@block/use` / `@expr/use` closure, and nothing else
   * — resolving a view would compile its page's view a second time and mint a
   * second runtime, so the section's queries would stop sharing the page's.
   *
   * A section resolves to the page that declares it, so `routeId` and
   * `document` are that page's. Which section to render is the caller's, from
   * the descent it is already holding.
   *
   * Records the same dependency set {@link resolveView} would for this route,
   * so a page resolved without its view still reloads when an ancestor frame or
   * a template file it pulls in changes, not only when the page itself does.
   *
   * Throws {@link FrameNotFoundError} when no page renders at `routeId`.
   */
  async resolvePage(routeId: string): Promise<ResolvedPage> {
    const match = await this.resolveRouteOrSection(routeId);
    if (match.pageId === undefined) {
      throw new FrameNotFoundError(routeId);
    }
    const document = await this.loadPageDocument(match.pageId);
    const [closure, dependencies] = await Promise.all([
      this.loadTemplateClosure(document),
      this.getRouteDependencies(match.matchedPath),
    ]);
    this.recordRouteDependencies(match.matchedPath, dependencies);
    return {
      matchedPath: match.matchedPath,
      document,
      title: document.definition.title,
      contextDocuments: closure.sources,
      usedTypes: renderUsedTypes(document, closure.sources),
    };
  }

  /** The route trie, built once per tree. */
  private getRouteTrie(): RouteTrie {
    const state = this.state;
    state.routeTrie ??= buildRouteTrie(state.tree);
    return state.routeTrie;
  }

  /**
   * The local frame files that the tree does not hold: the ones this store
   * excludes, and {@link FrameStoreOptions.localPaths}. They name the target of
   * a reference that a shared document must not make.
   */
  private *excludedLocalFrameFiles(state: FrameStoreState): Generator<string> {
    for (const path of [...state.files.entries.keys(), ...this.absentLocalPaths]) {
      if (!state.tree.entries.has(path) && isLocalPath(path) && this.matchesFrameFile(path)) {
        yield path;
      }
    }
  }

  /**
   * The route trie that validation matches a route reference against: the
   * routes of the tree, and the routes of {@link excludedLocalFrameFiles}, so
   * that a reference to a local route matches where the tree has no local file.
   */
  private referenceTrie(): RouteTrie {
    const state = this.state;
    if (state.referenceTrie === null) {
      const excluded = [...this.excludedLocalFrameFiles(state)];
      state.referenceTrie =
        excluded.length === 0
          ? this.getRouteTrie()
          : buildRouteTrie({
              entries: new Map(
                [...state.tree.entries.keys(), ...excluded].map((path) => [path, null]),
              ),
            });
    }
    return state.referenceTrie;
  }

  /**
   * Validates workflows and their secret declarations. Execution checks permit
   * unresolved branch secrets so detection can continue after delivery failures.
   * `path` is a `*.workflows.json` file. The checks are the
   * ones {@link validateAll} runs for the file through
   * {@link checkWorkflowFile}. Document schema checks are cached on the
   * document. Workflow resolutions come from the dependency-aware {@link workflowFiles}.
   * {@link resolveHostRoute} checks the view a workflow runs on.
   */
  async validateWorkflowFile(
    path: string,
    options: { purpose: 'validation' | 'execution' } = { purpose: 'validation' },
  ): Promise<Error[]> {
    return (await this.checkWorkflowFile(path, options.purpose)).errors;
  }

  /**
   * Checks a workflow file's schema, references, SQL text, workflow
   * definitions, and placement. Both {@link validateWorkflowFile} and
   * {@link validateAll} use these checks for `*.workflows.json` files.
   * A partial document gets only the schema check.
   * `definition` is `invalid` when loading or schema validation fails.
   */
  private async checkWorkflowFile(
    path: string,
    purpose: 'validation' | 'execution',
  ): Promise<{ errors: Error[]; definition: 'valid' | 'invalid' | 'partial' }> {
    let file: WorkflowFile;
    try {
      file = await this.loadWorkflowFile(path, 'validation');
    } catch (error) {
      return { errors: [ensureError(error)], definition: 'invalid' };
    }
    const { document } = file;
    const definition = workflowDocumentSchemaError(document, path);
    const errors: Error[] = definition === null ? [] : [definition];
    if (holdsPartialValue(document)) {
      return { errors, definition: 'partial' };
    }
    if (purpose === 'validation') {
      errors.unshift(...file.branchErrors);
    }
    const refError = validateRefTargets(
      path,
      document,
      this.getFrameTree(),
      this.referenceTrie(),
      this.isMissingFile,
    );
    if (refError !== null) {
      errors.push(refError);
    }
    const issues = [
      ...validateSQLText(document),
      ...workflowDefinitionIssues(file),
      ...this.workflowPlacementIssues(path, file),
    ];
    if (issues.length > 0) {
      errors.push(new FrameValidationError(path, document, issues));
    }
    return { errors, definition: definition === null ? 'valid' : 'invalid' };
  }

  /**
   * Offline check: walks every frame in the workspace and runs all
   * validation phases independently per frame. Errors from one phase
   * do not short-circuit the others; transitive-frame issues are
   * reported on the transitive frame's own row.
   */
  async validateAll(options?: {
    /**
     * An explicit set of workspace file paths to validate. Used by the
     * changed-files flow, whose affected targets are exact paths resolved from
     * the dependency graph — passed as a set rather than reconstructed as globs.
     * A path not in the tree selects nothing. Absent, every frame, page, and
     * templates file is validated. The full tree stays the resolution universe
     * either way, so a selected frame's transitive dependencies still resolve.
     */
    only?: ReadonlySet<string>;
  }): Promise<{
    /** Whether validation found no errors. */
    ok: boolean;
    /**
     * The validation findings, each at the workspace file and position that
     * holds it, sorted by path, line, and column. Warnings don't affect `ok`.
     */
    diagnostics: { errors: ValidationDiagnostic[]; warnings: ValidationDiagnostic[] };
    matched: number;
  }> {
    const tree = this.getFrameTree();
    const trie = this.getRouteTrie();

    const only = options?.only;
    const selects = (path: string): boolean => !only || only.has(path);
    // Manifest reads run alongside the document checks below.
    const packFileErrors = this.packFileErrors(only);

    const selectedOfKind = (kind: FileKind) =>
      [...tree.entries.keys()].filter((path) => isFileOfKind(path, kind) && selects(path));
    // The selected frames and pages by id, with the path of the file that defines each.
    const framePaths = new Map(
      selectedOfKind('frame').map((path) => {
        const id = pathToFrameDocumentId(path);
        return [id, findFramePath(tree, id)!];
      }),
    );
    const pagePaths = new Map(
      selectedOfKind('page').map((path) => {
        const id = pathToPageId(path);
        return [id, findPagePath(tree, id)!];
      }),
    );

    const errorFindings: ValidationDiagnostic[] = [];
    // Resolves a finding's workspace path from its frame or page id; other ids are paths.
    const pathOf = (id: string) => framePaths.get(id) ?? pagePaths.get(id) ?? id;
    const record = (id: string, error: Error) => {
      errorFindings.push(...errorDiagnostics(id, pathOf(id), error));
    };

    // Records the error of a document validator. It returns `partial` when the
    // document's source is incomplete or invalid JSON. The other checks of such
    // a document would read only the part of the value that the parser recovered.
    const checkDefinition = (
      id: string,
      document: Pick<JSONDocument<unknown>, 'syntaxError'>,
      validate: () => void,
    ): 'valid' | 'invalid' | 'partial' => {
      const error = definitionError(validate);
      if (error !== null) {
        record(id, error);
      }
      if (holdsPartialValue(document)) {
        return 'partial';
      }
      return error === null ? 'valid' : 'invalid';
    };

    const recordConfigureIssues = (
      id: string,
      document: SourceLocatableDocument,
      templates: TemplatesDefinition | undefined,
    ) => {
      const issues = templateConfigureIssues(templates).flatMap(({ pointer, messages }) =>
        messages.map((message): DocumentIssue => ({
          kind: 'template_configure',
          pointer,
          message,
        })),
      );
      if (issues.length > 0) {
        record(id, new FrameValidationError(id, document, issues));
      }
    };

    const warningFindings: ValidationDiagnostic[] = [];
    const recordWarnings = (
      id: string,
      document: SourceLocatableDocument,
      issues: readonly DocumentIssue[],
    ) => {
      for (const issue of issues) {
        warningFindings.push(issueDiagnostic(id, locateDocumentIssue(document, issue, true)));
      }
    };

    const secretFileIds = selectedOfKind('secret');
    const templatesFileIds = selectedOfKind('templates');
    const workflowsFileIds = selectedOfKind('workflows');
    const resourcesFileIds = selectedOfKind('resources');
    const connectorsFileIds = selectedOfKind('connectors');

    // An overlay with no base file to layer onto is a validation error, not a
    // silent no-op (design §6.2). A base-backed overlay's own schema is
    // validated when its merged base document loads below (recorded under the
    // base frame's id), so only orphans are surfaced here.
    for (const overlayPath of tree.overlays.keys()) {
      if (!selects(overlayPath)) {
        continue;
      }
      const basePath = toBasePath(overlayPath);
      if (basePath !== null && !tree.entries.has(basePath)) {
        record(overlayPath, new OverlayBaseMissingError(overlayPath, basePath));
      }
    }

    for (const [path, error] of await packFileErrors) {
      record(path, error);
    }

    // The section ids that the link check of `document` needs. A section id is
    // `<page id>/<section>`, which the route trie does not match, and only the
    // page document holds its `routes.children`. So each route the document
    // names that the trie does not match loads the page named by its parent id,
    // when the tree has one. The loads are cached, so the page pass below
    // reuses them.
    const sectionRouteIdsFor = async (document: LinkingDocument): Promise<Set<string>> => {
      const linkedPageIds = new Set<string>();
      for (const id of [...literalRouteIds(document), ...markdownRouteIds(document)]) {
        const parent = id.slice(0, Math.max(id.lastIndexOf('/'), 0));
        if (
          parent !== '' &&
          !linkedPageIds.has(parent) &&
          matchRoute(trie, parseFrameId(id)) === null &&
          findPagePath(tree, parent) !== undefined
        ) {
          linkedPageIds.add(parent);
        }
      }
      const ids = await Promise.all(
        [...linkedPageIds].map(async (pageId) => {
          const page = await this.loadPageDocument(pageId).catch(() => undefined);
          return Object.keys(page?.definition.routes?.children ?? {}).map(
            (key) => `${pageId}/${key}`,
          );
        }),
      );
      return new Set(ids.flat());
    };
    // Validate document links, route references in Markdown cells, and block
    // cells in Markdown text.
    const recordLinkIssues = async (id: string, document: LinkingDocument) => {
      const sections = await sectionRouteIdsFor(document);
      const issues = [
        ...validateFrameLinks(document, trie, sections),
        ...markdownIssues(document, trie, sections),
      ];
      if (issues.length > 0) {
        record(id, new FrameValidationError(id, document, issues));
      }
    };
    // A query's SQL text must not be assembled from context values.
    const recordSQLTextIssues = (id: string, document: LinkingDocument) => {
      const issues = validateSQLText(document);
      if (issues.length > 0) {
        record(id, new FrameValidationError(id, document, issues));
      }
    };

    await Promise.all([
      ...[...framePaths.keys()].map(async (id) => {
        let document: MergedDocument<'frame_definition'>;
        try {
          document = await this.loadDocument(id);
        } catch (error) {
          record(id, error as Error);
          return;
        }

        const definition = checkDefinition(id, document, () =>
          validateFrameDefinition(document, id),
        );
        if (definition === 'partial') {
          return;
        }
        const refError = validateRefTargets(
          id,
          document,
          tree,
          this.referenceTrie(),
          this.isMissingFile,
        );
        if (refError !== null) {
          record(id, refError);
        }
        recordSQLTextIssues(id, document);
        await recordLinkIssues(id, document);

        // Compiling a view that fails the view schema throws errors from inside
        // the compiler, such as a `TypeError`.
        if (definition === 'invalid' && !viewMatchesSchema(document)) {
          return;
        }
        const placeholderIssues = validateViewScalarPlaceholders(
          document.definition.view,
          this.dialect.query,
        );
        if (placeholderIssues.length > 0) {
          record(id, new FrameValidationError(id, document, placeholderIssues));
        }
        try {
          const view = await this.getViewNode(id);
          recordWarnings(
            id,
            document,
            validateViewTables(view, new Set(Object.keys(document.definition.view.tables))),
          );
          // A measure an engine cannot lower is dropped at render, so the panels
          // that read it fail with an unresolvable name and no reason. Reported
          // here, where the author still has the frame in front of them.
          const measureIssues = validateViewMeasures(view);
          if (measureIssues.length > 0) {
            record(id, new FrameValidationError(id, document, measureIssues));
          }
          const columnIssues = validateDeclaredColumns(view);
          if (columnIssues.length > 0) {
            record(id, new FrameValidationError(id, document, columnIssues));
          }
        } catch (error) {
          record(id, viewError(id, document, error as Error));
        }
      }),
      ...secretFileIds.map(async (fileId) => {
        try {
          await this.loadSecretDocument(fileId);
        } catch (error) {
          record(fileId, ensureError(error));
        }
      }),
      ...templatesFileIds.map(async (fileId) => {
        let document: MergedDocument<'templates_file_definition'>;
        try {
          document = await this.loadTemplatesDocument(fileId);
        } catch (error) {
          record(fileId, error as Error);
          return;
        }
        if (
          checkDefinition(fileId, document, () => validateTemplatesFile(document, fileId)) ===
          'partial'
        ) {
          return;
        }

        recordConfigureIssues(fileId, document, document.definition.templates);
        const refError = validateRefTargets(
          fileId,
          document,
          tree,
          this.referenceTrie(),
          this.isMissingFile,
        );
        if (refError !== null) {
          record(fileId, refError);
        }
        recordSQLTextIssues(fileId, document);
        await recordLinkIssues(fileId, document);
      }),
      ...workflowsFileIds.map(async (fileId) => {
        let document: MergedDocument<'workflows_file_definition'>;
        try {
          document = await this.loadWorkflowsDocument(fileId);
        } catch (error) {
          record(fileId, error as Error);
          return;
        }
        recordWarnings(fileId, document, staleOverrideIssues(document));
        const { errors, definition } = await this.checkWorkflowFile(fileId, 'validation');
        for (const error of errors) {
          record(fileId, error);
        }
        if (definition === 'partial') {
          return;
        }
        recordConfigureIssues(fileId, document, document.definition.templates);
        await recordLinkIssues(fileId, document);
      }),
      ...connectorsFileIds.map(async (fileId) => {
        let file: ConnectorsFile;
        try {
          file = await this.loadConnectorsFile(fileId);
        } catch (error) {
          record(fileId, ensureError(error));
          return;
        }
        recordWarnings(fileId, file.document, staleOverrideIssues(file.document));
        recordConfigureIssues(fileId, file.document, file.document.definition.templates);
        for (const error of file.errors) {
          record(fileId, error);
        }
        const refError = validateRefTargets(fileId, file.document, tree, trie, this.isMissingFile);
        if (refError !== null) {
          record(fileId, refError);
        }
      }),
      ...resourcesFileIds.map(async (fileId) => {
        if (isLocalPath(fileId)) {
          record(fileId, new LocalResourcesFileError(fileId));
          return;
        }
        let file: ResolvedResourcesFile;
        try {
          file = await this.resolveResourcesFile(fileId);
        } catch (error) {
          record(fileId, ensureError(error));
          return;
        }
        recordWarnings(fileId, file.document, staleOverrideIssues(file.document));
        recordConfigureIssues(fileId, file.document, file.document.definition.templates);
        const { resourceChecks } = this;
        const result = checkResources({
          path: fileId,
          duplicateNames: file.document.duplicateNames,
          entries: file.entries,
          frameId: file.frameId,
          tables: file.tables,
          build: file.document.definitionNode.cached,
          reachable: (table) =>
            resourceChecks === null ? [] : reachableBindings(table.table.viewRelation),
          checks: this.resourceChecks,
        });
        const issues = [
          ...file.issues,
          ...result.errors,
          ...tableDeclarationIssues(
            file.tableDeclarations,
            file.document.definitionNode.cached,
            resourceChecks,
          ),
        ];
        if (issues.length > 0) {
          record(fileId, new FrameValidationError(fileId, file.document, issues));
        }
      }),
      ...[...pagePaths.keys()].map(async (id) => {
        let document: MergedDocument<'page_definition'>;
        try {
          document = await this.loadPageDocument(id);
        } catch (error) {
          record(id, error as Error);
          return;
        }
        if (
          checkDefinition(id, document, () => validatePageDefinition(document, id)) === 'partial'
        ) {
          return;
        }

        recordConfigureIssues(id, document, document.definition.templates);
        const sectionIssues = validatePageSections(document, id, trie);
        if (sectionIssues.length > 0) {
          record(id, new FrameValidationError(id, document, sectionIssues));
        }

        const refError = validateRefTargets(
          id,
          document,
          tree,
          this.referenceTrie(),
          this.isMissingFile,
        );
        if (refError !== null) {
          record(id, refError);
        }
        recordSQLTextIssues(id, document);
        await recordLinkIssues(id, document);
      }),
    ]);

    // Check names across all workflows, then report conflicts only for selected files.
    const nameIssues = new Map<string, DocumentIssue[]>();
    for (const conflict of await this.workflowNameConflicts()) {
      if (!selects(conflict.path)) {
        continue;
      }
      const issues = nameIssues.get(conflict.path) ?? [];
      issues.push({
        kind: 'workflow_name_conflict',
        pointer: `/workflows/${conflict.name}`,
        message: `Workflow "${conflict.name}" conflicts with ${conflict.others.join(', ')}. Workflows owned by ${conflict.ownerFrameId === '' ? 'the workspace root' : `"${conflict.ownerFrameId}"`} must have unique names.`,
      });
      nameIssues.set(conflict.path, issues);
    }
    await Promise.all(
      [...nameIssues].map(async ([path, issues]) => {
        const document = await this.loadWorkflowsDocument(path);
        record(path, new FrameValidationError(path, document, issues));
      }),
    );

    // Compare declarations across all resources files and report conflicts in selected files.
    if (resourcesFileIds.length > 0) {
      const declared = await this.hostedTableDeclarations();
      const conflicts = declaredTableConflicts(declared);
      for (const { path, document } of declared) {
        const issues = conflicts.get(path);
        if (issues !== undefined && selects(path)) {
          record(path, new FrameValidationError(path, document, issues));
        }
      }
    }

    // Route validation runs over the *full* trie so a selected frame's conflict
    // with an unselected sibling is still caught, but only errors keyed to a
    // selected route are reported when an `only` selection is active.
    const selectedRouteIds = only
      ? new Set([...framePaths.keys(), ...pagePaths.keys()])
      : undefined;
    const routeErrors = await validateRoute(
      this.getRouteTrie(),
      (id) => this.loadDocument(id),
      (id) => this.loadPageDocument(id),
    );
    for (const { id, error } of routeErrors) {
      if (selectedRouteIds && !selectedRouteIds.has(id)) {
        continue;
      }
      record(id, error);
    }

    const matched =
      framePaths.size +
      pagePaths.size +
      secretFileIds.length +
      templatesFileIds.length +
      workflowsFileIds.length +
      resourcesFileIds.length;
    const diagnostics = {
      errors: sortUniqueDiagnostics(errorFindings),
      warnings: sortUniqueDiagnostics(warningFindings),
    };
    return { ok: diagnostics.errors.length === 0, diagnostics, matched };
  }

  /**
   * Loads the documents of the view-ref closure of `rootId` for dependency
   * selection. An import that does not load adds its candidate paths to
   * `dependencyPaths` instead, and an import cycle ends at the first frame
   * visited twice.
   */
  private async loadViewGraph(
    rootId: string,
    rootDoc: MergedDocument<'frame_definition'>,
    dependencyPaths: Set<string>,
  ): Promise<Map<string, MergedDocument<'frame_definition'>>> {
    const documents = new Map<string, MergedDocument<'frame_definition'>>();
    documents.set(rootId, rootDoc);
    // Keyed by the importer's locality, which decides the store an import
    // loads from. Each visit awaits only the visits it starts, so a cycle
    // between frames on different import paths settles.
    const visited = new Set<string>([`${rootDoc.local}/${rootId}`]);

    const visit = async (id: string, owner: MergedDocument<'frame_definition'>): Promise<void> => {
      const key = `${owner.local}/${id}`;
      if (visited.has(key)) {
        return;
      }
      visited.add(key);
      const store = owner.local ? this : this.shared;
      // The tree of a store without local files cannot name a local import,
      // so a shared owner gets this error where the load would miss the frame.
      if (!owner.local && this.isLocalFrame(id)) {
        throw new LocalDependencyError(id, owner.path);
      }
      const document = await store.loadDocument(id).catch(() => {
        for (const path of getFramePaths(id)) {
          dependencyPaths.add(path);
        }
        return null;
      });
      if (document === null) {
        return;
      }
      documents.set(id, document);
      await Promise.all(
        getViewFrameRefs(document.definition).map((edgeId) => visit(edgeId, document)),
      );
    };

    await Promise.all(getViewFrameRefs(rootDoc.definition).map((edgeId) => visit(edgeId, rootDoc)));
    return documents;
  }

  /** Returns whether a local file defines frame `id`, including excluded paths. */
  private isLocalFrame(id: string): boolean {
    const state = this.state;
    const path = findFramePath(state.tree, id);
    if (path !== undefined) {
      return isLocalPath(path);
    }
    const excluded = new Set(this.excludedLocalFrameFiles(state));
    return getFramePaths(id).some((candidate) => excluded.has(candidate));
  }

  /** Loads a frame's document by frame id; concurrent calls for one id share one read. */
  private loadDocument(frameDocumentId: string): Promise<MergedDocument<'frame_definition'>> {
    return this.loadOverlaid(FrameStore.frameFiles, frameDocumentId);
  }

  /**
   * Whether the shared store loads the same document at `basePath`, so this
   * store takes that document instead of reading and parsing it again: the
   * base is not a local file, so every file of its overlay chain is shared.
   */
  private sharedLoads(basePath: string): boolean {
    return this.shared !== this && !isLocalPath(basePath);
  }

  /**
   * Whether `base` loads the same document at `basePath`. Both stores must be
   * at the same file tree, and their injected overlays for the file must match.
   */
  private baseLoads(base: FrameStore, basePath: string): boolean {
    if (base.state.files !== this.state.files) {
      return false;
    }
    const overlayPath = overlayPathFor(basePath);
    return (
      overlayPath === null ||
      this.injectedOverlays.get(overlayPath) === base.injectedOverlays.get(overlayPath)
    );
  }

  /**
   * Which overlays layer onto `basePath`, in apply order: the single selection
   * rule, so every document kind picks the same chain. The on-disk
   * `.overrides` file comes first, then an {@link injectedOverlays} entry. An
   * injection is authoritative by being last, not by displacing the file at its path, so a `run --page` replaces the page
   * without discarding what that file otherwise contributed.
   */
  private overlaySources(basePath: string, tree: FrameTree): OverlaySource[] {
    const path = overlayPathFor(basePath);
    if (path === null) {
      return [];
    }
    const injected = this.injectedOverlays.get(path);
    return [
      ...(tree.overlays.has(path) ? [{ read: { path } }] : []),
      ...(injected === undefined ? [] : [{ text: { text: injected, path } }]),
    ];
  }

  /**
   * Reads a base document and its overlay chain (design §6.2, §7) at the
   * tree of `state`, in one read. The base must be an entry of the tree, and
   * an overlay is read only when the tree lists it.
   */
  private async readBaseWithOverlay(
    basePath: string,
    state: FrameStoreState,
  ): Promise<BaseWithOverlay> {
    if (!state.tree.entries.has(basePath)) {
      throw new FileNotFoundError(`File not found: ${basePath}`);
    }
    const overlays = this.overlaySources(basePath, state.tree);
    const paths = [
      basePath,
      ...overlays.flatMap((overlay) => ('read' in overlay ? [overlay.read.path] : [])),
    ];
    const files = await this.files.read(paths, this.reads.signal);
    const texts = new Map(files.map((file) => [file.path, textContents(file.contents)]));
    return {
      baseText: texts.get(basePath)!,
      overlays: overlays.map((overlay) =>
        'text' in overlay
          ? overlay.text
          : { text: texts.get(overlay.read.path)!, path: overlay.read.path },
      ),
    };
  }

  /** Loads a page's document by page id; concurrent calls for one id share one read. */
  private loadPageDocument(pageId: string): Promise<MergedDocument<'page_definition'>> {
    return this.loadOverlaid(FrameStore.pageFiles, pageId);
  }

  /**
   * The frame tree of the current file tree. The returned {@link FrameTree} keeps
   * its identity until an {@link update} changes a frame file, so callers can
   * key derived data on it (see {@link FrameCatalog}).
   */
  getFrameTree(): FrameTree {
    return this.state.tree;
  }

  /**
   * The pack that installed `path`: the nearest published manifest that lists
   * it, with the hash the manifest records for it, or `null` when no published
   * manifest lists `path`. Throws `PackManifestInvalidError` when a manifest
   * that could list `path` does not parse.
   */
  async packOf(path: string): Promise<InstalledPackFile | null> {
    const tree = this.state.tree;
    const manifestPaths = packManifestPathsOf(path).filter((candidate) =>
      tree.packs.has(candidate),
    );
    const manifests = await Promise.all(
      manifestPaths.map((manifestPath) => this.loadPackManifest(manifestPath)),
    );
    for (const [index, manifest] of manifests.entries()) {
      const manifestPath = manifestPaths[index]!;
      const sha256 = manifest.hashes.get(path.slice(packDirOf(manifestPath).length));
      if (sha256 !== undefined) {
        const { integrationId, version } = manifest;
        return { manifestPath, integrationId, version, sha256 };
      }
    }
    return null;
  }

  /**
   * The packs whose manifests are published in the workspace, sorted by
   * directory. A manifest that does not parse is left out; validation reports it.
   */
  async listPacks(): Promise<InstalledPack[]> {
    const manifestPaths = [...this.state.tree.packs.keys()].sort();
    const manifests = await Promise.allSettled(
      manifestPaths.map((manifestPath) => this.loadPackManifest(manifestPath)),
    );
    return manifestPaths.flatMap((manifestPath, index): InstalledPack[] => {
      const loaded = manifests[index]!;
      if (loaded.status === 'rejected') {
        return [];
      }
      return [installedPackOf(manifestPath, loaded.value, loaded.value.hashes.keys())];
    });
  }

  /**
   * Reports files listed in published manifests whose indexed hash differs or
   * whose path is absent. Invalid manifests are reported under their own paths.
   * With `only`, checks selected files and all files listed by selected manifests.
   */
  private async packFileErrors(only: ReadonlySet<string> | undefined): Promise<[string, Error][]> {
    const { files, tree } = this.state;
    const manifestPaths =
      only === undefined
        ? [...tree.packs.keys()]
        : [
            ...new Set(
              [...only].flatMap((path) =>
                isPackManifestPath(path) ? [path] : packManifestPathsOf(path),
              ),
            ),
          ].filter((manifestPath) => tree.packs.has(manifestPath));
    const manifests = await Promise.allSettled(
      manifestPaths.map((manifestPath) => this.loadPackManifest(manifestPath)),
    );
    return manifestPaths.flatMap((manifestPath, index): [string, Error][] => {
      const loaded = manifests[index]!;
      // Report an invalid manifest even when only a file it may list was selected.
      if (loaded.status === 'rejected') {
        return [[manifestPath, ensureError(loaded.reason)]];
      }
      const { integrationId, hashes } = loaded.value;
      const packDir = packDirOf(manifestPath);
      const checksAll = only === undefined || only.has(manifestPath);
      return [...hashes].flatMap(([relPath, sha256]): [string, Error][] => {
        const path = `${packDir}${relPath}`;
        if (!checksAll && !only?.has(path)) {
          return [];
        }
        const hash = files.entries.get(path)?.hash;
        if (hash === undefined) {
          // A store that leaves local files out, such as publication's, holds none of a pack's local files.
          return isLocalPath(path) && this.excludesLocal
            ? []
            : [[path, new PackFileMissingError(path, integrationId)]];
        }
        return hash === sha256
          ? []
          : [[path, new PackFileModifiedError(path, integrationId, overlayPathFor(path))]];
      });
    });
  }

  private loadPackManifest(manifestPath: string): Promise<LoadedPackManifest> {
    return this.packManifests.load(manifestPath, async () => {
      const file = await this.readFile(manifestPath);
      const { integrationId, version, title, icon, files } = parsePackManifest(
        textContents(file.contents),
        manifestPath,
      );
      return {
        value: {
          integrationId,
          version,
          title,
          icon,
          hashes: new Map(files.map((entry) => [entry.path, entry.sha256])),
        },
        paths: [manifestPath],
      };
    });
  }
}

/** The map of `tree` that holds the selected file at `path`. */
function frameTreeMapOf(tree: FrameTree, path: string): Map<string, FileEntry> {
  if (isOverlayPath(path)) {
    return tree.overlays;
  }
  return isPackManifestPath(path) ? tree.packs : tree.entries;
}

/** A catalog file and its loaded value. */
interface LoadedCatalogFile<T> {
  path: string;
  loaded: T;
}

/** A catalog file whose load failed. */
interface FailedCatalogFile {
  path: string;
  error: Error;
}

/** Successful catalog loads and files whose loads failed. */
interface CatalogFileLoads<T> {
  files: LoadedCatalogFile<T>[];
  failed: FailedCatalogFile[];
}

/** One error per entry with issues, and one for the issues outside any entry. */
function resourceEntryErrors(
  path: string,
  document: MergedDocument<'resources_file_definition'>,
  issues: readonly DocumentIssue[],
): Error[] {
  const byEntry = Map.groupBy(issues, (issue) => resourceKeyOf(issue.pointer));
  return [...byEntry].map(([key, entryIssues]) => {
    const error = new FrameValidationError(path, document, entryIssues);
    return key === null
      ? error
      : new CatalogEntryError(qualifiedResourceName(path, key), key, error);
  });
}

/** Returns the resource key addressed by a `/resources` pointer, or `null` for other pointers. */
function resourceKeyOf(pointer: string): string | null {
  const [, section, key] = pointer.split('/');
  return section === 'resources' && key !== undefined ? unescapePointerSegment(key) : null;
}

/** Converts catalog load failures to an error map keyed by file path. */
function failureErrors(failed: readonly FailedCatalogFile[]): Map<string, Error[]> {
  return new Map(failed.map(({ path, error }) => [path, [error]]));
}

/** The path of the frame `id`, or {@link FrameNotFoundError} when the tree holds none. */
function resolveFramePath(tree: FrameTree, id: string): string {
  const path = findFramePath(tree, id);
  if (path === undefined) {
    throw new FrameNotFoundError(id);
  }
  return path;
}

/** The path of the page `id`, or {@link FrameNotFoundError} when the tree holds none. */
function resolvePagePath(tree: FrameTree, id: string): string {
  const path = findPagePath(tree, id);
  if (path === undefined) {
    throw new FrameNotFoundError(id);
  }
  return path;
}

function getViewFrameRefs(definition: FrameDefinition): string[] {
  return Object.keys(definition.view.imports ?? {});
}

/** `roots` and every frame reachable from them through `edges`. */
function reachFrames(
  roots: Iterable<string>,
  edges: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const reached = new Set<string>(roots);
  for (const id of reached) {
    for (const next of edges.get(id) ?? []) {
      reached.add(next);
    }
  }
  return reached;
}

/** Returns one `stale_override_entry` warning for each stale overlay entry. */
function staleOverrideIssues(
  document: Pick<MergedDocument, 'path' | 'staleOverrideEntries'>,
): DocumentIssue[] {
  return document.staleOverrideEntries.map(({ overlayPath, pointer }) => ({
    kind: 'stale_override_entry',
    message:
      `"${overlayPath}" sets \`enabled\` at ${pointer} for an entry that "${document.path}" ` +
      'does not define. The entry has no effect; remove it from the overlay.',
    pointer,
  }));
}

/**
 * Returns the validation error from `validate`, or `null` when it passes.
 * Rethrows errors that are not frame-validation errors.
 */
function definitionError(validate: () => void): FrameValidationError | null {
  try {
    validate();
    return null;
  } catch (error) {
    if (FrameValidationError.is(error)) {
      return error;
    }
    throw error;
  }
}

function workflowDocumentSchemaError(
  document: MergedDocument<'workflows_file_definition'>,
  id: string,
): FrameValidationError | null {
  return definitionError(() => validateWorkflowsFile(document, id));
}

/** Whether one of the `changed` paths is a frame file that only one of the trees holds. */
function framesDiffer(previous: FrameTree, next: FrameTree, changed: ReadonlySet<string>): boolean {
  for (const path of changed) {
    if (
      isFileOfKind(path, 'frame') &&
      frameTreeMapOf(previous, path).has(path) !== frameTreeMapOf(next, path).has(path)
    ) {
      return true;
    }
  }
  return false;
}

/** The route identity a render or a run on `route` records. */
function runtimeRouteOf(route: ResolvedRoute): FrameRuntimeRoute {
  return frameRuntimeRoute({
    routeId: route.routeId,
    frameId: route.frameId,
    hostFrameId: route.values.hostFrameId,
    viewSourceId: route.viewSourceId,
  });
}

/**
 * The files of `route`'s chain and scope, the files of the import closure of
 * `viewNode`, and the paths the closure's hosted resources were read from.
 */
function hostRoutePaths(route: ResolvedRoute, viewNode: ViewNode): string[] {
  return [
    ...route.chain.map((entry) => entry.document.path),
    ...route.scopePaths,
    ...[...viewNode.closure.keys()].flatMap((id) => getFramePaths(id)),
    ...resourcePathsOf(viewNode),
  ];
}

/** The paths the hosted resources of the frames in `view`'s import closure were read from. */
function resourcePathsOf(view: ViewNode): string[] {
  return [...view.closure.values()].flatMap((node) => node.resourcePaths);
}

/**
 * Whether `error`, one of its causes, or an `AggregateError` member is a
 * failed read or an abort, which a later load may not repeat.
 */
function failedRead(error: unknown): boolean {
  return someError(error, (cause) => FrameLoadError.is(cause) || isAbortError(cause));
}

/**
 * Maps file-load failures to store errors and preserves validation errors.
 */
function toFrameLoadFailure(id: string, path: string, error: unknown): Error {
  if (FileNotFoundError.is(error)) {
    return new FrameNotFoundError(id, { cause: error });
  }
  if (FrameValidationError.is(error)) {
    return error;
  }
  return new FrameLoadError(id, path, { cause: error });
}

/**
 * Returns issues for missing template and data files, undeclared local
 * template references, and references from shared documents to local files.
 * Returns `null` when no issues exist. `isMissingFile` is true when the
 * selection covers a path that the current tree does not contain.
 */
function validateRefTargets(
  id: string,
  document: LinkingDocument | MergedDocument<'connectors_file_definition'>,
  tree: FrameTree,
  referenceTrie: RouteTrie,
  isMissingFile: (path: string) => boolean,
): FrameValidationError | null {
  const issues: DocumentIssue[] = [
    ...localReferenceIssues(document, referenceTrie),
    ...localTemplateIssues(document, declaredBlockTemplates(document)),
    // `localReferenceIssues` reports a shared document's reference to a local file.
    ...missingFileIssues(
      document,
      (path) => (document.local || !isLocalPath(path)) && isMissingFile(path),
    ),
  ];
  const reported = new Set(issues.map((issue) => issue.message));
  for (const fileId of new Set([
    ...document.refs.templateFiles,
    ...document.refs.lazyTemplateFiles,
  ])) {
    if (!document.local && isLocalPath(fileId)) {
      // A declaration-level `use` has no fragment, so it is reported here.
      const message = LocalDependencyError.describe(fileId, document.path);
      if (!reported.has(message)) {
        issues.push({ kind: 'local_dependency', message, pointer: '' });
      }
    } else if (fileId !== document.path && !isFileOfKind(fileId, 'templates')) {
      const pointers = templateReferencePointers(document, fileId);
      for (const pointer of pointers.length === 0 ? [''] : pointers) {
        issues.push({
          kind: 'missing_ref_target',
          message: new TemplateVisibilityError(fileId).message,
          pointer,
        });
      }
    } else if (!tree.entries.has(fileId)) {
      const message = `References missing template file "${fileId}"`;
      const pointers = templateReferencePointers(document, fileId);
      for (const pointer of pointers.length === 0 ? [''] : pointers) {
        issues.push({ kind: 'missing_ref_target', message, pointer });
      }
    }
  }
  if (issues.length === 0) {
    return null;
  }
  return new FrameValidationError(id, document, issues);
}

/** Returns the pointers of the template uses in `document` that name a template of `fileId`. */
function templateReferencePointers(
  document: Pick<SourceDocument<unknown>, 'definition' | 'refs'>,
  fileId: string,
): string[] {
  return documentTemplateUseSites(document)
    .filter((site) => templateRefFile(normalizeTemplateRef(site.ref, site.kind)) === fileId)
    .map((site) => site.pointer);
}

/**
 * Returns a {@link FrameNotFoundError} for a missing frame import as a
 * validation issue at the import, under `id`. Returns any other error unchanged.
 */
function missingImportError(id: string, error: Error): Error {
  if (!FrameNotFoundError.is(error) || error.importedBy === null) {
    return error;
  }
  const { document, pointer } = error.importedBy;
  return new FrameValidationError(id, document, [
    { kind: 'frame_reference', message: error.message, pointer },
  ]);
}

/**
 * The error of building `document`'s view as a validation error: a resolution
 * error is located at the view entry `resolveViewNode` reports it for, and a
 * missing import at the import.
 */
function viewError(id: string, document: MergedDocument<'frame_definition'>, error: Error): Error {
  if (!ViewResolutionError.is(error)) {
    return missingImportError(id, error);
  }
  // `resolveViewNode` locates every error it returns; '' is the whole document.
  const pointer = error.pointer ?? '';
  return new FrameValidationError(id, document, [
    { kind: 'view_resolution', message: error.message, pointer },
  ]);
}

/** A document whose links, Markdown and SQL text the store validates. */
type LinkingDocument =
  | MergedDocument<'frame_definition'>
  | MergedDocument<'page_definition'>
  | MergedDocument<'templates_file_definition'>
  | MergedDocument<'workflows_file_definition'>;

/** Returns the block and expression templates declared by `document`, or `undefined` for other file kinds. */
function declaredBlockTemplates(
  document: LinkingDocument | MergedDocument<'connectors_file_definition'>,
): Pick<TemplatesDefinition, 'blocks' | 'expressions'> | undefined {
  return document.kind === 'frame_definition' || document.kind === 'connectors_file_definition'
    ? undefined
    : document.definition.templates;
}

/**
 * Fold a route's settings down its chain. The chain is root-first, so folding it
 * in order leaves the nearest declaration of each key winning, with a
 * page-served leaf's own settings applied last — it is deeper than the frame
 * whose view it borrows.
 */
function foldRouteSettings(
  chain: readonly (FrameSettings | undefined)[],
  page: FrameSettings | undefined,
): FrameSettings {
  return mergeFrameSettings([...chain, page]);
}
