# Document parsing nodes

Status: **implemented, 2026-11-27.** This document describes the design as of that date. About
20 of its type and function names (for example `PreparedView`, `RouteValues`, `getCompiledView`,
and `WorkflowHostNode`) have since been renamed or removed. Every authored file kind builds its definition nodes when
its document parses. Later tiers build on those nodes and keep what is derived for one route or
one workflow. One naming rule covers every tier, and [`query-vocabulary.md`](query-vocabulary.md)
defines the terms. Related designs: [`templated-queries.md`](templated-queries.md),
[`view-tables.md`](view-tables.md), [`query-node-compilation.md`](query-node-compilation.md) and
[`document-analysis.md`](document-analysis.md).

## 1. Problem

- **Only view SQL became query nodes when a file parsed.** A workflow's nodes were built at file
  load, after template resolution and connector pinning, and each workflow lowered the detection
  of its template again. A page's query nodes were built on the first evaluation of each query
  expression. Resources and connectors files built no node at parse.
- **Four classes described one concrete route:** `RouteInvocation`, `PreparedView`,
  `WorkflowHostNode` and `FrameRuntime`.
- **Names did not say when an object was built.** `View`, `ViewTable`, `ViewInstance`,
  `ResourceEntryNode` and `WorkflowDefinitionNode` followed five naming patterns for three kinds
  of object.

## 2. Tiers

| Name                           | Built at       | Built from                                                                                    | May keep                                                                                           |
| ------------------------------ | -------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `…Definition`                  | Schema type    | The authored JSON shape in `frames-schema`.                                                   | Nothing. It is a type.                                                                             |
| `SourceDocument`               | Parse          | One text: a base file, an overlay, a notebook cell or a secret.                               | The parsed value, the source locations, the fragments, the refs and the definition node it builds. |
| `MergedDocument<K>`            | File read      | One file and its overlays. Source paths are available. Deployment settings are not.           | The merged value, the definition node of its file kind and its sources.                            |
| `…DefinitionNode`              | Document parse | One document. No other file is read. A `use` stays a template ref with params.                | Query nodes built with `q.cached`, and values the first read computes from the definition alone.   |
| `Parameterized…DefinitionNode` | Document parse | A definition with unbound params: a view whose frame declares `scope.params`, or a `partial`. | The same as a definition node.                                                                     |
| `…Node`                        | Resolution     | Definition nodes of several documents, the dialect and the deployment settings.               | Results that are the same for every use.                                                           |
| `Parameterized…Node`           | Resolution     | A resolved node and the scope of a route pattern. Its params are unbound.                     | Results that are the same for every invocation.                                                    |
| `…InvocationNode`              | Resolution     | A parameterized node or a parameterized definition node, and the values of its params.        | The parameterized node and the values. It reads as the body of the parameterized node.             |
| `…InstanceNode`                | First use      | An invocation node, or a document or resolved node with a view instance.                      | Results for its users. A node that several users share keeps only results that are equal for each. |

Rules:

- **A fact enters at the earliest tier that has it.** The dialect and the deployment settings enter
  at the resolved tier. Route params enter with a `ViewInvocationNode`. Window, clock, filters and
  workflow state are parameters of a run.
- **One mechanism binds params.** `Parameterized…` names a node with unbound params, whether they
  are route params or template params. An `…InvocationNode` binds them the way
  `QueryTemplate.bind` returns a `QueryInvocationNode`: it holds the parameterized node and the
  values, and no copy of the body is built. "Template" names the `*.templates.json` file kind and
  its authored `partial` and `reference` entries.
- **No side stores.** A derived value is a fact on the node that establishes it. Do not add a
  `Map`, `WeakMap`, LRU or kept list beside the nodes. The stores that exist are the frame
  store's per-file and per-route entries and the caches of the node hosts.
- **Cached nodes belong to definitions.** A definition node builds its query nodes with the
  cached builders of its store's interning table (`DocumentDefinitionNode.cached`), when its
  document parses or when a reader first asks for the lowered value. SQL text stays an unparsed
  leaf until a dialect reads it. Run paths build with uncached builders and store nothing.
  `q.cached` builds module constants only.
