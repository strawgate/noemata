import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { listPackFrameDirs } from './pack_dirs.ts';

const SECTIONS = { block: 'blocks', expr: 'expressions', workflow: 'workflows' } as const;
const REFERENCE =
  /@frames\/@([\w-]+)\/([\w@{}./-]+\.templates\.json)#\/(block|expr|workflow)\/(\w+)/g;

interface TemplateFile {
  templates: Partial<Record<(typeof SECTIONS)[keyof typeof SECTIONS], Record<string, unknown>>>;
}

// Workflow checks inspect executable templates, but guides embed blocks as text and skip their references.
it('references only templates that the packs declare, including inside guides', () => {
  const dirs = listPackFrameDirs();
  const files = Object.entries(dirs).flatMap(([pack, dir]) =>
    readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.json'))
      .map((file) => ({ pack, file, text: readFileSync(path.join(dir, file), 'utf8') })),
  );
  const declared = new Map(
    files
      .filter(({ file }) => file.endsWith('.templates.json'))
      .map(({ pack, file, text }) => [
        `${pack}/${file}`,
        (JSON.parse(text) as TemplateFile).templates,
      ]),
  );

  const references = files.flatMap(({ pack, file, text }) =>
    [...text.matchAll(REFERENCE)].map(([reference, target, targetFile, kind, name]) => ({
      from: `${pack}/${file}`,
      reference,
      exists:
        declared.get(`${target}/${targetFile}`)?.[SECTIONS[kind as keyof typeof SECTIONS]]?.[
          name!
        ] !== undefined,
    })),
  );
  expect(references.length).toBeGreaterThan(0);
  expect(
    references
      .filter(({ exists }) => !exists)
      .map(({ from, reference }) => `${from}: ${reference}`),
  ).toEqual([]);
});
