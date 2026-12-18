import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'yaml';

/** The `k8s/` directory of this package in the source tree. */
export const K8S_DIR = fileURLToPath(new URL('../k8s/', import.meta.url));

export interface K8sObject {
  readonly kind: string;
  readonly metadata: { readonly name: string };
  readonly [key: string]: unknown;
}

/** Parses the non-empty documents of a multi-document manifest. */
export function parseManifest(source: string): K8sObject[] {
  return yaml
    .parseAllDocuments(source)
    .map((document) => document.toJS() as K8sObject | null)
    .filter((object): object is K8sObject => object !== null);
}

/** Parses all documents in a multi-document manifest under `k8s/`. */
export async function readManifest(relativePath: string): Promise<K8sObject[]> {
  return parseManifest(await readFile(path.join(K8S_DIR, relativePath), 'utf8'));
}

/** Returns the manifest object matching `kind` and `name`. */
export async function readObject<T extends K8sObject>(
  relativePath: string,
  kind: string,
  name: string,
): Promise<T> {
  const object = (await readManifest(relativePath)).find(
    (candidate) => candidate.kind === kind && candidate.metadata.name === name,
  );
  if (object === undefined) {
    throw new Error(`${kind} ${name} not found in ${relativePath}`);
  }
  return object as T;
}

/** Parses `config.yaml` from the named ConfigMap. */
export async function readCollectorConfig<T = { processors: Record<string, unknown> }>(
  relativePath: string,
  configMapName: string,
): Promise<T> {
  const configMap = await readObject<K8sObject & { data: { 'config.yaml': string } }>(
    relativePath,
    'ConfigMap',
    configMapName,
  );
  return yaml.parse(configMap.data['config.yaml']) as T;
}