- **Query nodes are class instances.** Recognize a node with `instanceof` or a static `is()`.
- **A node module holds the class, its fields and its kept values.** The view, workflow and page
  node modules import the modules of `db/`, the detection code and the workflow runtime with
  `import type`. A value that such a module computes is kept through a method that receives the
  computing function, and the reader passes a module function:
  `ViewRelationNode.fromTemplate`, `fromRelation`, `resourceSource`, `resources` and
  `reachableResources`; `ParameterizedViewRelationNode.specs`, `reach` and `driverFacts`;
  `ParameterizedViewNode.levelScalars` and `tableSchema`; `ViewInstanceNode.engineFacts`;
  `WorkflowDefinitionNode.detectionStep` and `authoredCheck`;
  `WorkflowInvocationNode.detectionStep`; `WorkflowInstanceNode.detectStep`, `workflowHash` and
  `definitionHash`; `PageInstanceNode.templates`; `ConnectorDefinitionNode.preparedInput`;
  `DocumentDefinitionNode.schemaCheck`.
- **Node modules import these modules by value.** Node modules import the query node modules of
  `@noemata/sql`, and the view node modules import its compile helpers.
  `parameterized_view_node.ts` imports `sameInputList` from `db/view_compile_options.ts`, a module
  of compile option types and constants that imports types only. `view_relation_node.ts` imports
  `view/resolve/view_from.ts`,
  `view/resolve/view_resolution_error.ts` and `view/model/entry_checks.ts`, which run when a view
  is resolved. `workflow_instance_node.ts` imports the standalone document
  (`document/standalone_document.ts`). `resource_definition_node.ts` and `resource_node.ts`
  import the entry helpers of `db/resources/declared_resources.ts`, and
  `resource_definition_node.ts` imports `db/resources/contains_expression.ts`.
- **The JSDoc of every kept value of a tier node states what bounds it.** A value kept under a
  key is called a cache, and its JSDoc states the key, the size and the owner. A value that
  depends on the node alone is described as a kept value of one entry without a key, and its
  JSDoc states the owner. The rule covers the definition, resolved, parameterized, invocation and
  instance nodes.
- **An instance node has one owner.** The route cache of a `PageRenderHost`
  (`store/page_render_host.ts`, 32 routes in service) owns the `PageInstanceNode` of a page
  route and the `ViewInstanceNode` that the page instance holds, and disposes both when the
  entry is retired and its last lease is released. The host also owns the instance of the empty
  view that its standalone runtimes read, and builds it at the first read. A
  `WorkflowRuntimeHost`
  (`workflows/runtime/workflow_runtime_host.ts`) owns the view instance of each frame that hosts
  a workflows file it runs, one `WorkflowInstanceNode` per workflow, and its instances of the
  empty view. A `ViewLookupHost` (`store/view_lookup_host.ts`) owns the view instance of each
  view that a lookup or a command reads outside a render and a run. The store keeps no instance
  node, and a page and a workflow on one host route have separate instances.
  [`node-hosts.md`](node-hosts.md) describes the node hosts.
- **A resolved node has one owner, and its users lease it.** The frame store keeps each
  `ViewNode` and the `WorkflowNode`s of each workflows file in a leased cache entry, and its
  `ResolvedNodeHost` is their node host. A store update retires the entries that read a changed
  file. A node host holds a lease on the store entry of each resolved node that it built an
  instance entry from (`FrameStore.leaseView`, `leaseWorkflow`), and a view entry holds leases
  on the entries of its imports. The store answers `'retired'` for a node whose entry an update
  retired, and the host resolves again; it answers `'unheld'` for a node that it holds in no
  entry, such as one that code built. The resolved node is disposed when the last lease is released,
  and every entry in service at `FrameStore.dispose()`. The node that builds a
  `ParameterizedViewNode`, a relation node or a `ResourceNode` disposes it. Two kinds of
  resolved value are not disposed. The resolved connectors and resources files hold no hosted
  node, and the store drops them at the update. A workflows file that an update overtook during
  its load, or whose read failed, gets no store entry, and the store never disposes its
  `WorkflowNode`s.
