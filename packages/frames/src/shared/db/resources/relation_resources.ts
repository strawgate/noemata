import type { ViewRelationNode } from '../../view/model/view_relation_node.ts';
import { hostResourceTable, type ResourceTableResolution } from './resolve_resource_table.ts';
import { ResourceNode } from './resource_node.ts';

const NO_RESOURCES: readonly ResourceNode[] = [];

/**
 * The resources declared on `relation`, enabled and disabled, in file path
 * and entry order: one node per entry of the resources files its frame hosts
 * that names the relation. A relation of a view a local store builds reads
 * the resources of the published relation. A relation that cannot use
 * resources has none; validation reports its entries. The relation keeps the
 * nodes, and the resources of one host route share one bound table.
 */
export function relationResources(relation: ViewRelationNode): readonly ResourceNode[] {
  return relation.resources(buildResources);
}

function buildResources(relation: ViewRelationNode): readonly ResourceNode[] {
  const sources = relation.resourceSources;
  if ('published' in sources) {
    return relationResources(sources.published);
  }
  if (sources.hosted.length === 0) {
    return NO_RESOURCES;
  }
  const tables = new Map<string, ResourceTableResolution>();
  return sources.hosted.flatMap(({ path, host, entries }) => {
    let resolution = tables.get(host.frameId);
    if (resolution === undefined) {
      // The relation node the routes of the host's pattern read.
      resolution = hostResourceTable(
        host.frameId,
        relation.view.parameterize(host.scope),
        relation.name,
        host.values,
      );
      tables.set(host.frameId, resolution);
    }
    // Validation reports why a relation is missing or cannot use resources.
    if (!('table' in resolution)) {
      return [];
    }
    const { table } = resolution;
    return entries.map((entry) => new ResourceNode({ entry, table, path, frameId: host.frameId }));
  });
}

/**
 * The resources reachable from `relation`: its own and those of each base in
 * its chain, in chain order from `relation` up, enabled and disabled. The
 * relation keeps the list.
 */
export function reachableBindings(relation: ViewRelationNode): readonly ResourceNode[] {
  return relation.reachableResources(buildReachable);
}

function buildReachable(relation: ViewRelationNode): readonly ResourceNode[] {
  const own = relationResources(relation);
  const { base } = relation;
  if (base === undefined) {
    return own;
  }
  const inherited = reachableBindings(base);
  return own.length === 0 ? inherited : inherited.length === 0 ? own : [...own, ...inherited];
}
