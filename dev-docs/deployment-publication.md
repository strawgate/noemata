# Deployment revisions and the working directory

Every instance has a deployment revision from initialization onwards. Readers
resolve files against a revision and a draft. `noemata init` initializes the
deployment with the current user's credentials. The server does not apply the
schema. `noemata publish` and `POST /internal/deployment/publish` publish
revisions and write to the file store with the credentials of the user who
publishes. [`workspaces-and-releases.md`](./workspaces-and-releases.md)
describes the ownership of `fs.local` and `fs.remote`. There are two backends:
a disk deployment (`fs.local`) and a file-store deployment (`fs.remote`).
[Instance kinds](#instance-kinds) describes which instances keep their draft
on disk and which workflows each instance runs. The disk draft is never copied
into the user's draft in the store.

## Instance kinds

This section is the design of steps 3.6 and 3.7 of the
[implementation sequence](#implementation-sequence), which are not
implemented yet. Until then, `fs.remote.disk` and `noemata compose up --edit` put the
draft of an `fs.remote` instance on disk, `workflows.selection` selects the
workflows an instance runs, and a local workflow's ref contains the instance
id (`@frames/.local/<instanceId>/`).

- **`fs.local`** is an instance for one user on one machine. The deployment's
  revisions (`.shared/deployment/`), the draft (the project directory),
  workflow state, and coordination are on disk. Sessions are stored in the
  browser's cookie unless `api.session.storage` is `db`. Workflow run records
  and events are sent to ClickHouse as telemetry, and are stored next to the
  data that frames query. The scheduler runs every workflow.
- **A personal `fs.remote` instance** (the default) is one user's instance of
  a shared deployment. The draft is the project directory. The server updates
  the project directory to each new revision ([disk updates](#drafts)), and
  `noemata fetch` does the same when no server is running. The scheduler runs
  only local workflows, and keeps their state and coordination on the
  instance's disk. A local workflow's ref is its base ref under
  `@frames/.local/`, without an instance id. A `.local.` file is an overlay of
  its base path, so the `@frames/.local/` prefix is what separates the ref of a
  local workflow from the ref of the shared workflow. The ref needs no instance
  id, because the disk belongs to one instance. Run records and alert events
  carry the configured instance id as `noemata.instance.id`, because they are
  written to the shared ClickHouse. For now, the instance reads the deployment
  as an instance identity (see the TODO on delegation).
- **A shared `fs.remote` instance** (`noemata server --shared`) is the team's
  instance. It runs as one server, or as several servers that coordinate
  through Keeper. It keeps nothing on disk: no workspace files, no drafts, and
  no workflow state. Configuration and secrets still come from disk or the
  environment. Each user's draft is that user's rows in the file store. The
  scheduler runs only shared workflows, so a team without a shared instance
  runs no shared workflows. Running shared workflows on personal instances
  would make their runs hard to reason about. `noemata compose up` rejects `--shared`,
  because production runs `noemata server`.
- `fs.remote.disk`, `noemata compose up --edit`, and `workflows.selection` are
  removed. `--shared` determines whether an `fs.remote` instance keeps its
  draft on disk, and which workflows it runs.
- A server warns when an instance of the other kind left a draft behind. A
  shared server warns when it starts in a directory with unpublished disk
  changes. A personal server warns when its signed-in user has changes in the
  store draft.
- In every kind of instance, the CLI works on the project directory (see
  [Drafts](#drafts)).
- **Mirror publication.** `noemata publish --mirror [<glob>...]` publishes a
  revision whose files under the globs are exactly the project directory's
  publishable files under those globs. Without globs, it covers every
  publishable file. A path that is missing from the directory is deleted, and
  bases and conflicts are not used. The flag is meant for CI that treats a
  repository as the source of truth. A fresh clone has no
  `.data/tracked.json`, and without that file a publication cannot tell a
  deleted file from a file that the clone never had. The publication does not
  change the paths outside the globs, so other publishers can manage them.

## Path classes

Test a path in this order:

1. **Area.** The path matches a declared `FileStoreArea` pattern. Area files
   are unversioned shared state. They are never drafted, never published, and
   never part of a snapshot. Every area pattern is under a `.shared` segment. A
   write to a `.shared` path that no area matches is rejected. The area test
   runs before the local test, so the state of `foo.local.workflows.json` under
   `.shared/workflows/` is an area file.
2. **Machine-local.** The path is in the `.data` directory, or it is a file
   whose name is `.env` or matches `.env.*`. These files contain instance
   state, the deployment's encryption key, and database credentials. The file
   store keeps contents in plaintext, so no layer drafts, publishes, or serves
   a machine-local file. Every layer's listing excludes them, `DiskLayer` skips
   them, a `DeploymentPlan` rejects them, and the file-layer routes do not
   serve them. `LayeredWorkingDirectory.mutate`, `DiskLayer`, and
   `DeploymentPlan` compare the paths in lower case (`isMachineLocalPath`), and
   a mutation of a machine-local path fails with `UnservedPathError`. A
   machine-local entry that a revision or a draft
   already contains is never listed, and the next publication removes it.
3. **Project config.** The path is `noemata.json`, `noemata.projects.json`, or
   `noemata.lock.json` at the root of the project directory, or is in the
   `config/` tree at that root (`isProjectConfigPath`). The CLI manages these
   files. `DRAFT_FILES` excludes them, so no draft serves or accepts them. The
   app does not read or write them, and no revision contains them.
4. **Deployment settings.** The path is `.settings.json` at the root
   (`DEPLOYMENT_SETTINGS_PATH`, compared case-sensitively). The CLI writes it
   into the project directory with `writeProjectSettingsFile`. `db` holds the
   resolved values allowed by `projectDBSettings`. `collect.schema.owner`
   holds the resolved `collect.schema` variant, and
   `collect.schema.default_retention` holds its default retention when set
   (`projectCollectSettings`). `collect.signals.profiles` is `true` when the
   project collects profiles and absent otherwise. `integrations.<id>` holds
   the keys listed in that integration's `revision_settings` manifest field
   and set in the project config.
   `writeProjectFiles` and `installIntegrations` write it. `noemata publish`
   rewrites it before planning. `noemata init` records the projected settings
   in generation 0 because a file-store draft does not hold the file.
   `DRAFT_FILES` includes the file, so a draft on disk serves it and
   publications carry it like any other draft file. `DRAFT_WRITES` excludes
   the file, so drafts reject writes to it through a working directory. Draft
   updates such as `noemata fetch` select revision files by the draft's
   `serves` scope (`planDraftUpdateOf`), so they take the file from the
   revision. A file-store draft does not hold the file, so publications from
   that draft keep the served file. `DiskLayer` checks a pattern without
   wildcards directly, so the root path does not
   widen its walk. A changed settings file creates a revision. At startup the
   server compares the head file's `db` settings with its own config and logs a
   warning on a difference or a missing file (`warnOnSettingsMismatch`). A
   server config has no integration or collect settings, so startup compares
   only `db`. A revision without a settings file produces a warning. A
   revision without a `collect` section does not. The
   frame store includes this file in every route's dependencies. Each view node
   holds the file's settings. `ViewCompiler` binds `_cluster_name` from them.
   When the file is absent, the driver uses the connection's
   `db.clickhouse.cluster`. A draft on disk is read without the deployment
   layer, so its readers, the CLI checkout stores and a server with drafts on
   disk (`fs.local`, or `fs.remote` with `disk`), read the file on disk.
   `validate` reports a missing or stale file (`findIntegrationDrift`).
5. **Local.** A directory in the path matches `*.local`. Local
   files are written to the draft and take effect immediately. They are never
   included in a revision. DDL planning reads only revisions, so a local file
   cannot declare a DB object.
6. **Publishable.** Every other path is publishable. Publishable files are
   written to the draft, and take effect for schedulers and other users when
   they are published.

## Components

```
 Browser                                 Server request / scheduler / CLI
 ───────                                 ────────────────────────────────
 FrameStore ── FileSelection             FrameStore ── FileSelection
     │                                       │
 LayeredWorkingDirectory                 LayeredWorkingDirectory
   one HTTP layer per server layer         layers [Memory?, Disk] or [Draft, Deployment]
   FileTree + FileContents                 FileTree + FileContents
     │                                       │
 HTTP layers ──────── HTTP + SSE ─────►     │
                          ┌──────────────────┼───────────────────────────────┐
                     DraftLayer          DiskLayer            DeploymentLayer   CoordinatorLayer
                          │              project dir                 │          WorkingDirectoryLayer
                          │              `.data/tracked.json`  DeploymentHistory      (the areas)
                          │                                    head + revision files
                          │                                          │
                          │                                   RevisionTreeStore
                          │                              ┌───────────┴───────────┐
                          ▼                              ▼                       ▼
                 ClickHouseFileStoreClient ◄── FileStoreRevisionTrees     DiskRevisionTrees
                 versions + blobs tables        rows at `repository@id`   `trees/` + `blobs/`
```

- `FileStoreClient` is the stateless protocol for namespaced, versioned files.
  ClickHouse is its only implementation. `fs.local` keeps configuration on disk
  and has no `FileStoreClient`. The blobs table stores each path and hash once
  for all namespaces. `readRevisions` therefore takes a namespace, and reads an
  entry only when a version row in that namespace has the entry's path and
  hash. The namespace is `~username` for a `DraftLayer`, and `repository` for
  `FileStoreRevisionTrees`. A read of another user's draft file finds nothing.
- `RevisionTreeStore` stores the trees and contents of revisions, addressed by
  path and hash. Only `DeploymentHistory` has one. `FileStoreRevisionTrees`
  stores them as version rows, and `DiskRevisionTrees` stores them as files
  under `.shared/deployment/`.
- A `FileLayer` is a source of files that lists a tree and reads contents by
  path and hash. Working directories are composed of layers. A layer that
  accepts writes declares the paths it accepts.
- `LayeredWorkingDirectory` keeps the state of one working directory: the
  current `FileTree`, at most one refresh in flight, the `FileContents` reader
  with its cache, and the subscribers to its updates. A `FileSelection`
  contains the paths that a scope selects, and reports the changes to those
  paths. Some layers keep state too. A `DiskLayer` keeps a hash cache and a
  change counter, and the server shares one per project directory across
  requests. An `HTTPFileLayer` keeps a `RevisionPin` and a cache of revision
  listings.
- The file-store areas are also layers, one per area. `CoordinatorLayer`
  stores an atomic area as coordinator values and writes them by
  compare-and-swap. `WorkingDirectoryLayer` stores an eventual area as files on
  disk or in the `shared` namespace. Each layer serves the paths of its area,
  and a path belongs to the first area whose pattern matches it (`areaScope`).
  `DeploymentHistory` and the workflow stores read and write area files
  through working directories over these layers.
- `FileStoreVersionControl`, the `VersionControl` interface,
  `WorkingDirectory.vcs`, and the `vcs` namespace are removed. The `version`
  coordinate remains and contains the revision id.
- The server builds a `LayeredWorkingDirectory` for each mutation request, and
  answers listings and reads from a single layer. It keeps no file cache. Blob
  reads run as the requesting user, so ClickHouse enforces content
  restrictions. Caches exist only in processes that serve one identity: the
  browser and the scheduler.

## Interfaces

```ts
type TreeEntry = FileEntry | { path: string; deleted: true };
interface FileScope {
  patterns: string[];
  exclude: string[];
}
/**
 * A mutation without a condition. The working directory checks `ifMatch` and
 * `ifAbsent` before it passes one to a layer. `base` is the hash that the
 * layers below a draft layer have for a path that the draft does not contain,
 * or `null` when those layers have no file at the path.
 */
type FileLayerMutation =
  { write: File; base?: string | null } | { delete: { path: string }; base?: string | null };
/** A mutation with a condition. A layer that checks conditions itself receives these. */
type FileMutation = { write: FileWriteOptions } | { delete: FileDeleteOptions };
type FileMutationResult = { success: {} } | { error: Error };

interface FileLayer {
  readonly id: string;
  /** The paths the layer can contain. */
  readonly serves: FileScope;
  /** `known` is the token of the caller's previous listing. */
  list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<'unchanged' | { tree: Tree<TreeEntry>; token: string }>;
  /** Reads each entry at its hash, or the current contents of the path when the hash is `null`. */
  read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]>;
}
interface WritableFileLayer extends FileLayer {
  readonly writes: FileScope; // the paths the layer accepts writes for
  apply(mutations: readonly FileLayerMutation[], signal: AbortSignal): Promise<void>;
}
interface ConditionCheckingFileLayer extends FileLayer {
  readonly writes: FileScope;
  mutate(mutations: readonly FileMutation[], signal: AbortSignal): Promise<FileMutationResult[]>;
}
interface WatchableFileLayer extends FileLayer {
  watch(listener: () => void): Unsubscribe;
}

/**
 * The base of each path of a draft. A base is a hash, or `null` when the
 * deployment had no file at the path.
 */
type DraftBases = ReadonlyMap<string, string | null>;
interface DraftPublication {
  published: readonly FileEntry[]; // the draft's files that the revision contains
  deleted: readonly string[]; // the draft's deletions that the revision published
  revision: string | null; // the revision the draft is materialized at afterwards, or none
}
type DraftResolution =
  | { ours: { path: string; base: string | null } } // `base` is the latest revision's hash
  // Writes the latest revision's `file` when the draft still has `expected`.
  | { theirs: { path: string; file: File | null; expected: string | null } };
interface DraftFileLayer extends WritableFileLayer {
  /** Whether the draft stores every path at its revision, as a checkout does. */
  readonly materialized: boolean;
  bases(signal: AbortSignal): Promise<DraftBases>;
  /** The tracked revision of a checkout; `null` for a store draft and a checkout at no single revision. */
  revision(signal: AbortSignal): Promise<string | null>;
  /** Records the published files' bases and the revision at which the draft is materialized. */
  settle(publication: DraftPublication, signal: AbortSignal): Promise<void>;
  /** `revision` is the revision the resolutions resolve against. */
  resolve(
    resolutions: readonly DraftResolution[],
    revision: string,
    signal: AbortSignal,
  ): Promise<FileMutationResult[]>;
}

interface FileTreeEntry extends FileEntry {
  layer: string; // the layer that has the contents
}
/** An immutable tree. A refresh creates a new tree. */
interface FileTree {
  id: string; // the hash of the layer tokens
  entries: ReadonlyMap<string, FileTreeEntry>;
}
interface FileChange {
  path: string;
  prev: FileTreeEntry | null;
  next: FileTreeEntry | null;
}
interface FileTreeUpdate {
  prev: FileTree;
  next: FileTree;
  changes: readonly FileChange[];
}

interface LayeredWorkingDirectoryOptions {
  layers: readonly FileLayer[]; // highest precedence first
  scope: FileScope; // the paths the working directory lists
  contents: FileContentCache | null;
  onRefreshError: (error: Error) => void; // called when a refresh that a layer change started fails
  signal: AbortSignal;
}

interface FileContentCache {
  getMany(entries: readonly FileEntry[], signal: AbortSignal): Promise<(File | null)[]>;
  putMany(files: readonly File[], signal: AbortSignal): Promise<void>;
}

class LayeredWorkingDirectory {
  readonly tree: FileTree; // reading the tree does no I/O
  readonly contents: FileContents; // reads by path and hash, with coalescing and a cache
  /**
   * Lists the layers, replaces the tree, and notifies subscribers. Concurrent
   * calls share one refresh.
   */
  refresh(signal: AbortSignal): Promise<FileTreeUpdate>;
  select(scope: FileScope): FileSelection;
  subscribe(listener: (update: FileTreeUpdate) => void): Unsubscribe;
  /** Returns one outcome per mutation, in the order of `mutations`. */
  mutate(mutations: readonly FileMutation[], signal: AbortSignal): Promise<FileMutationResult[]>;
}

class FileContents {
  /**
   * Reads a tree entry from its layer, and a hashed entry from the layer that
   * the tree lists its path in. Any other read searches the layers that serve
   * its path, highest precedence first, until one of them has the path. A
   * tombstone ends the search. A read with a `null` hash returns the current
   * contents, skips the cache lookup, and stores the result in the cache.
   */
  read(entries: readonly (FileRead | FileTreeEntry)[], signal: AbortSignal): Promise<File[]>;
  put(files: readonly File[]): void;
}

class FileSelection {
  readonly scope: FileScope;
  readonly tree: FileTree; // the directory's tree filtered to the scope
  entry(path: string): FileTreeEntry | null;
  entries(): FileTreeEntry[];
  read(paths: readonly string[], signal: AbortSignal): Promise<File[]>;
  /**
   * Calls the listener after a refresh that changed a selected path. The
   * update contains only the selected changes.
   */
  subscribe(listener: (update: FileTreeUpdate) => void): Unsubscribe;
}
```

The tree is empty until the first `refresh`. A `FileTree` is immutable. Each
path resolves to the same entry for every reader using that tree. A
refresh lists only the layers whose `serves` scope may intersect the
directory's scope. `scopesMayIntersect` decides this from the patterns and
their excludes. A frame directory therefore never lists an area layer, and an
area directory never lists the draft. The layers that a refresh does not list
still receive writes, and reads by entry. A change in a watchable layer starts
a refresh, and changes that several layers report in the same task start one
refresh. Concurrent `refresh` calls share one listing, and concurrent reads of
the same path and hash share one layer read. The cache of pinned deployment
trees (phase 4 of the sequence) is part of the HTTP deployment layer, because
that layer has the revision id before it lists.

A mutation is sent to the first layer whose `writes` scope matches its path. A
mutation of a path that no layer accepts fails with `UnwritablePathError`.
Three kinds of layers check conditions themselves and receive the conditional
mutations: the coordinator layer, whose writes are compare-and-swap; the
storage layers of the eventual areas; and the browser's HTTP layer, whose
server has every layer. For any other layer, the working directory checks the
condition against its refreshed tree and passes an unconditional
`FileLayerMutation`. Only the mutations whose conditions are met are applied.
A delete leaves a tombstone in the draft.

## Layers

| Layer                   | Token               | Writes                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | ------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DeploymentLayer`       | Revision id         | none                       | The constructor takes `revision: 'latest' \| { pinned: { id } }`. A pinned layer never reads the head, and its tree never changes. A `latest` layer reads the head and returns `'unchanged'` when the head's id equals `known`. `list` throws `DeploymentNotInitializedError` for a deployment without a revision, and the routes respond to that error with 503. The boot check (`checkDeploymentAtStartup`) throws the same error and stops the server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `DraftLayer`            | Hash of the listing | `DRAFT_FILES`              | The draft is the `~username` rows at version `'0'`. Soft-deleted rows are tombstones. The layer lists its rows on every refresh, and the draft contains only changed files. The bases are the `~username` rows at `VERSION_DRAFT_BASE`. The base row of a path that the deployment did not have is soft-deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `DiskLayer`             | Change counter      | `DRAFT_FILES`              | The layer is the draft when `draftsOnDisk` is true. It lists the files whose hash differs from their base, the files without a base, and a tombstone for each tracked path that is missing from disk. Without a tracked revision it lists every file and the tombstones. `listAll` lists every file for a reader without a deployment layer. `.data/tracked.json` records the revision the checkout is materialized at, the base of each file that a fetch, a disk update, or a publication wrote, and of each path that a resolution resolved. A path in `tracked.json` that is absent on disk is a tombstone. Deleting a path that `tracked.json` does not contain adds the path with its base hash, or with `null` when the base is unknown. With a change source, the layer returns `'unchanged'` without reading the disk. Without a change source, the token is a hash of the listing. A file is hashed again only when its modification time or size changed. The layer skips machine-local paths, `.shared` paths, project config, the temporary files of its own writes, and the paths that match its `ignore` option. |
| `MemoryLayer`           | Counter             | `DRAFT_FILES` or an option | Contains injected files for `noemata run`, tests, and unsaved buffers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `CoordinatorLayer`      | Hash of the listing | one atomic area            | Stores coordinator values keyed by path. `mutate` does a compare-and-swap on the hash of the stored value. Writes with `always`, deletes, and contents above `ATOMIC_AREA_MAX_BYTES` are rejected before they reach the coordinator.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `WorkingDirectoryLayer` | Hash of the listing | one eventual area          | Stores the area as files in a storage: `.shared` files on disk, or rows of the `shared` namespace. The storage checks the condition of each write.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `localOnly(layer)`      | Inner token         | none                       | Restricts `list` to `LOCAL_FILE_PATTERNS`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| HTTP layers             | Server-supplied     | as the server describes    | There is one HTTP layer per server layer. `HTTPWritableFileLayer` sends conditional mutations to the server. Every request includes the pinned revision. The deployment layer reads the listing of a pinned revision from the IndexedDB cache when the cache has it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

`DRAFT_FILES` selects every path that is not shared state, an env file,
machine-local data, or project config. A working directory has one draft. The
draft is a `DiskLayer` when it is on disk (`draftsOnDisk`: `local`, and
`remote` with `disk: true`), and a `DraftLayer` otherwise. No read uses both,
and neither is copied into the other. [Drafts](#drafts) describes bases, disk
updates, conflicts, and change detection.

| Reader                            | Layers                                        |
| --------------------------------- | --------------------------------------------- |
| User with a disk draft            | `[disk, deployment@tracked]`                  |
| User with a store draft           | `[draft, deployment]`                         |
| Scheduler, `selection: non_local` | `[deployment]`                                |
| Scheduler, `local` or `all`       | `[localOnly(draft of principal), deployment]` |
| Area state                        | one layer per area (`createAreaLayers`)       |

Every reader layers its draft over a deployment revision. A disk draft lists
only changed files and tombstones; its deployment layer uses the checkout's
tracked revision.

`ServerFileStorage` builds the reader layers of the server's own identity,
which the scheduler uses. `createAPIRequestFileLayers` builds the reader
layers of each API request. Both are in `server_file_storage.ts`. The draft is
the disk draft for `local` and for `remote` with `disk: true`
(`draftsOnDisk`), and the user's `DraftLayer` for `remote` otherwise. The
deployment history reads from `DiskRevisionTrees` under `.shared/deployment`
for `local`, and from `FileStoreRevisionTrees` otherwise. `noemata fetch`
reads the checkout's `DiskLayer` (`checkoutDraft`) and runs the disk update
with `planDraftUpdate` and `applyDraftUpdate`. The API serves the user's
layers through the file-layer routes (`/internal/working_directory/layers/*`,
`mutate`, `changes`). The browser composes these layers into its own
`LayeredWorkingDirectory`.

The scheduler runs the local files of its principal. The frame store lists a
local workflow under its base ref with the prefix `@frames/.local/`, so the
state and leases of a local workflow are always separate from those of the
shared workflow it overlays. An instance's kind determines which workflows it
runs and where their state is stored ([Instance kinds](#instance-kinds)).

## Drafts

A draft contains the paths that one identity changed on top of the latest
revision of the deployment. Each path in a draft has a base. The base is the
deployment's hash of the path when the draft first changed it, or `null` when
the deployment had no file at the path. `DraftFileLayer.bases` returns the
bases.

- **Store drafts** contain only the changed paths. The working directory sends
  the base with the first mutation of a path that the draft does not contain
  (`FileLayerMutation.base`). Every other path is read from the deployment, so
  a reader sees the latest revision except at the paths the user changed.
- **Disk drafts** store every file because editors and agents read the project
  directory. The layer lists changed files and tombstones over the deployment
  at the tracked revision. `.data/tracked.json` records each file's base hash.
  A file is unchanged when its hash equals its tracked hash. A path absent from
  both disk and tracked paths is also unchanged. Edited files, files without a
  base, and tracked paths absent from disk are changes.
- **Disk updates** write new revisions to a disk draft. For each unchanged
  path whose base differs from the revision's hash, the update writes the
  revision's file and tracks the revision's hash. When the revision has no
  file at the path, the update deletes the file and removes the path from
  `tracked.json`. Before the update replaces or deletes a file, it compares the
  file with its base again, so an edit made in the meantime remains a change. A
  change whose contents equal the revision's version is tracked at the
  revision's hash. Any other change whose base differs from the revision's hash
  is a conflict, and the update does not modify its file. A server whose draft
  is on disk runs the update when it reads a new head
  ([Change detection](#change-detection)). `noemata fetch` runs the update
  once, for a checkout without a running server.
- **Rewritten files.** `PublicationOptions.rewrite` returns the version of a
  changed draft file that the revision records. `publishDeployment` passes
  `addSchemaKey` (`packages/deployment/src/publication/schema_key.ts`), which
  adds a `$schema` key to an authored file of a kind that takes one. After the
  head moves and the draft settles, `publishDraft` resolves each rewritten
  path to `theirs` with the draft's planned hash as `expected`, so the draft
  matches the revision. An edit made after the plan read the file fails the
  condition and stays a change. `validatePublication` warns for each draft
  file that `addSchemaKey` changes, when the caller passes the draft's layer
  id as `draft`.
- **Conflicts.** A changed path of the draft is a conflict when its base
  differs from the latest revision's hash, and its contents differ from the
  revision's contents. `classifyPublicationPath` returns the kind of conflict.
  Conflict classification uses the draft's listing, its bases, and the
  revision's tree. To identify integration files, the status read also reads
  pack manifests (`@frames/**/.pack.json`) from the draft and revision.
  `GET /internal/deployment/status` returns the draft's changes and conflicts
  against the latest revision. No browser UI uses the route yet (step 3.4.6).
- **Integration files.** `readDraftState` uses `readIntegrationFiles` to map
  draft integration paths to their pack manifests. The paths include pack
  manifests, listed files whose draft hashes match the manifest, and
  deletions of files listed by a served manifest when the draft deletes that
  manifest or drops those files from it. A served-manifest file with no draft
  entry, such as a file added by a newer published version, gets a tombstone
  in `DraftState.listing`. Publish removes the file with the rest of the
  version; fetch takes it only with the served manifest. When a changed draft
  manifest lists an unchanged file, the listing includes that file with its
  base hash. The file is then published or kept with the pack.
  `classifyDraftPath` applies a manifest's outcome to its listed files. Files
  already matching the revision remain unchanged. This prevents a publication
  from combining a manifest with files from another version, which pack
  validation rejects.
  Edited listed files and unlisted files in a pack folder keep the
  classification of `classifyPublicationPath`.
- **Resolution** is per path, and chooses one of two sides
  (`DraftFileLayer.resolve`):
  - `ours` keeps the draft's version and records the latest revision's hash
    as its base. The next publication then publishes the draft's version.
  - `theirs` replaces the draft's version with the latest revision's version.
    A store draft deletes the path's row and its base. A disk draft writes the
    revision's file and tracks the revision's hash. When the revision has no
    file at the path, the disk draft deletes the file and removes the path
    from `tracked.json`. The path is then unchanged.

  `POST /internal/deployment/resolve` resolves paths for a client such as the
  browser, whose UI is step 3.4.6. In a
  terminal, `noemata resolve`, `noemata publish`, and `noemata fetch` ask for
  each conflicting path whether to keep mine, take theirs, show the diff, or
  decide later. `noemata resolve <path>… --ours | --theirs` resolves the
  conflicts at the matching paths without asking. A path may be a glob
  pattern. `noemata resolve --discard <path>…` replaces the matching paths with
  the deployment's version whether or not they conflict, which discards local
  changes. Without `--discard`, `noemata resolve` does not change a path that
  changed only locally. `--accept-ours` and `--accept-theirs` on `publish` and
  `fetch`, and `accept: 'ours' | 'theirs'` on the publish route, resolve every
  conflict to the same side. Without a terminal and without one of these
  options, the command fails when there is a conflict.

- **The CLI works on the directory it runs in**, regardless of the `fs`
  config. A CI job therefore publishes the repository it checked out, and
  `noemata publish` next to `noemata compose up --edit` publishes the edited files. A
  store draft is edited and published in hosted Noemata. The CLI never reads a
  store draft.

- **One person can have two drafts of one deployment**: the disk draft of
  their checkout, and their store draft in hosted Noemata. Nothing is copied
  between the two drafts, so an edit in one reaches the other only through a
  publication. How to show the other draft is undecided (see TODO).

### Change detection

A reader is notified of a change by a push when the change goes through the
reader's server. It finds a change by polling when another process made the
change: another server, the CLI, or a teammate's checkout. Apart from the
scheduler, nothing polls more often than every 10 seconds, and polling slows
down while nobody is working.

- **Pushes.** The SSE stream sends the paths that the disk watcher reports,
  including the files that a disk update writes. It also sends the changes
  that the server applies itself. A write to a store draft is sent to that
  user's streams, and a publication through the publish route is sent to
  every stream. After the stream has subscribed to its sources, it sends a
  `ready` event that contains the head of the store draft's deployment. The
  browser then lists again at that head, so it does not miss a change made
  between its first listing and the subscription.
- **A browser with a store draft** polls its own layers, because only the
  browser can observe the tab's visibility and input. It lists the draft and
  reads the head every 10 seconds while the tab is visible and had input in
  the last 2 minutes. After that, the interval doubles up to 5 minutes. A
  hidden tab does not poll. A tab that becomes visible, or gets input after
  its interval grew, polls at once if its last poll finished more than 10
  seconds ago, and otherwise 10 seconds after that poll. A poll costs one head
  read and one listing of the draft's rows. The listing returns `'unchanged'`
  when its token is known.
- **A browser with a disk draft** does not poll. Disk updates write new
  revisions to disk, and the disk watcher pushes the changed paths.
- **A server whose draft is on disk** reads the head for its disk updates
  every 10 seconds while there is activity. Activity is a disk change or a
  working-directory request in the last 2 minutes. Without activity, the
  interval doubles up to 1 minute. The first activity after that reads the
  head at once if the last read finished more than 10 seconds ago, and
  otherwise 10 seconds after that read. Editors and agents read files without
  changing the disk, so the 1-minute limit bounds how out of date the files on
  disk can be while nobody uses the browser.
- **The scheduler** reads the head once per tick, and it ticks every 5
  seconds. A CLI command reads the head once.

## Publication preview

`previewDeployment` (`packages/deployment/src/publication/preview_deployment.ts`)
compares the draft with the served revision without writing. `publish` and a
future `publish plan`, which compares the preview with installed objects and
executes DDL, build on it.

- The preview fails with `UnsupportedSchemaVersionError` when this build does
  not serve the served revision, below `oldest` included, and with
  `DraftConflictsError` when the draft has conflicts. A file that does not
  parse is unresolved and appears in the validation findings.
- Both revisions open with `schemaValidation: false`. Schema errors in the
  proposed revision appear in the validation findings. A file whose objects
  still cannot be resolved is listed in `unresolved`, and its objects are not
  compared.
- `listObjectKeys` (`packages/frames/src/shared/catalog/object_keys.ts`)
  hashes each workflow, resource, connector, and secret. The workflow key is
  `workflowDefinitionHash`, the hash the executor compares to keep a
  continuation. The resource key covers the resolved entry and
  `workflowViewHash` of the host frame's view, so any change to that view
  marks the frame's resources as modified. Connector and secret keys cover
  only their own definitions.
- `kinds` limits the listings to the files that declare those kinds
  (`OBJECT_FILE_KINDS`). Validation reads the files that `kinds`, `paths`,
  `owner`, and `changed` select, and every file when none of them narrows the
  selection.
- With `changed`, the compared and validated files are the changed paths and
  `resolveAffectedTargets` on both revisions. The graph follows the
  template, connectors, and secret files that a workflows file's workflows
  read (`getWorkflowFileDependencies`).
- `DeploymentHistory` retains each revision file it reads and the full trees
  of the four most recently listed revisions. It filters each retained tree
  in memory for the requested scope. Concurrent reads of the same entry share
  one in-flight tree-store read.
- `layerDraft` answers the plan directory's draft listing from the
  `DraftState`; the directory does not watch for later draft changes.
- Preview and publication share one `MemoryFileContentCache`
  (`publicationContents`) between the plan directory and the stores of the
  served and proposed revisions. A file present in multiple stores is read
  once. `publishDeployment` shares the cache with `planWorkflows` as well.

## Schema version

The schema version decides which Noemata builds can serve a deployment. It is
an integer version of the authored-file schemas, independent of the package
version. The file
`packages/cwd/src/shared/deployment/deployment_schema_version.json` records:

- `schema_version`: the version this build publishes at and the newest it
  serves.
- `oldest_served_schema_version`: the oldest version this build serves.
- `releases`: per schema version, the first Noemata release that serves it. A
  revision records that release in `required_noemata_version`, and the field
  is absent when no release serves the version yet.

`SERVED_SCHEMA_VERSIONS` in `deployment_schema_version.ts` holds the first two
as `newest` and `oldest`. A build serves a revision when
`oldest <= schema_version <= newest` (`servesSchemaVersion`).
`DeploymentHistory.headID` and `DeploymentHistory.revision` throw
`UnsupportedSchemaVersionError` when a revision falls outside that range. The
error names the required release when one serves the revision's version. For
a revision below `oldest`, the error names `noemata publish
--bump-required-version`. An unsupported head affects an instance as follows:

- A server refuses to start (`assertDeploymentServable`).
- A running server answers `503` on the working-directory routes.
- A running scheduler pauses. `listServedWorkflows` turns the error into a
  `WorkflowSourceUnavailableError`. Each tick starts no new runs, drops runs
  it has not started, and records `paused` in
  `noemata.scheduler.tick.outcome`. Runs in flight finish. The scheduler logs
  a pause reason when it changes, clears the reason after a successful listing,
  and logs it again if it recurs. Scheduling resumes when the head names a
  served revision.
- `noemata compose up` prints the message and exits. `noemata publish` does
  the same for a head above `newest`.

### Publishing over a head below `oldest`

`noemata publish`, `noemata fetch` and `noemata resolve` open the history with
`reads: 'publishing'` (`DeploymentHistoryReads`). Such a history also reads a
head and revisions below `oldest`, so the publication can replace the head, and
`fetch` and `resolve` can write the deployment's files to the checkout before
it. Every other command,
the server and the scheduler open it with `reads: 'serving'`, including
`POST /internal/deployment/publish`, because a server does not start on such a
head. A head above `newest` is refused in both modes.

- The publication compares the served files with the draft by hash and carries
  unchanged files over. It does not interpret the served files. `planWorkflows`
  lists the served revision's workflows without schema validation.
- Validation of the planned revision uses this build's schemas. A file from the
  older revision that the draft keeps and the schemas reject blocks the
  publication.
- The revision records at least `oldest`: `lowestAcceptingSchemaVersion`
  starts there, and `force` records `oldest` when the served version is lower.
  The publication therefore raises the required version and needs
  `--bump-required-version`.
- The publication creates a revision even when no file changed, because no
  instance of this build serves the old head.
- Run it after the new build is rolled out. Its instances refuse the old head
  until the publication lands.

This covers a raise of `oldest_served_schema_version` for authored-file
schemas only. After a raise for the revision or head file layout,
engine-resource DDL, or the shared workflow state files, this build cannot
parse what the older build wrote, and the deployment needs a migration.

### The version a revision records

`packages/deployment/src/schema_versions/snapshots/v<n>.ts` holds the
authored-file schemas of each schema version from `oldest` to `newest`, as
brotli-compressed, base64-encoded JSON (about 40 KB per version;
`decodeCompressedJSON` in `@noemata/std/server/compressed_json.ts` decodes it).
`schema_version_snapshots.ts` maps each version to its snapshot. `pnpm all`
generates both.

A publication records the lowest schema version, from the served revision's
version up to `newest`, whose snapshot accepts every authored file of the
planned revision (`lowestAcceptingSchemaVersion`). The served version is tried
first, so a publication that uses no new feature keeps the deployment's
version. A version without a snapshot is skipped. The check parses each
`*.frame.json`, `*.page.json`, `*.templates.json`, `*.workflows.json`,
`*.resources.json`, `*.secret.json`, and `*.overrides.json` file once and
validates it with `@cfworker/json-schema`, with the snapshot's documents
registered for cross-document references. When the deployment is at `newest`,
nothing is read. `publishDraft` receives the choice as the `schemaVersion`
callback of `planPublication`, so `DeploymentPlan` takes the version as an
input. `publishDeployment` passes `lowestAcceptingSchemaVersion`, or the
served version with `force`, which also skips validation. A publication reads
a head at or below `newest` only, so publications cannot lower the head's
version.

### The schema hash a revision records

`SCHEMA_VERSION_HASHES` in the generated `schema_version_snapshots.ts` maps
each snapshot version to its effective schema hash. `revisionSchemaOf` in
`packages/deployment/src/schema_versions/revision_schema.ts` returns the
version and its hash, and `publishDeployment` and initialization pass the
result to `DeploymentPlan`, which records the hash as `schema_hash`. The hash
is absent when the build holds no snapshot of the version. Builds of one
release record the same hash because a released version's snapshot never
changes. Unreleased builds can record different hashes for one version when
their schemas differ.

`requiredVersionBumpOf` reports a bump when the planned revision keeps the
served revision's schema version but records a different `schema_hash`. The
build that published the served revision may reject files that the publishing
build accepts. The publication needs the same confirmation as a raised
version. A served revision without `schema_hash`
reports no bump. `RequiredVersionBump` is `{ raised: { from, to } }` for a
raised version and `{ schemas: { version } }` for another hash.

For an unreleased build, roll it out before publishing with it. A later
publication asks for confirmation when its schemas differ from the schemas
recorded by the served revision.

### Confirming a bump

`publishDraft` throws `RequiredVersionBumpRefusedError` when the planned
revision records a higher version than the served revision or another
[schema hash](#the-schema-hash-a-revision-records) for the same version,
`bumpRequiredVersion` is `false`, and the request is not a dry run. A draft
without changes does not throw and publishes no revision, so the head keeps
its hash until a publication with changes. Every outcome reports the bump in
`PublicationReport.bump`. `describeRequiredVersionBump` returns its summary
and its consequence for the other instances; the CLI prints both, and the
status route sends both to the publish page:

- `noemata publish --bump-required-version` approves the bump without a prompt.
  Without the flag, `publishCommand` reads the bump from the dry-run plan
  (`PublishResponse.required_version_bump`) and asks for confirmation before
  publishing. A non-interactive command reports the bump and exits. A dry run
  prints the bump from the report.
- `POST /internal/deployment/publish` sets it from `bump_required_version` and
  answers `400` when the bump is refused. `GET /internal/deployment/status`
  reports the bump in `required_version_bump`, computed by
  `plannedRequiredVersionBump` over the draft layered on the served revision
  (`layerDraft`). The publish page keeps the publish button disabled until the
  user checks the confirmation box.

### Changing the schema version

The `schema-versions` task of `pnpm all` (`sync_schema_versions.ts`) compares
the effective schema of the working tree with the snapshot of `schema_version`.
The effective schema is `serializeSchemaDocuments` after `normalizeSchema`
removed the annotations (`description`, `title`, `examples`, `deprecated`,
`markdownDescription`, `$comment`) and sorted union members, enum values, and
required properties. `default` stays in it, because a changed default changes
what a file means.

Schema changes do not raise the version more than once per release.
`releases` decides what the task does when the schemas differ from the
snapshot:

- **No release serves `schema_version`.** `pnpm all` rewrites the snapshot and
  its hash in `schema_version_snapshots.ts`. The version number stays the
  same. Builds from different commits can then hold different schemas for one
  version, and the [schema hash](#the-schema-hash-a-revision-records) tells
  them apart.
- **A release serves `schema_version`.** The task fails. A release counts when
  the file in the working tree or at the base ref records it, so a branch from
  before the release commit cannot rewrite the snapshot. Then:
  1. Raise `schema_version` by one and add a changeset with a `minor` bump for
     `noemata`.
  2. Run `pnpm all`. It writes the snapshot of the new version.

When this build can no longer serve the revisions that older builds published
(a removed field, a renamed expression, a changed meaning), set
`oldest_served_schema_version` to `schema_version`. Below `noemata@1.0.0` the
`minor` bump covers it; from `1.0.0` add a `major` bump.
`pnpm all` removes the snapshots below `oldest_served_schema_version`. The
task cannot detect this case, because the schemas of an unreleased version
change without a raise.

Snapshots for released versions and versions below `schema_version` are never
changed. The task fails when such a snapshot differs from the base ref's
(`origin/main`, or `NOEMATA_PRE_PUSH_BASE`), or
when the snapshot of a released `schema_version` is missing. For a released
version, raise the version for every effective schema change, including a
generator change that alters no accepted document: the old snapshot still
accepts the same files, so publications keep recording the old version.

Two branches that both change the schemas conflict on the snapshot module of
the unreleased version and on `schema_version_snapshots.ts` after a rebase.
Take either side and run `pnpm all`, which rewrites both.

The schemas do not show every change that needs a new version. For a changed
meaning of an existing field, raise `schema_version` by hand and delete the
snapshots of the versions whose builds would misread the new files, so that
publications from this build record the new version. For a changed revision
or head file layout, changed DDL for engine resources, or a changed layout of
the workflow state files in the shared areas, raise
`oldest_served_schema_version` too.

`pnpm version-packages` runs `record_schema_version_release.ts` after
`changeset version`. It appends `{ schema_version, noemata_version }` to
`releases` when no entry covers the current version. From that commit on, the
snapshot of the version is never changed. Several unreleased versions, such
as one raised by hand, map to the release that first ships them. A canary from
`pnpm release:snapshot` records no release.

## Revision storage

- `.shared/deployment/head.json` is in the atomic area `deployment_head`. It
  contains `{ id, schema_version, required_noemata_version, deployment_name }`,
  copied from the served revision.
- `.shared/deployment/revisions/<id>.json` is in the area
  `deployment_revisions` and is written with `ifAbsent`. It contains `id`,
  `parent`, `generation`, `author`, `message`, `timestamp`, `schema_version`,
  `required_noemata_version`, `schema_hash`, `deployment_name`, and
  `noemata_version`. It
  contains no tree and no contents in either mode.
- `schema_version` is the lowest schema version whose schemas accept the
  revision's files. See [Schema version](#schema-version). `noemata_version`
  is the Noemata version that wrote the revision. It records provenance, and
  no behaviour depends on it.
- Generation 0 is the revision that initialization writes. Every later
  revision has the generation of its parent plus one.
- `DeploymentHistory` takes a `trees: RevisionTreeStore` option. `publish`
  calls `trees.write(id, tree, changed)` before it writes the revision file.
  `tree` and `read` call the store directly.
- A revision has one tree. A workflow definition is a file in that tree. There
  is no separate workflow tree or applied workflow format. The scheduler
  compiles workflows from one snapshot per tick, so a workflow and the views
  and templates it uses come from the same revision. Publishing a revision
  without a definition file removes the workflow.
- In `FileStoreRevisionTrees`, the tree of a revision is the set of
  versions-table rows with `namespace = 'repository'` and `version = <id>`.
  The ranked versions query filters namespaces and versions separately, so one
  statement cannot resolve `[~user @ '0', repository @ <id>]`. `DraftLayer`
  and `FileStoreRevisionTrees` each list their own rows. The table schema does
  not change. `write` makes one `bulk` call. The call has a `write` operation
  for each changed file, and a `version` operation for each unchanged entry. A
  `version` operation adds a row that refers to the stored contents.
- In `DiskRevisionTrees`, `trees/<id>.json` lists the entries of a revision,
  and `blobs/<hash>` stores contents under their content hash. An unchanged
  file therefore costs one line in the tree and no new contents. Files are
  written to a temporary name and renamed. `write` rejects a tree that refers
  to contents that no revision stored.
- The ClickHouse tables sort by a materialized `area` column that is compiled
  from the area list. `ensureSchema` runs
  `ALTER TABLE … MODIFY COLUMN area … MATERIALIZED` with the current
  expression. ClickHouse 26.8 accepts this statement on a sort-key column.
  Rows written afterwards get the new classification, and stored rows keep
  their classification. Add an area only for paths that no stored row uses, or
  rebuild the tables.
- The ClickHouse file store client does not create tables. A read or a write
  against a database or table that does not exist throws
  `FileStoreNotInitializedError`. `ensureSchema` is the only DDL, and
  `upgradeFileStoreSchema` runs it. The schema marker readers treat the error
  as a missing marker. `readFileStoreSchemaStatus` then reports `missing`, the
  boot check stops the server, and the routes respond with `503`.
- A publication stores the tree, writes the revision file, and then writes the
  head with `ifMatch` on the hash of the base head, or with `ifAbsent` for the
  first revision. A failed compare-and-swap throws `StaleDeploymentError`, and
  leaves an unreferenced tree and revision file behind for a sweep. No sweep
  runs yet. `withPublicationLease` is removed.
- A publication does not acquire a workflow execution lease. An execution that
  a tick admitted runs on the snapshot of that tick, and may finish after a
  later publication. Raising `workflow.version` resets a workflow's state when
  its definition changes incompatibly.
- A publication plan skips local paths. After a publication, the draft removes
  the published paths and keeps the local ones.
- `publishDeployment` (`packages/deployment/src/publication/publish_deployment.ts`)
  supplies shared validation and defaults to the CLI and API. Hosts inject the
  draft, history, identity, engine, resource installation, and lifetime. The
  operation returns structured diagnostics; host adapters own prompts and responses.
- A publication publishes a draft, which is a `DraftFileLayer` over the served
  revision. `publishDraft` (`packages/cwd/src/shared/deployment/publication.ts`)
  plans the revision, validates it, publishes it, and records the published
  files as the draft's base. `noemata publish` passes the checkout's
  `DiskLayer` as the draft. The draft records the base of each of its paths
  (`DraftFileLayer.bases`), which is the published version that the change
  started from. A base is a hash, or `null` when the deployment did not have
  the path. A path whose base is unknown has no entry. `DiskLayer` keeps its
  bases in `.data/tracked.json`, one file per checkout. A `null` in
  `tracked.json` records the deletion of a file without a known base, and
  `DiskLayer.bases` does not return it. `DraftLayer` keeps its bases as rows in
  the user's namespace at `VERSION_DRAFT_BASE`, one set per user.
- The working directory sends a draft layer the base of each path that the
  draft layer does not contain yet, as `base` on the `FileLayerMutation`. The
  base is the hash that the layers below the draft have for the path, or
  `null`. The working directory lists before it sends a batch to a draft
  layer, even when every write in the batch is unconditional. `DraftLayer`
  inserts the base row and the draft row in one bulk call. `DiskLayer` tracks a
  written path after the file is written, because a tracked path that is
  absent on disk is a tombstone. `DiskLayer` does not track a written path
  whose base is `null`.
- The plan compares the draft's hash, the base, and the head's hash of each
  draft path (`classifyDraftPath`). When the head changed a path, the
  plan does not publish a file that equals its base, or the deletion of a file
  that the draft added, and the revision keeps the head's version. A file that
  differs from its base is published when the head still equals the base. A
  path that changed in both the draft and the head is a conflict. The plan
  reports it with the kinds that `noemata fetch` uses. The publication is
  refused unless a side is accepted for the conflicts (`--accept-ours` or
  `--accept-theirs`). The plan reads the head once and lists the revision
  pinned to that head. The compare-and-swap on the head therefore only has to
  detect a publication made while the plan runs.
- The frames of the planned revision are validated before the revision is
  published. `validate` reads the plan's directory, which is the draft over the
  served revision, scoped to the publishable files. A retained frame is
  therefore checked against the draft's changes, and a draft frame is checked
  against the retained files.
- After a publication, including one that changes nothing, `DraftFileLayer.settle`
  records the published files as the draft's bases. `DiskLayer` writes those
  file hashes to `.data/tracked.json` and removes paths deleted by the
  revision. When the checkout was at the served revision, `DiskLayer` also
  records the published revision as the checkout's tracked revision
  (`SettledRevision.moved` checks and updates the revision in the same tracked
  state write). A checkout behind the served revision records no tracked
  revision because it keeps older versions of paths changed by the deployment.
  A `theirs` resolution against another revision also records no tracked
  revision. A disk update records the revision it applied. Initialization on
  disk records the published file hashes and generation 0 as the tracked
  revision. For `fs.remote`, initialization updates the checkout from the
  served revision. With `disk: true`, it merges the revision into the draft and
  preserves local edits. Without a disk draft, it records the served hash as
  the base of each matching path already held on disk, but only when the
  checkout has no tracked revision. This records no files or tracked revision.
  Publication derives `.settings.json` from the project config; a dry run uses
  those settings in place of the disk file, and a publication writes them
  first. Recording the base lets a changed setting classify as `publish`
  instead of `first-run-divergent`.
  `DraftLayer` hard-deletes published rows and their bases. If the user changes
  a row after the plan reads it, `DraftLayer` keeps the row and records the
  published file as its base. If a published file is later deleted on disk,
  `DiskLayer` lists a tombstone. Layered readers hide the tombstone, and the
  next plan publishes the deletion. A path retained from the revision remains
  untracked until `noemata fetch` writes it.
- `noemata init` brings the project in the target directory and its
  deployment to generation 0 when new, or attaches the instance to an existing served revision. Attachment publishes no changes and does not retry resource installation. With `fs.remote.disk: true`, it materializes the served revision through the draft-update merge, preserving local edits and recording fetched file versions. It creates a
  project with the wizard, or adopts the project in the target directory. It
  never adopts a project in a parent directory. It keeps the adopted project's
  settings, and asks only about unset sections (`completeProject`, the
  wizard's `onlyUnset`). `noemata config` runs the full wizard and
  prepares schema and session storage for existing deployments, and initializes generation 0 for new deployments. `noemata compose up` checks deployment readiness after
  ClickHouse starts and before the server starts, in attached and detached
  modes. `up` prepares storage or initializes a new deployment only with `--yes` or after terminal confirmation.
  The server does not start while the deployment is unready
  (`assertDeploymentReady`).
  `initializeDeployment` returns an existing served revision before schema or session-storage writes. `prepareDeployment`, used by configuration and supervised startup, applies storage updates to existing deployments. New deployment creation applies the store schema (`upgradeFileStoreSchema`,
  with the current user's credentials). It then publishes generation 0 with
  `ifAbsent` on the head when the head is absent. Generation 0 contains the
  publishable files on disk for `local` or a remote store with no working files,
  including packs installed during setup. A remote store with existing working
  files preserves the result of `listStoreWorkingFiles`: the publishable files
  of the `shared` namespace over `repository` at the mutable version. Area files, such as the schema marker,
  and local files are not included. In the store, the adopted entries are
  retained by hash, and their contents are not stored again. Resource declarations in adopted files
  are installed before generation 0 becomes the head. Failed installation leaves the head absent
  and the draft untracked. Local `init` retries from the resource ledger;
  remote `init` reports the stored revision for explicit recovery. Async work finishes after activation.
  `planInitialization` reads the head before it lists the files, and plans
  against the empty snapshot, so the plan expects no head. When another
  initialization publishes in between, the plan is stale, and the older
  listing never becomes generation 1. When the head is absent but a remote store
  has any revision, initialization publishes nothing and reports the revision
  with the highest generation (`storedRevisions`, `latestStoredRevision`). This
  protects generation 0 after interrupted setup or loss of Keeper data, including
  files absent from the current checkout. Local deployments require recovery
  for generation 1 or later; local generation 0 is rebuilt from disk.
  `noemata publish --restore-head <id>` installs the stored revision’s resources and writes the missing head with `ifAbsent` (`DeploymentHistory.restoreHead`). Installation activation must succeed before the head is written. Repeating recovery at the same head resumes resource work; a different head is rejected. Draft files are not published. `--dry-run` plans resources without writing. A
  publication stores a revision's tree before its revision file, so every
  stored revision file has its tree. At boot, the server reads the schema
  marker (`readFileStoreSchemaStatus`) and the head (`checkDeploymentAtStartup`,
  as the database instance identity). It stops with an error when the schema is missing
  or foreign, the coordination table is missing, the revision is missing, or
  the revision has another format. The error message says what to run or do,
  and an orchestrator sees the exit. A disk deployment is checked without a
  connection to the database. The scheduler retries a failed listing only after the
  startup check has passed. When two initializations run at the same time, the
  coordinator's claim serializes their schema changes, and the compare-and-swap
  on the head serializes their head writes. The initialization that loses
  reads the head and reports the winner's revision. Its own revision file and
  tree are left behind without references.
- `version` is the last key column of the versions table. Measure a revision
  listing at a realistic revision count before adding a projection on
  `(namespace, version, path)`.

Run `NOEMATA_CH_ENGINE=docker pnpm test:integration --project noemata/integration remote_deployment`
to test instance attachment and head recovery against real ClickHouse Keeper.
The suite starts a disposable server on a random HTTP port and removes its container and volumes
afterwards. It uses the integration image pin and Keeper configuration from
`packages/clickhouse/src/server/dev-cli/`. chDB skips this suite because it has no Keeper.
The tests cover disk draft materialization, local conflicts, recovery after coordination storage
loss, synchronous installation failures, and asynchronous retries at the served head.

## Atomic areas

- `FileStoreArea` has a `consistency: 'eventual' | 'atomic'` field.
- In an atomic area, `ifMatch` and `ifAbsent` are compare-and-swap operations,
  and every write has one of them.
- Atomicity is a property of the coordinator, and the `coordination` config
  selects the coordinator. `Coordinator` has required `readValues`,
  `listValues`, and `compareAndSwap` methods. A value is a short text keyed by
  its file path. `compareAndSwap` compares the lowercase hex SHA-256 of the
  stored UTF-8 value, which equals `hashFileContents` of the same text.
- `KeeperMapCoordinator` stores a value under the key `r:<path>`. `ifAbsent` is
  the strict `INSERT`, and `ifMatch` is the strict `ALTER … UPDATE` with
  `lower(hex(SHA256(value)))` in the predicate.
- The coordinator never creates its table. A statement against a missing table
  or database throws `CoordinationNotInitializedError`. The error stops the
  server's boot, and the routes respond to it with 503. `ensureSchema` creates
  the database and the KeeperMap table. Only initialization runs it
  (`initializeDeployment`, which `noemata init` calls, and `noemata compose up` with
  consent),
  through `ClickHouseConnection.ensureCoordinationSchema`, before the file-store
  schema upgrade. The upgrade takes a claim in the coordination table, so a
  claim cannot protect the creation of that table. Concurrent initializations
  both run the idempotent `CREATE … IF NOT EXISTS`. The server's instance
  identity needs no DDL grant on the coordination database. The sessions table
  follows the same rule when the server stores sessions in ClickHouse
  (`api.session.storage: db`).
  The storage client throws `not_initialized` for a missing table, and
  `checkSessionStorageAtStartup` stops the boot. Initialization creates the
  table (`ensureSessionTable`), and the instance identity reads and writes every
  session.
- `LocalCoordinator` is the `local` backend. Claims, leases and durable values
  are rows in `.locks/coordination.sqlite` under
  `coordination.local.path`, scoped by the deployment name like KeeperMap.
  SQLite transactions make hash-conditional updates atomic across processes.
  Each process opens at most one connection per directory at a time, limits
  its page cache to 128 KiB, disables memory mapping, and closes the connection
  after each operation. Admission deletes claims and leases that expired more
  than 24 hours ago through expiry indexes; explicit sweeps use the caller's
  retention. SQLite reclaims freed pages on commit. Durable values are never
  swept. A crashed holder retains its claim or lease until expiry. Keep the
  database while any process uses the deployment. `noemata compose up` sets the path to
  `<project>/.data/coordination` for `fs.local`, and for `fs.remote` on a
  ClickHouse that the project does not manage. For `fs.remote` on the managed
  ClickHouse binary, it runs embedded Keeper in that binary and configures
  `clickhouse_keeper`. The managed binary of an `fs.local` project runs no
  Keeper (`runsEmbeddedKeeper`). The CLI opens the local coordinator at the
  path that the server config names, so the CLI and the server read and write
  the same head.
- `deployment.name` selects the ClickHouse database that holds a deployment's
  file store, coordination table, sessions table, and rollup objects. The
  KeeperMap table uses this database. The local coordinator stores its files
  under `<path>/<deployment name>`. Deployments with different names have
  separate heads, claims, and atomic areas.
- `createDBChannels` and the CLI's `withProjectDeployment` read the name from
  `deployment.name`. Each revision records the name as `deployment_name`.
  `DeploymentHistory` rejects a revision whose name differs from the configured
  name with `DeploymentNameMismatchError`.
- In a monorepo checkout, `worktreeScopedConfig` assigns `projects/dev-ws` a
  worktree-specific name in linked worktrees and `noemata_dev_ws` in the main
  tree when the config omits a name. The CLI uses the scoped config for
  generated `server.yml`, direct deployment access, and frame rendering. The
  server reads the configured name without applying a worktree scope.
- `createAreaLayers({ coordinator, files, areas })` returns one layer per
  area: a `CoordinatorLayer` for an atomic area, and a `WorkingDirectoryLayer`
  for an eventual area. `files` is the disk root or the file store's `shared`
  namespace. Each layer serves `areaScope(areas, area)`, which is the area's
  pattern without the patterns of the areas declared before it. `areaForPath`
  assigns a path to an area by the same rule. `ServerFileStorage.areaLayers`
  builds the area layers for the server's storage. A directory scoped to one
  area lists only that area's layer.
- A working directory over the area layers reads and writes area files like
  any other path. `DeploymentHistory` uses one working directory, scoped to the
  revision files, and reads and writes the head by path through it.
  `FileWorkflowStore` uses one scoped to the schedule records, and
  `FileWorkflowDataStore` uses one scoped to the data files. State payloads and
  data files are read by path and hash without a listing, from the layer that
  accepts writes to their path.
- A path belongs to the first area of `DEFAULT_FILE_STORE_AREAS` whose pattern
  matches it (`areaForPath`). A draft layer accepts no `.shared` path. A write
  to a `.shared` path outside every area therefore has no layer, and fails with
  `UnwritablePathError`.
- A channel that only runs queries opens with `coordination: 'none'` and has
  no coordinator.
- A connection has the coordinator for its account
  (`ClickHouseConnection.coordination`). A KeeperMap coordinator sends its
  statements with the connection's credentials. A request uses the coordinator
  of `context.client.asCurrentUser` (`coordinatorOf`), so the `run_as` of its
  authentication method selects the account. The scheduler, the boot check, and
  the disk update use the coordinator of the instance identity's connection
  (`openStandingDeployment`). CLI commands use the current user's. A channel
  with local coordination gives every connection the same `LocalCoordinator`.
- `createDBChannels` throws `RemoteCoordinationRequiredError` for `fs.remote`
  with the local coordinator. This includes the case where Keeper is
  configured and the channels fall back to the local coordinator
  (multi-tenancy). A multi-tenant server therefore
  cannot run `fs.remote`. The CLI throws the same error when it initializes an
  `fs: remote` project whose server config has no Keeper coordination, because
  a local directory would contain a head that the hosted instance never reads.
  The config default is `fs.local` at the server's working directory.
- `fs.local` keeps its coordination on disk ([Instance kinds](#instance-kinds)).
  `createDBChannels` and the CLI's `withProjectDeployment` throw
  `LocalCoordinationRequiredError` for `fs.local` with `clickhouse_keeper`,
  because the head would then be in ClickHouse while the revisions it names
  are on disk.
- Atomic areas contain small text files, and reject contents above
  `ATOMIC_AREA_MAX_BYTES`. Revision trees and payloads are stored in eventual
  areas.
- `FileWorkflowStore` reads and replaces the current records of workflows
  through the coordinator layer. State payloads are stored in the eventual
  area.
- `FileWorkflowStore.list` takes every current record from one `listValues`
  call through `listAreaFiles`, with each record's contents and hash from that
  call. Reading a listed record by hash in a second call can raise
  `FileNotFoundError` if a runner replaces the record between the calls.

## Requests and change notification

- The file-layer routes expose the layers of the requesting user's working
  directory: `POST …/layers/list` (`{ layer, scope, known }`),
  `POST …/layers/read` (`{ layer, entries }`), and `POST …/mutate`. The auth
  context response lists the layers as `file_layers`. Each entry has the
  `writes` scope that the layer accepts, or `null`. The browser therefore
  builds its working directory without another request.
  `createAPIRequestFileLayers` builds the layers. It shares one `DiskLayer`
  per disk root for the lifetime of the server, and creates stateless
  file-store layers for each request.
- `HTTPFileLayer` forwards requests to one server layer, and
  `HTTPWritableFileLayer` forwards requests to a server layer that accepts
  writes. `HTTPWritableFileLayer` implements `ConditionCheckingFileLayer`. The
  browser's working directory passes conditional mutations to `mutate`. The
  server checks each condition against all of its layers, and sends the
  mutation to the layer that accepts its path. The response contains one
  outcome per mutation. A listing or a read stops when the client closes the
  request, and a mutation runs to completion.
- The browser's `WorkspaceProvider` builds a `LayeredWorkingDirectory` over one
  HTTP layer per `file_layers` entry, with the IndexedDB content cache and the
  scope `FRAME_STORE_SCOPE` plus `.local/**`. `WorkspaceChanges` notifies the
  layers' `watch` listeners of each event from `HTTPChangeSource`. Component
  state keeps the children from rendering until the first listing has
  finished, so the frame store is built on a listed tree. The provider does not
  use a Suspense boundary for this wait. React throttles the reveal of a
  suspended boundary together with the boundaries below it, which delayed the
  first render by about half a second. The editors use `EditorWorkingDirectory`.
  Its reads and existence checks get the current contents of the path from the
  server, so an editor opens any workspace file, whether it is listed or not,
  and shows the server's current contents.
- Loads that start in the same microtask share one cache lookup and one `read`
  call per layer, so a frame store that reads files one at a time makes one
  request.
- The server serves the browser's draft over a `DeploymentLayer` at the
  revision in the `revision` field of each request. For `latest`, that is the
  served revision: the tracked revision of a disk draft, and the head
  otherwise. The browser pins the served revision that the auth context
  returns in the deployment layer's `file_layers[].revision` (`RevisionPin`).
  On each poll and each pushed batch of paths, the browser reads the served
  revision from `GET /internal/deployment/head` (`served`). On a `ready`
  event, it uses the revision in the event. A disk update announces the
  tracked-paths file to every stream after recording the tracked revision. The
  browser then pins the revision reached by the disk before listing its layers
  again, so each change costs one listing (`WorkspaceChanges`). A pinned
  listing whose token matches the pinned revision sends no request. The
  browser's IndexedDB cache stores contents
  keyed by `(scope, path, hash)`, and up to 16 listings of pinned revisions
  keyed by `(scope, revision id, file scope)`. The first listing is pinned, so
  the listing of a revision that the browser listed before is read from the
  cache.
- One SSE stream reports each batch of changed paths from the server's
  `PathChangeSource`s. The browser's `HTTPChangeSource` reports each batch
  without its paths. [Change detection](#change-detection) describes when a
  change is sent on the stream and when the browser polls. A layer that
  receives a batch lists again, and the working directory computes the
  `FileChange`s from the old and new trees. The notebook and editor panels need
  a layer that accepts writes, and the auth context's `file_layers` describe
  which layers accept writes.
- The modules under `packages/deployment/src/storage/` are the only server
  code that builds file layers from `config.fs`. Other modules read
  `config.fs` for other decisions, such as `draftsOnDisk` and the coordination
  check. `openDeployment` opens the head, the revision
  trees, and the area layers of one `fs` config, and the startup check reads
  these. `ServerFileStorage` adds the draft, opens working directories for one
  identity, and manages the storage lifecycle: disk pruning and the schema
  status. The scheduler and the request routes do not compose layers
  themselves.
- The scheduler calls `refresh` once per tick, and then lists workflows. A
  refresh that finds changes updates the scheduler's `FrameStore` through its
  selection. A failed listing fails the tick, so nothing is scheduled from a
  tree that could not be read.
- `FrameStore` takes a `FileSelection` and subscribes to its updates until
  `dispose`. The frame tree is derived from the selection's tree. Documents,
  pages, templates, workflows, and view nodes are cached by id, together
  with the paths they were derived from. A change to the contents of one of
  those paths removes the cached value. A change that only moved a file
  between layers removes nothing, and a load that is in flight during the
  change is not stored in the cache. A frame's revision changes when a change
  includes one of its dependency paths. The dependency paths include the
  overlay paths of each dependency, whether or not those files exist. The
  `shared` member excludes local files, and loads every document that no local
  file is part of. The main store gets those documents from the `shared`
  member.

## Client model

This section describes one reader model for every client. Step 1, disk drafts
that list their changes over the tracked revision, is implemented. The other
steps, including shared caches for `FrameStore` creation, are not.
[Client model steps](#client-model-steps) lists the implementation work.

### Goals

- Every reader composes `[draft(identity), deployment@revision]`. The server
  and CLI read through disk or database layers; the browser uses HTTP layers.
- Revision data is immutable and content-addressed in both backends. A process
  shares its caches across identities and revisions. Creating a `FrameStore`
  requires one draft listing and one cached tree.
- The deployment layer of a disk-draft reader is pinned to the tracked
  revision, keeping its view aligned with the checkout.
- The browser computes draft status and the catalog preview from its layers.
  The server handles deployment writes, database validation, credentials, and
  disk updates.
- Out of scope: the CLI over a hosted server's API (the delegation TODO),
  per-user revisions, and the instance kinds of
  [Instance kinds](#instance-kinds).

### Architecture

```
                      Deployment: immutable, content-addressed
         ┌────────────────────────────────────────────────────────────┐
         │  head ──CAS──► revision file ──ifAbsent──► tree ──► blobs  │
         │  fs.local : LocalCoordinator   .shared/deployment/trees, blobs/<hash>
         │  fs.remote: Keeper             shared rows, _file_versions, _file_blobs
         └──────────────┬─────────────────────────────┬───────────────┘
                        │ headID, publish              │ list(id), read(path, hash)
                        ▼                              ▼
         ┌──────────────────────────┐   ┌──────────────────────────────┐
         │ DeploymentHistory        │   │ Process caches               │
         │ one per process          │   │ trees        by revision id  │
         │ coalesced revision reads │   │ contents     by path + hash  │
         │ retained trees           │   │ documents    by path + hash  │
         └──────────────────────────┘   │ compiled     by dependency   │
                                        │              hashes          │
                                        └──────────────┬───────────────┘
                                                       │
            reader = [ draft(identity) , deployment@revision ]
                                                       │
     ┌──────────────┬──────────────────┬───────────────┴──┬──────────────────┐
     ▼              ▼                  ▼                  ▼                  ▼
 Browser        API request        Scheduler          CLI command        Disk updates
 HTTP layers    request user       instance identity  signed-in user     instance identity
 draft: HTTP    draft: disk        draft: disk, or    draft: disk        write revision
 deployment:    or ~user rows      none (non_local)   deployment@tracked to the disk,
 HTTP, pinned   deployment@pinned  deployment@served  FrameStore per     advance the
 IndexedDB      FrameStore per     FrameStore per     command            tracked revision
 contents       request            tick
```

A disk draft combines a checkout with the user's edits. `.data/tracked.json`
stores the **tracked revision**, the revision materialized in the checkout.
The **served revision** is the revision readers see: the tracked revision for
a disk draft and the head for a store draft. Between disk updates, the head
may advance beyond the tracked revision. A disk-draft reader stays pinned to
the tracked revision.

```
 publication writes the head
          │
          ▼ tick (ActivityPoll)
 DiskUpdates: headID ─► planDraftUpdate ─► applyDraftUpdate ─► tracked.json.revision = head
                                                                          │
                                                   announce served revision
                                                                          │
                                 browser moves its pin ─► lists [draft, deployment@revision]
```

### Layers

- **Disk drafts list changes over the tracked revision.** `DiskLayer.list`
  returns paths whose hashes differ from their tracked bases, files without a
  base, and tombstones for tracked paths absent from disk. `listAll` returns
  every file for readers that do not layer a deployment beneath the draft.
- **`holds` is removed from `DraftFileLayer`.** Both drafts list only changes.
  `readerLayers` combines each draft with a deployment layer; schedulers that
  run local workflows restrict the draft with `localOnly`.
- **The tracked revision.** `.data/tracked.json` version 2 adds
  `revision: string | null`, the id of the revision the checkout is
  materialized at. `DiskLayer.revision(signal)` returns it.
  `applyDraftUpdate`, `DraftFileLayer.settle`, and initialization write it
  after they wrote the files. A disk-draft reader pins its deployment layer
  at the tracked revision.
- **No tracked revision.** The revision is `null` when no single revision has
  the checkout's unchanged files and bases: a fresh clone, a version 1 file, a
  publication from a checkout behind the served revision, a resolution against
  another revision, and an update that keeps a conflict, skips a path written
  during the update, or keeps a file of a changed pack whose base differs
  from the revision. `DiskLayer.list` then lists every
  file, as `listAll` does, with the tombstones, and the deployment layer below
  it serves the head. A reader therefore sees the files on disk, plus any
  head path that is neither on disk nor tracked until the next disk update
  or `noemata fetch` writes it and records a revision.
- **Equivalence.** A checkout at tracked revision `T` lists the same tree as
  `[disk changes, deployment@T]`: an unchanged path has the hash of `T`, a
  changed path has the disk's hash, and a deleted path is a tombstone in
  both. Operations record `T` only when every unchanged path and every base
  remains at `T`'s version; otherwise they record `null`. The layer omits a
  file whose hash equals its base, so a base that differs from `T`'s version
  would hide a file that differs from `T`. A CLI command lists
  the directory as a full tree through `checkoutLayer(disk)` and gets the same
  result without a deployment connection.
- **The served revision selects the read tree.** `describeLayers`
  puts the served revision in `file_layers[].revision`, the SSE `ready` event
  and the head poll report the served revision, and
  `GET /internal/deployment/head` keeps returning the head for status and
  publication. In `server_file_storage.ts`, a deployment layer at `latest`
  serves the tracked revision for a `DiskLayer` draft and the head otherwise.

### Disk currency

- **`fs.local`** has no gap. The head moves only through a publication from
  this checkout, and `settle` writes the new revision as the tracked
  revision.
- **`fs.remote` with `disk: true`, server running.** `DiskUpdates` reads the
  head on its schedule, plans and applies the update, writes the tracked
  revision, and then announces the served revision on the change stream. The
  disk is at most one poll interval behind the head, and nothing is served at
  a revision the disk has not reached. The schedule's active interval is the
  bound an operator can tighten.
- **`fs.remote` with `disk: true`, CLI.** A command reads the checkout as it
  is on disk, which is the tree of `[disk changes, deployment@T]`, and writes
  nothing before it reads. Only `noemata fetch` updates the checkout.
  `noemata status` reports the paths the head changed since the checkout's
  bases (`DraftStatusResponse.behind`), and `noemata publish` reports the
  paths whose deployment version it kept; both name `noemata fetch`.
- **Updaters.** The disk updates of a running server and `noemata fetch`
  update a checkout. They do not coordinate, so `noemata fetch` is for a
  checkout without a running server.
- **Edits inside the gap.** A file edited between the head moving and the
  update has its old base in `tracked.json`. The update compares the file
  with its base before replacing it, so the edit is kept and the path is
  reported as a conflict. Publication classifies the same path as a conflict.
- **Pinning an instance** is the tracked revision held still: a disk-draft
  instance whose config pins a revision runs no disk update past it. The
  field exists once the tracked revision exists; no command or UI sets it in
  this design.
- **Fresh clones.** A checkout without `.data/tracked.json` has no bases and
  no tracked revision. The first update tracks every file whose contents
  equal the revision's version and leaves the others as changes. Inferring a
  base for a file that equals an older revision's version is the TODO on
  `RevisionTreeStore` hashes and is not part of this design.

### Caches and frame stores

A `FrameStore` reads one tree through caches shared beyond the store. Cache
keys include content hashes, so entries need no invalidation. LRU limits evict
entries by byte size or count. Each cached value must depend only on its key.

| Cache          | Key                                                                       | Scope    | Exists today                                 |
| -------------- | ------------------------------------------------------------------------- | -------- | -------------------------------------------- |
| Revision trees | revision id                                                               | process  | `DeploymentHistory`, four retained           |
| Revision files | revision id                                                               | process  | `DeploymentHistory`, coalesced               |
| File contents  | path + hash                                                               | process  | `MemoryFileContentCache`, one per call       |
| Documents      | path + option fingerprint + (path, hash or absent) of each dependency     | process  | `FileDependentCache`, per store, by path     |
| View nodes     | frame id + option fingerprint + (path, hash or absent) of each dependency | process  | `FileDependentCache`, per store, by frame id |
| Draft listing  | identity                                                                  | per tick | listed per request                           |

- **Documents and view nodes.** A derivation reports the paths it read,
  including the overlay paths that did not exist (`FileDerived.paths`). The
  dependency set is known only after the derivation, so the process cache is
  a memo with validation: `DerivedValueCache.load(id, fingerprint, tree, derive)`
  looks up the entries stored under `id` and `fingerprint`, returns the first
  whose recorded `(path, hash or absent)` pairs match `tree`, and otherwise
  derives and records the result with its pairs. A `transient` result is not
  recorded. The per-store `FileDependentCache` stays as the per-tree front,
  so a store resolves a repeated load without touching the process cache.
- **The option fingerprint** is a string of the options that change a
  derivation: `schemaValidation`, `local`, `overlays.overrides`, the injected
  overlay paths, and the resource checks' dialect. Values that depend on live
  state, such as `credentialReads` and the planner's results, stay in the
  store and are never shared.
- **File contents** move from one `MemoryFileContentCache` per publication
  call to one per process, created in `deployment_runtime.ts` on the server
  and per command in the CLI, and passed to every `LayeredWorkingDirectory`.
  `publicationContents()` is deleted.
- **`DeploymentHistory` is one per process** for the server's deployment. Its
  revision reads run as the instance identity through
  `openStandingDeployment`, as the disk updates do today. Revision trees and
  blobs are not scoped to a user, so a user's grants do not restrict them;
  drafts and writes stay on the requesting user's connection. The CLI keeps
  one history per command, and the browser reads the history through the
  deployment HTTP layer.
- **Per-identity state** is the draft listing. A request lists its draft with
  the `known` token: a disk draft answers `'unchanged'` from its change
  counter, and a store draft runs one query over the `~user` rows. The
  scheduler lists its draft per tick. No draft notification is pushed to
  server-side stores.
- **Store creation.** `openLayeredFrameStore(layers, options, caches, signal)`
  lists the draft, takes the tree of the pinned revision from the history,
  and builds the store over the process caches. A request at an older pinned
  revision builds a store at that revision from the same caches. A request
  whose pin is not the served revision is refused for writes, as the
  `enable` and `disable` commands do today.

### Browser

- `file_layers` always has a deployment layer, pinned to the served revision,
  and the draft layer serves changes. The browser reads published files
  through the deployment layer's `layers/read`, and
  `POST /internal/deployment/read` is deleted.
- **Draft state in the browser.** `POST /internal/working_directory/layers/bases`
  returns `DraftFileLayer.bases` of the draft layer, and `HTTPWritableFileLayer`
  implements `bases` with it. `readDraftState` then runs in the browser: the
  draft listing, the bases, and the pinned tree are all local.
  `classifyPublicationPath` is shared code and gives the status and the
  conflicts without a request. The manage page's pending counts come from
  this state.
- **Local catalog planner.** The served store is a `FrameStore` over the
  deployment layer alone; the proposed store is the workspace store. Both
  share the browser's caches, so the served store costs one tree, which the
  IndexedDB cache has. `localCatalogPlanner(served, proposed)` implements
  `CatalogPlanner` with `listObjectKeys` and `compareObjectKeys`, and
  `httpCatalogPlanner` is deleted. `POST /internal/deployment/preview` keeps
  the validation half: the browser calls it for `issues`, and the CLI keeps
  `previewDeployment` in-process.
- **Publication** stays a request. In a later step the request carries the
  plan the browser computed, the base head id and the changed paths with
  their hashes, and the server publishes exactly that plan after checking
  that the head and the draft still match it. Until then the server plans
  from the draft as it does today.
- **Immutable routes.** `GET /internal/deployment/trees/<id>` and a blob
  read by path and hash respond with `Cache-Control: immutable`, so the
  browser's HTTP cache holds revision data and the IndexedDB cache shrinks to
  the draft's contents. The blob route is keyed by path and hash because the
  ClickHouse blob table is sorted by `(area, path, hash)` and the encryption
  key id is derived from the path.

### Client model steps

Each step is one PR, or two where noted. A step lists the modules it changes
and what proves it done. `pnpm all` and the unit tests are implied.

1. **Tracked revision and sparse disk draft.** Two PRs: the layer and the
   server, then the CLI.
   - `packages/cwd/src/server/file_layer/tracked_paths.ts`: version 2 with
     `revision`; readers of version 1 treat `revision` as `null`.
   - `packages/cwd/src/server/file_layer/disk_layer.ts`: `list` returns
     changes and tombstones; `revision(signal)`; `settle` writes the revision
     from `DraftPublication`, which gains `revision: SettledRevision`. The
     tracked revision and its recording ship first, in their own PR.
   - `packages/cwd/src/shared/file_layer/file_layer.ts`: remove `holds`.
   - `packages/cwd/src/shared/deployment/draft_update.ts`: `applyDraftUpdate`
     writes the tracked revision after the files; `planDraftUpdate` plans
     from the tracked revision to the head.
   - `packages/deployment/src/storage/server_file_storage.ts`: `readerLayers`
     without `holds`; `servedRevision`; the request's deployment layer pinned
     at `request.revision`, defaulting to the served revision.
   - `packages/deployment/src/storage/disk_updates.ts`: write the tracked
     revision, then announce the served revision through the change
     announcements; the SSE `ready` event and `describeLayers` report the
     served revision (`register_working_directory_routes.ts`,
     `file_layer_routes.ts`, `build_auth_context.ts`).
   - `apps/noemata-cli/src/project/deployment/initialize_deployment.ts` and
     `materialize_revision.ts` write the tracked revision.
   - `POST /internal/deployment/read` stays until step 4 moves the Publish
     page's diff onto the deployment layer's `layers/read`.
   - CLI PR: `checkout_frame_store.ts` lists the checkout in full through
     `checkoutLayer(disk)`; `DraftStatusResponse.behind` and its report in
     `noemata status`.
   - Done when: `disk_layer.test.ts` lists changes and tombstones only and
     round-trips the revision; `disk_updates.test.ts` shows the tracked
     revision written before the announcement; the browser workspace tests
     pin every layer set; `remote_deployment` integration passes; a
     `projects/dev-remote` server shows the same files in the browser and on
     disk after `pnpm demo:publish` from another checkout.
2. **Process-level history and content cache.**
   - `packages/deployment/src/deployment_runtime.ts`: open the deployment once
     as the instance identity; one `MemoryFileContentCache`; both passed to
     `createAPIRequestFileLayers`, the scheduler's `createServerFileStorage`,
     and the publication routes.
   - `createAPIRequestFileLayers.layersFor` stops calling `openDeployment`;
     the user's file store opens only for a `DraftLayer` and for writes.
   - Delete `packages/deployment/src/publication/publication_contents.ts`;
     `previewDeployment` and `publishDeployment` take `contents`.
   - Done when: `deployment_layer.test.ts` shows one revision read and one
     tree listing across two requests of two identities; the preview trace of
     `/+/manage` shows no revision read after the first request.
3. **Derived-value cache.**
   - New `packages/frames/src/shared/store/derived_value_cache.ts` with the
     memo-with-validation lookup and an LRU bound; `FileDependentCache` takes
     it as its back end; `FrameStore` takes `caches` in its options;
     `openLayeredFrameStore(layers, options, caches, signal)` replaces the
     `contents` argument with a `caches` object that holds the content cache
     and the derived-value caches.
   - The option fingerprint function next to `FrameStoreOptions`.
   - Done when: `frame_store.test.ts` shows a second store at the same tree
     compiling no view and parsing no document; a store at a tree that
     changed one template recompiles only the frames that depend on it.
4. **Browser status and preview.**
   - `layers/bases` route; `bases` on `HTTPWritableFileLayer`;
     `readDraftState` and `classifyPublicationPath` called from the manage
     page's status model; `localCatalogPlanner`; delete
     `http_catalog_planner.ts`; the preview route's object comparison is kept
     for one release for older browsers and then removed.
   - Done when: loading `/+/manage` on the demo deployment sends no preview
     request for the catalog counts; the `Change` column agrees with
     `noemata publish preview` on the same draft.
5. **Publish with a plan, immutable routes, smaller IndexedDB cache.** Each
   is its own PR, in any order, after step 4.

## Implementation sequence

Ship the work as `gh stack` batches of two or three PRs. Framework changes ship
before the features that use them.

1. **Storage framework.**
   1. Remove `FileStoreVersionControl`, `VersionControl`, `WorkingDirectory.vcs`,
      and the `vcs` namespace. Rename `FileStore` to `FileStoreClient`.
   2. Atomic areas: `consistency`, `FileStoreAreaClient`, coordinator values
      with hash-compared swap, `LocalCoordinator`, and `FileWorkflowStore` on the
      area client.
   3. Deployment head and revision files in areas; publication by
      compare-and-swap; remove `withPublicationLease`; rejection of `.shared`
      writes outside an area.
2. **Layers and the working directory.**
   1. `FileLayer`, tombstones in `Tree`, `DeploymentLayer`, `DraftLayer`,
      `MemoryLayer`, `localOnly`; revision trees as version rows.
   2. `DiskLayer` and the tracked-paths manifest.
   3. The stateful working directory as `LayeredWorkingDirectory`, with
      `FileSnapshot`, `FileHandle`, and `FileContentCache`.
   4. The scheduler's definitions on `LayeredWorkingDirectory`.
   5. CLI commands use `openCheckoutFrameStore`, which lists a `DiskLayer`
      once through `openLayeredFrameStore`. A command can supply files in a
      `MemoryLayer` above the disk layer. Delete `withVirtualFiles` and
      `sessionWorkingDirectory`.
   6. HTTP layers and the SSE stream. The request routes build their working
      directories from `ServerFileStorage`. `LayerPoll` polls the layers
      without a watcher and sends their changes on the stream.
   7. `FileTree`, `FileTreeUpdate`, and `FileChange` with both entries;
      `FileContents` as the read path; `FileSelection` in place of file
      handles and `watch`; `FrameStore` on a selection. Delete the workspace
      module and the change-source types. The disk watcher and the SSE stream
      send paths.
   8. Write routing by layer scope with one outcome per mutation;
      `CoordinatorLayer` and `WorkingDirectoryLayer`; `DeploymentHistory` and
      the workflow stores on working directories over the area layers. Delete
      the area clients, the writable-path guard, and `CachedWorkingDirectory`.
   9. A required `signal` on every `WorkingDirectory` and `FileStoreClient`
      method, forwarded to ClickHouse as `abort_signal` and to `fetch`.
   10. `serves` on every layer and one layer per area, so a working directory
       lists only the layers that can contain a path in its scope.
3. **Features.**
   1. Generation 0 by `noemata init`, `format` and `noemata_version` on the
      revision, readers on `[draft, deployment]`, `noemata publish` as a
      revision publication from the disk draft, `noemata fetch` from the
      revision.
   2. Scheduler layers by `selection`; local workflows under refs scoped to
      the instance.
   3. Disk drafts of a file-store deployment. The disk of a project is the
      project directory, so `fs` does not configure a path. `fs.remote.disk`
      makes the project directory the draft. `noemata compose up --edit` sets `disk`
      and turns scheduling off for one run, so a checkout of a production
      config can keep a draft on disk without running production workflows.
      `noemata publish` and `noemata fetch` work for `fs.remote`. The
      checkout's `Manifest` reads and writes `.data/tracked.json` through
      `TrackedPaths`. Fetch therefore keeps the deletions that the disk draft
      records, and the three-way plan publishes those deletions and does not
      restore the files. The disk draft is not copied into the store. Still
      open: a second workflow store, chosen by workflow locality, for the state
      of local workflows on the disk of an `fs.remote` instance. After that
      store exists, `fs.remote` accepts the `local` and `all` selections.
   4. Workspaces ([Drafts](#drafts)), in this order:
      1. `POST /internal/deployment/publish` publishes the requesting user's
         draft with `publishDraft` and the options of `noemata publish`. It
         first checks the credentials that the request supplied
         (`validateCredentials`), because a disk deployment writes nothing
         with them. The file store and the head are written over the
         request's connection, which the `run_as` of the request's
         authentication method makes the user's or the instance identity's.
         The head is written through the connection's coordinator
         (`coordinatorOf`). The `online` option renders the frames with an
         engine on the request's connection.
      2. Readers of a disk draft list only the disk. A server whose draft is
         on disk and `noemata fetch` run the disk update. Delete
         `checkout_plan`, `inbound_plan`, `apply_inbound_plan`, `DiskStore`,
         `scan_disk`, `Manifest` (`noemata rm` reads `TrackedPaths`), and
         `LayeredWorkingDirectoryView`.
      3. Change detection: pushes for the server's own writes and
         publications, the browser's poll of a store draft, and the head
         reads of the disk update, each on its own schedule. The stream no
         longer has a `LayerPoll`.
      4. `DraftFileLayer.resolve`; `GET /internal/deployment/status` and
         `POST /internal/deployment/resolve`; `accept: 'ours' | 'theirs'` on
         the publish route in place of `accept_ours`; both `--accept-*`
         flags on `noemata publish` and `noemata fetch`; `noemata resolve`;
         the per-path prompts of `resolve`, `publish`, and `fetch`.
      5. Glob patterns and `--discard` on `noemata resolve`.
      6. The browser UX for the draft's changes and conflicts, per-path
         resolution, and publication; user documentation.
   5. Remove `fs.sync`: its daemon, the `/internal/working_directory/remote/*`
      routes, `fs.sync.auto`, `up --accept-ours`, and `executesWorkflows`.
      The three-way plan and the `Manifest` moved to
      `apps/noemata-cli/src/checkout/`, until step 3.4.2 replaced them with
      `planDraftUpdate`. `reserved_paths.ts` moved to
      `apps/noemata-cli/src/project/`. A checkout that keeps a draft of a
      shared deployment on disk turns scheduling off with
      `noemata compose up --edit`. The path-based working-directory routes and
      `HTTPWorkingDirectory`, whose only client was the daemon, are removed.
   6. Instance kinds: `noemata server --shared`, which `noemata compose up` rejects;
      removal of `fs.remote.disk`, `noemata compose up --edit`, and
      `workflows.selection`; the scheduler's workflows by kind; local
      workflow state on a personal instance's disk, routed by path; local
      workflow refs without the instance id, and `noemata.instance.id` on
      run records and alert events; the warnings for drafts that an instance
      of another kind left behind.
   7. `noemata publish --mirror [<glob>...]`.
4. **Browser revision pinning.**
   1. The `revision: 'latest' | { pinned: { id } }` request field on the
      file-layer routes. The browser pins the revision it rendered, so a
      listing or a mutation against a pinned deployment layer does not read
      the head. The browser moves the pin to a new served revision when a
      poll finds one.
   2. The IndexedDB cache stores pinned trees keyed by
      `(scope, revision id, file scope)`, so a browser whose revision id still
      matches does not list on load.

5. **Client model.** The steps in [Client model steps](#client-model-steps).

## TODO

- `noemata init --dry-run`: report what initialization would create, apply,
  or publish, and exit with a non-zero code when anything is pending, for an
  orchestrator or a CI gate. Each step already determines whether it would
  change something.
- A sweep that removes the trees and revision files that a publication leaves
  behind when it loses the compare-and-swap on the head.
- Fix the ranked listing of the ClickHouse file store.
  `createRankedVersionsQueryByPath` filters `deletion <= max` before it ranks
  namespaces. As a result, `find` with `deletions: NOT_DELETED` over
  `[shared, repository]` returns a `repository` file that `shared`
  soft-deleted. `FileStoreWorkingDirectory.find` has this defect.
  `listStoreWorkingFiles` lists the soft deletes and removes the tombstoned
  paths itself. The query should rank first and then filter the winning row.
  Check `createRankedVersionsQueryByVersionRequest` and
  `fetchReadVersionsAndBlobs` for the same order.
- `noemata init` against a ClickHouse without KeeperMap (no
  `keeper_map_path_prefix` in the server config) fails with the raw
  ClickHouse error and its stack trace. Report the missing server setting and
  how to set it.
- `noemata init --yes` on an existing project adds `collect.collector.binary`
  and sets `workflows.enabled: true`, although `--yes` fills only unset
  settings. The collector then binds the default OTLP ports, which another
  stack on the machine may already use. Decide which settings `--yes` may fill
  in an existing project.
- A fresh checkout brings back files that the deployment deleted. Without
  `.data/tracked.json`, a file that is in the checkout but not in the
  deployment has no base. `classifyPublicationPath` classifies it as
  `publish`, so the next `noemata publish` adds it again. The proposed fix
  infers a missing base from the deployment's history. The history already
  records deletions: a path that an earlier revision had and the served
  revision does not have was deleted. When the file equals a version that the
  deployment had at that path, that version is the base, and the file is out
  of date. `fetch` then updates or removes the file, and `publish` keeps the
  deployment's version. When the file equals no earlier version and the
  deployment deleted the path, the path is an
  `edited-locally-deleted-remotely` conflict. Every other path keeps its
  current classification. The fix needs a `RevisionTreeStore` method that
  returns the hashes that a set of paths had in any revision. For
  `FileStoreRevisionTrees`, that is one query over the `repository` version
  rows. For `DiskRevisionTrees`, it is a read of every tree, which a fresh
  checkout never needs. A publication and a fetch look up only the paths
  without a base.
- A frame file that is not valid JSON produces a second validation error,
  `Cannot read properties of undefined (reading 'imports')`. The error is a
  `TypeError` from inside the frame store, and the user sees it.
- Under `api.authentication: none`, every request is the instance identity's
  user, so every visitor edits the same draft, `~<instance identity>`.
- A checkout that keeps a disk draft of a password-protected `fs.remote`
  deployment (`noemata compose up --edit`) needs the hosted server's coordination
  settings copied into its `server.overrides.yml`. Its server reads the
  deployment and coordinates as the current user's credentials. The CLI passes
  those credentials as the instance identity.
- A person's disk draft and store draft of one deployment are separate (see
  [Drafts](#drafts)). Decide whether a checkout shows the user's store draft,
  or warns when the store draft has changes, and whether hosted Noemata does
  the same for the disk draft.
- Delegate an instance's deployment operations to another Noemata instance,
  so that the instance does not connect to the deployment's database. A
  checkout would read, publish, and coordinate through the hosted instance's
  API as the signed-in user, and a developer would need no instance identity
  credentials. The browser's HTTP layers and the publish route already support
  reading and publishing.

## Upgrade records

`DeploymentRevision.migrations` contains completed build-bundled upgrade script
IDs. `DeploymentPlan` inherits the parent IDs and adds the IDs requested by the
caller. A migration-only publication creates a revision even when file hashes
are unchanged. The head compare-and-swap activates the files and their completion
record together. Ordinary publications retain the record.

`noemata upgrade` reconciles the checkout with the served revision and stages the
full workspace, including unpublished edits. It validates and displays the
publication and workspace diffs before approval, then rechecks the head and
workspace inputs before applying state changes and publishing. `.data/upgrade.json` records local completion after workspace writes
and generated config succeed. Storage DDL remains idempotent because a failed
publication cannot roll it back. See [workspace upgrade guidelines](workspace-upgrades.md).