- **An overlay merge reuses nodes.** The `merge*Definition` functions state the merge rules once,
  on the authored JSON, and keep the base's object for each value an overlay does not state. A
  merged document builds its nodes from the merged value and keeps the base document's node
  wherever the merged value is the base's value: the same object, or an equal string. No
  function merges nodes. The view applies the rule to each entry, each `with` definition and each
  field of a changed entry. The merged value alone decides what is malformed, and a base that
  holds a malformed view value shares no view node.

## 3. Nodes by file kind

```
MergedDocument (*.frame.json)      FrameDefinitionNode → the view definition and the scope.where node
  ViewDefinitionNode | ParameterizedViewDefinitionNode
    ViewRelationDefinitionNode, one per tables or imports entry
      ViewTableDefinitionNode               → ViewScalarsDefinitionNode
      ViewTimeseriesDefinitionNode          → ViewScalarsDefinitionNode
      ViewParameterizedTableDefinitionNode  → ViewTableDefinitionNode | ViewTimeseriesDefinitionNode
      ViewImportDefinitionNode              → ViewScalarsDefinitionNode
MergedDocument (*.page.json)       PageDefinitionNode → QueryDefinitionNode per query expression
MergedDocument (*.workflows.json)  WorkflowsFileDefinitionNode
                                   → WorkflowDefinitionNode per entry: an execute, or a use (ref, params)
MergedDocument (*.resources.json)  ResourcesFileDefinitionNode → ResourceDefinitionNode per entry
MergedDocument (*.connectors.json) ConnectorsFileDefinitionNode → ConnectorDefinitionNode per entry
MergedDocument (*.templates.json)  TemplatesFileDefinitionNode
                                   → ParameterizedWorkflowDefinitionNode,
                                     ParameterizedResourceDefinitionNode,
                                     ParameterizedConnectorDefinitionNode per partial template;
                                     a reference template is a plain definition node

ViewNode(ViewDefinitionNode, imported ViewNodes, resolved resource entries, dialect, deployment settings,
         node host)
  ViewRelationNode by name: origin (declaration, derivation, import) and base are facts
    ViewScalarNode by name
    ResourceNode per resolved entry that names the relation
ParameterizedViewNode(ViewNode, scope of a route pattern)
  ParameterizedViewRelationNode by name: the relation with the scope's predicates
ViewInvocationNode(ParameterizedViewNode, route params, frame ID, host frame ID)
WorkflowInvocationNode(ParameterizedWorkflowDefinitionNode, params of the use)
WorkflowNode(WorkflowDefinitionNode | WorkflowInvocationNode, resolved JSON definition,
             ref, template documents, pinned connector entries, node host)   one per workflow at file load

ViewInstanceNode(ViewInvocationNode, host route or null, node host)           one per concrete route
WorkflowInstanceNode(WorkflowNode, ViewInstanceNode, node host)               one per workflow and host
PageInstanceNode(route document, ViewInstanceNode)          route, params, settings, page ID
```

Documents:

- A `SourceDocument` is the parse of one text. It builds one definition node
  (`SourceDocument.definitionNode`) with a `QueryDefinitionNode` for each query expression whose
  input is an object or SQL text, and
  the definition node class of a file kind adds the entry and template nodes of the file. Parse
  and merge are the only two places that fill a definition node. The block tree and the block and
  expression templates stay JSON.
- A `MergedDocument` holds the merged value (`definition`), the definition node of its file kind
  and its parsed source files (`sources`): the base file, then each overlay in the order applied.
  Source text, source locations, parse errors and duplicate entry names stay in the sources. A
  file without an overlay holds the value, the node, the refs and the fragments of its one
  source. `withOverlay` builds the next document from the value that the merge rules return, and
  no merged value is serialized and parsed again.
