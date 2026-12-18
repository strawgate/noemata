import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { INTEGRATIONS_DIR, listPackFrameDirs } from './pack_dirs.ts';

interface PackWorkflow {
  ref: string;
  enabled: unknown;
  guide: unknown;
}

function listPackWorkflows(): PackWorkflow[] {
  return Object.values(listPackFrameDirs())
    .flatMap((framesDir) =>
      readdirSync(framesDir, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.json'))
        .map((file) => path.join(framesDir, file)),
    )
    .sort()
    .flatMap((file) => {
      const definition = JSON.parse(readFileSync(file, 'utf8')) as {
        workflows?: Record<string, { enabled?: unknown; guide?: unknown }>;
      };
      return Object.entries(definition.workflows ?? {}).map(([name, workflow]) => ({
        ref: `${path.relative(INTEGRATIONS_DIR, file)}#/workflow/${name}`,
        enabled: workflow.enabled,
        guide: workflow.guide,
      }));
    });
}

it('preserves explicit per-rule defaults behind the deployment scheduling switch', () => {
  const workflows = listPackWorkflows();

  expect(workflows).toHaveLength(299);
  expect({
    enabled: workflows.filter((workflow) => workflow.enabled === true).length,
    disabled: workflows.filter((workflow) => workflow.enabled === false).length,
    missing: workflows.filter((workflow) => typeof workflow.enabled !== 'boolean'),
  }).toEqual({ enabled: 279, disabled: 20, missing: [] });
});

/** Whether `guide` contains non-empty text or a template reference. */
function hasGuide(guide: unknown): boolean {
  if (typeof guide === 'string') {
    return guide.trim() !== '';
  }
  if (typeof guide !== 'object' || guide === null) {
    return false;
  }
  return (
    'use' in guide ||
    ('text' in guide && typeof guide.text === 'string' && guide.text.trim() !== '')
  );
}

it('gives every pack workflow a guide', () => {
  const missing = listPackWorkflows()
    .filter((workflow) => !hasGuide(workflow.guide))
    .map((workflow) => workflow.ref);

  expect(missing).toEqual([]);
});