- A merged document keeps a materialization issue of a source for as long as the merged value
  holds the value the issue names. The same rule keeps the template files of the uses outside a
  fragment: a parse records the pointer of each declaration use and of each Markdown template
  use in the document's `refs`, and a merge keeps the sites whose value the merged value holds.
  No file kind states where it declares a `use`.
- A file kind is a `DocumentKind` record (`documentKind`): the root context, the key of the map
  of named entries and the class of the definition node. `DocumentKinds` maps the `kind` of the
  definition node to the authored types, so `MergedDocument<K>` is typed by node kind. The six
  kinds are frames, pages, resources, connectors, workflows and templates files. No file kind
  has a document class or a document type name of its own. A reader that accepts one kind names
  `MergedDocument<'frame_definition'>`, and a reader that accepts several tells them apart by
  `document.kind`.
- An overlay is an `OverrideDocument`, a `SourceDocument` that qualifies local template refs with
  the path of its base file. `overlayKind(kind, { validate, merge })` builds the overlay record
  of a file kind, with an override document class that parses in the root context of the kind.
- `RouteDocument` is the document a route renders: the page that serves the route, or the frame
  at the route's ID when no page does. It is the union of the two kinds.
- The schema check of a document is kept on its definition node
  (`DocumentDefinitionNode.schemaCheck`), and the schema check of a workflow entry on its
  `WorkflowDefinitionNode` (`authoredCheck`). A merge shares the check of an unchanged entry.
- A reader of a `use` reads the template node from the definition node of the declaring document,
  whichever file kind the document has (`resourceTemplates`, `connectorTemplates`,
  `workflowTemplates`).

Views:

- The `FrameDefinitionNode` of a frame holds the view definition, the `scope.where` node and the
  text of the view's query semantics. A view definition has no node per measure: a
  `ViewScalarsDefinitionNode` holds the definitions of one `with` or `params` map, and a measure
  is one of those definitions.
- A view definition node holds the route params its frame declares (`ViewDefinitionNode.params`):
  none, or the `scope.params` of a `ParameterizedViewDefinitionNode`. Route resolution, the route
  scope and route validation read them from the node. A frame overlay cannot change
  `scope.params`, and a merge returns the base's view definition node only when the params are
  the base's.
- `resolveViewNode` (`view/resolve/resolve_view_node.ts`) builds a `ViewNode` from the frame's
  document, the view nodes of its imports, the dialect, the deployment settings and the hosted
  resources. `FrameStore.getViewNode` keeps one per frame until a file it read changes.
  `ViewNode` does not read workflows.
- The dialect of a `ViewNode` is a `ViewDialect`: the `QueryDialect` and the measure lowering of
  the database package. The frame store takes it as `FrameStoreOptions.dialect` from
  `DBDriver.viewDialect`, so `lower()` takes no argument on a relation, a parameterized relation
  or a parameterized view. A `ViewNode` holds the deployment settings of its files, and a
  settings edit builds every view node again.
- `ViewNode` takes resolved resource entries. The store's per-file entry resolves a resources
  file: it expands each `use` against the templates files and applies the deployment's resource
  overrides, and it lists the paths it read. The view node takes the entries of the files its
  frame hosts with each file's host route (the scope and the route values), and lists those
  paths as `resourcePaths`. A resources, template, settings or host route edit builds the view
  node and the view nodes that import it again.
- The dependency paths of a route include the `resourcePaths` of every view in the import
  closure of its view. A resources edit therefore raises the revision of each route that reads
  the view, and the resolver resolves those routes again.
- A hosted resources file that fails to parse or validate, or whose host route does not resolve,
  gives its view no inline view and no resource. The store keeps that view node like any other:
  `resourcePaths` also lists the template files the failed load requested, or the files of the
  host route that failed to resolve, so the view and the host's `ViewInstanceNode` are built
  again when one of those files changes. Validation reports the file.
- A `ViewRelationNode` builds its `ResourceNode`s on the first read. A `ResourceNode` holds the
  resolved entry and the relation bound to the host route's values. The resources reachable from
  a relation are its own and those of each base in its chain. A relation of a view that a local
  store builds reads the resources of the published relation.
- `ViewScalarNode` is `ViewExpressionScalarNode | ViewMeasureScalarNode`. A measure scalar holds a
  `ViewMeasureNode`, the macro node of the SQL tree that the driver's lowering expands. Lowering
  reads the whole relation, so the lowered scalars and their classification are facts of the
  `ViewRelationNode`.
- `ViewNode.parameterize(scope)` returns the `ParameterizedViewNode` of the view under a scope.
  A scope is the `ViewScope` record of a route pattern: the compared params with their columns,
  the placeholder-only names and the inherited `scope.where` nodes. `parameterize` is a cache on
  the view node. Its key is the scope key, and the view node disposes its entries at its own
  disposal. Route patterns with scopes of one key share the node, and a resource reads its relation
  from the parameterized view of its host route's scope, so a route and the resources it hosts
  read one `ParameterizedViewRelationNode`. The parameterized view keeps the lowered view, the
  level scalars and the table schemas, and each parameterized relation keeps its specs and its
  reach.
- `ParameterizedViewRelationNode` has one class for two forms: the relation with placeholders,
  which routes read, and the relation with the values of one host route inlined as literals
  (`bound`), which resources read. `bound` is a cache on the relation whose key is the host
  frame ID and the param values.
- A `ViewInvocationNode` holds the parameterized view of a route's pattern and the route's values
  (`ViewInvocationValues`: the params, the frame ID and the host frame ID). Every route the store
  resolves is an invocation, also a route without params: it binds `_host_frame_id` and may
  inherit `scope.where`. The store keeps one entry per route pattern with the pattern's scope.
  `ViewNode.unscopedInvocation()` is the invocation of a view that no route addresses, and
  `emptyViewInvocation()` is the invocation of the empty view.

Instances and runs:

- A `ViewInstanceNode` holds a view invocation and what an engine and the workflows of a host
  frame keep for it. A `PageRenderHost` builds one from the `ViewInvocationNode` of every page
  route it resolves. A `WorkflowRuntimeHost` builds the instance of a host frame from the
  invocation and the host route that `FrameStore.resolveHostRoute` returns, and keeps it under
  the host frame ID. Each host passes itself as the instance's host. A reader of a view outside
  a render or a run builds one with a `ViewLookupHost` that it declares with `using`
  (`ViewLookupHost.discover`). The view table check of a CLI render, for example, builds one
  from the route's invocation.
- The instance of a host frame also holds the host route (`ViewInstanceNode.route`, a
  `ViewInstanceRoute`): the file frame, the route identity of a run (`runtimeRoute`), the
  settings the route inherits, the descendant routes that bind params, and the hash of the
  view's query semantics (`viewHash`) for the workflows the frame hosts. The store computes
  the hash when it resolves the host route and keeps it with the route
  (`FrameStore.hostRoutes`). The instance of a page route, of a lookup and of the empty view
  has no host route.
- An instance of the empty view has no view node, no host route and no relations
  (`emptyViewInstance`). A `PageRenderHost` holds one for its standalone runtimes and for
  callers without a frame (`PageRenderHost.emptyView`). A `WorkflowRuntimeHost` holds one for
  the workflows files with no frame at or above them, and one for the runs whose instance it
  does not keep, such as the alert retirement. An engine holds none.
- An instance node holds the node host that owns it (`host`), and so do the resolved nodes
  `ViewNode`, `ParameterizedViewNode`, `ResourceNode` and `WorkflowNode`. A test passes
  `TEST_NODE_HOST`. Disposing a hosted node drops the values it keeps, and a read that would
  build one of them again throws `NodeHostDisposedError`. A value that needs no build stays
  readable, such as the frame ID and the import closure of a view node.
- An engine holds one `ViewCompiler` (`db/view_compiler.ts`) for its driver and discovered
  resources. Every compile method takes the view instance first. The
  level contexts with their windows, the routing, the filters, the candidate resources and the
  clock are inputs of a compile (`ViewCompileOptions`). The compiler keeps on the instance what
  every compile of the instance binds (`ViewInstanceNode.engineFacts(driver, create)`):
  `_deployment_name`, `_cluster_name`, the parameter record of the route's values, and the
  metadata lookups that `DBEngine.metadata(instance)` returns.
- An instance statement keeps one prepared form of its compile per route of the levels that
  rollups answer (`PreparedStatement` on `InstanceStatement` in `db/instance_statement.ts`). An instance node holds a statement that it
  builds once and runs on each occurrence. A detection instance node builds one instance
  statement for the evaluation of a threshold or extract detection, and one for each alert
  transition statement, alert projection and emit projection. A run
  plans the instance statement with `InstanceStatement.plan`. An occurrence executes the
  prepared plan when the driver, the view instance, the discovered resources,
  the filters, the level shapes and the rollup routes are the same
  (`ViewCompiler.rereads`). The view instance is compared by identity. The store's interning
  table drops the fragments of a prepared form on a release whose mark does not reach it: after
  a `WorkflowInstanceNode` dropped its detect step, or after a new prepared form replaced it.
- The compiler keeps no compile for a statement that a run passes as a query node: a statement
  the run built, and every authored query expression of a page. `QueryInvocationNode` holds no
  compile.
- A workflow's host route has no unbound params (`workflow_parameterized_view`). A host on a
  concrete route that overrides a parameterized frame has bound params.
- `WorkflowNode` is the resolved tier of a workflow. The store's workflow file cache creates one
  per workflow when it loads the file, and loads the file again when a template, connectors or
  secret file the workflow reads changes. The update disposes the nodes of the replaced file,
  or the last release of a lease on its entry does. `WorkflowRuntimeHost.leaseBuilt` creates
  the node of a definition that code built, such as the alert retirement. The node holds the
  definition or invocation node that the workflow executes (`source`), its ref and path, its
  template documents, its pinned connector entries (`WorkflowNodeFiles`), the secrets map built
  on first read, and
  the resolved JSON definition with its pinned sources. The workflows that pin no connector read
  one shared empty map as `connectors`, and those that declare no secret source read one as
  `secrets`. The catalog, the publication plan and the scheduler's planning read a `WorkflowNode`
  without a view instance.
- The definition hash, the publication plan and the catalog read the resolved JSON definition:
  the hash is persisted, the plan compares the definitions of two store revisions, and the
  catalog column is a stored format. The workflow hash reads the execute from the `source` node
  and the schedule, the template params and the connectors from the JSON.
- `detectionNode(detection)` takes no params, and one detection node serves every use of a
  template. A `WorkflowDefinitionNode` keeps the lowered detection from the first read
  (`detectionStep`). A `WorkflowInvocationNode` keeps the settings that read a param of its use
  and the parts those settings fix.
- A `WorkflowInstanceNode` has the body `{ workflow, view }`: a `WorkflowNode` and the
  `ViewInstanceNode` of the frame that hosts the workflow's file, or an instance of the empty
  view. A `WorkflowRuntimeHost` keeps one instance per workflow ref, and builds another after a
  store update that replaces the resolved workflow or the view instance of its host frame. A
  `WorkflowNode` holds no instance. The instance keeps the detect step per dialect (`detectStep`), the workflow
  hash and the definition hash. It exposes what a run's frame runtime reads: `view`, `document`,
  `definition`, `contextDocuments`, `route`, `stateKey`, `pageId` and `local`. Its `route` is the
  `runtimeRoute` of the view instance's host route, so the workflows of one host frame share one
  record.
- A pool request carries the `WorkflowInstanceNode`. The scheduler reads it from the
  `WorkflowRuntimeHost` when it plans a due workflow.
- A `PageInstanceNode` holds the document a route renders, the route's `ViewInstanceNode`, the
  documents of the template closure, and the facts of the route: its pattern, frame ID, host and
  view source (`route`), its params and settings, its state key, whether a local file serves it,
  and the ID of the workspace page it shows. It holds the document because the block tree and
  the templates stay JSON on the document; a frame-served route holds the frame's document and
  has no page ID. `FrameStore.resolveView` assembles these facts (`PageRouteFacts`) and returns
  them with the route's `ViewInvocationNode` as `ResolvedFrameView.page`, beside the matched
  path, the title, the breadcrumbs and the used fragment types. The store builds no instance
  node for a page route. A `PageRenderHost` builds the view instance and the page instance from
  that record, once per route cache entry. The route's dependency paths stay in the store's
  per-route entry, because a resolution that fails has no instance and must still record them.
- A `PageInstanceNode` is a `HostedNode`: it holds the node host that built it. Disposing it
  releases its template registry, and a later `templates` read throws `NodeHostDisposedError`.
  The owner that built the view instance for the page disposes that view instance: the route
  cache entry of a `PageRenderHost` disposes both nodes, and the page instance of a standalone
  runtime reads the host's shared instance of the empty view.
- A standalone runtime (`PageRenderHost.standaloneRuntime`) runs a notebook cell without a
  frame. It is a `FrameRuntime` over a page instance that no store resolved
  (`unresolvedPageInstance`): the standalone document, the host's instance of the empty view and
  no route. The caller disposes the page instance when it stops rendering under it.
- A `PageInstanceNode` keeps the template registry of its documents (`templates(build)`): one
  entry without a key, owned by the instance and released at its disposal. Renders share it
  because a `TemplateRegistry` has no method that registers a template after it is built. A
  workflow run builds its template registry per run.
- `FrameInstanceNode` is the interface of the instance nodes that expressions evaluate under:
  `PageInstanceNode` and `WorkflowInstanceNode` implement it. It names the view instance, the
  document, its definition node, the context documents, the route, the state key, the page ID
  and the local flag.
- A `FrameRuntime` is the record `{ engine, frame }` that a render or a run reads from its
  context: the engine and a `FrameInstanceNode`. `PageRuntime` is `FrameRuntime<PageInstanceNode>`.
  `frameRuntime(engine, frame)` builds every runtime and awaits `DBEngine.discover` for the
  frame's view first. The route cache entry of a `PageRenderHost` holds one runtime over the
  route's `PageInstanceNode`, and `FrameResolver.resolve` returns it with a lease on the entry
  (`PageRuntimeLease`). `runWorkflow(instance, context)` builds one per run over the
  `WorkflowInstanceNode`. Readers get the lowered view from `frame.view.lowered`, the metadata
  lookups from `engine.metadata(frame.view)` and the query definition nodes from
  `frame.definition` and the documents of `frame.contextDocuments`. The context documents of a
  workflow start with the workflows file's own document, which holds the query definition nodes
  of the workflow's steps.
- `RootFrame` is the interface `{ route, pageId, local }` that the root of a render or a run
  satisfies. Statement identity, the current tab or link and the local-file checks read it.
  `FrameInstanceNode` extends it. The host of a render or a run seeds the root on its engine,
  every frame block inherits it, and a frame reference on an engine without a root is an error.
- A CLI render of a route's own page (`runFrame`) and a workflow run seed their instance node as
  the root and build no record. The app's page host passes a record of the three members and
  keeps it while the route, the page ID and the local flag are equal. The app's host builds a
  new page instance for each route cache entry, and a root whose identity changed with each
  entry would rebuild the block engine.
- Three renders show another page than their route's and pass a record in every host. A page
  override shows a page that is no workspace document, so its root names the route and no page
  ID. A Markdown route renders over the nearest frame on its chain, so its root names that
  frame's route and the file's page ID. A notebook has no route, so its root names the
  notebook's page ID, or none for a draft. A page instance for one of these roots would hold a
  document and a view that the render does not show.

## 4. Earlier names

| Earlier name                                                                               | Name now                                                           |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `FrameDocument`, `PageDocument`, `ResourcesDocument`, `ConnectorsDocument`                 | `MergedDocument<K>`                                                |
| `WorkflowsDocument`, `TemplatesDocument`, `EntriesDocument`, the `Merged…Document` classes | `MergedDocument<K>`                                                |
| `FragmentsDocument`                                                                        | `SourceDocument`                                                   |
| `FrameOverrideDocument` and the override class of each other file kind                     | `OverrideDocument`, with one class per kind built by `overlayKind` |
| `RenderableDocument`                                                                       | `RouteDocument`                                                    |
| `View`, `ViewTable`                                                                        | `ViewNode`, `ViewRelationNode`                                     |
| `ViewInstance`, `TableInstance`                                                            | `ParameterizedViewNode`, `ParameterizedViewRelationNode`           |
| `RouteScope`, `RouteValues`                                                                | `ViewScope`, `ViewInvocationValues`                                |
| `RouteInvocation`                                                                          | `ViewInvocationNode`                                               |
| `PreparedView`                                                                             | `ViewInstanceNode`, with the engine's `ViewCompiler`               |
| `WorkflowHostNode`                                                                         | `ViewInstanceNode` with a host route (`ViewInstanceRoute`)         |
| `ViewLowerings`                                                                            | `ViewDialect`                                                      |
| `ResourceEntryNode`, `ResourceBinding`                                                     | `ResolvedResourceEntry`, `ResourceNode`                            |
| `DeclaredResourcesNode`                                                                    | `ViewRelationNode.resources` and `reachableResources`              |
| `ConnectorEntryNode`                                                                       | `ResolvedConnectorEntry`, which holds a `ConnectorDefinitionNode`  |
| `WorkflowDefinitionNode` built at file load                                                | `WorkflowDefinitionNode` at parse and `WorkflowNode` at resolution |
| `ResolvedWorkflow`, `ResolvedWorkflowSource`, `ResolvedWorkflow.node`                      | `WorkflowNode`, `WorkflowNodeFiles`, `WorkflowNode.source`         |
| `FrameResolution`                                                                          | `PageRuntime`, the `FrameRuntime` of a `PageInstanceNode`          |
| `FrameRuntime` with the view, the metadata, the documents and the route identity           | `FrameRuntime`, the pair of an engine and a `FrameInstanceNode`    |
| `compileView`, `FrameStore.getCompiledView`, `view/compile/`                               | `resolveViewNode`, `FrameStore.getViewNode`, `view/resolve/`       |
| `emptyRoute()`, `ViewNode.unscopedRoute()`                                                 | `emptyViewInvocation()`, `ViewNode.unscopedInvocation()`           |
| `emptyView()`                                                                              | `emptyParameterizedView()`                                         |
| `ParameterizedViewRelationNode.viewTable`, `ResourceNode.viewTable`                        | `viewRelation` on both classes                                     |
| `routeScopeFor`, `routeValuesFor`, `routeScopeRecord`                                      | `viewScopeFor`, `invocationValuesFor`, `viewScopeRecord`           |
| `FrameStore.resolveResourceView`                                                           | `FrameStore.resolveResourceInvocation`                             |
| The test fixtures `viewInstance()`, `tableInstanceOf()`                                    | `parameterizedViewOf()`, `parameterizedRelationOf()`               |

Names that keep a form outside the naming rule:

- `ViewParameterizedTableDefinitionNode` follows the authored `parameterized_table` entry, a kind
  of view table. The name does not mark a node with unbound route or template params.
- `DetectionNode`, its subclasses and `DetectionStepNode` are lowered forms that a
  `WorkflowDefinitionNode` and a `WorkflowInstanceNode` keep as facts. They belong to no tier.
- `WorkflowDefinition` in `frames-schema` is the resolved JSON definition with pinned sources,
  and `AuthoredWorkflowDefinition` is the authored form.

## 5. Next

[`node-hosts.md`](node-hosts.md) plans the next phase. `PageRenderHost` owns the instance nodes
of page renders, `WorkflowRuntimeHost` owns those of workflow runs, the instance statements of
a detection hold the kept compiles, and the frame store disposes the resolved tier. The step
that is not built gives the nodes built with `q.cached` an owner. Each route and workflow then
has an explicit memory owner before the ClickHouse AST moves into shared memory for SQL
workers.
