import { expect, it } from 'vitest';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import {
  DEPLOYMENT_SETTINGS_PATH,
  deploymentSettingsFile,
  type CollectSchemaOwner,
} from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { packFiles } from '../testing/pack_files.ts';
import { diagnosticMessagesOf } from '../testing/serialize_diagnostics.ts';

const TABLES_FILE = '@frames/@opentelemetry/views/profiles/tables.resources.json';
const RESOURCES_FILES = [
  TABLES_FILE,
  '@frames/@opentelemetry/views/profiles/acceleration.resources.json',
];

/** What `@opentelemetry/views/profiles` reads and declares in a revision with the given settings. */
async function profilesResources(owner: CollectSchemaOwner, profiles: boolean) {
  const fixture = await createFrameFixture({
    ...packFiles(),
    [DEPLOYMENT_SETTINGS_PATH]: textContents(
      deploymentSettingsFile({
        db: { clickhouse: { cluster: 'default' } },
        collect: { schema: { owner }, ...(profiles ? { signals: { profiles: true } } : {}) },
        integrations: {},
      }).contents,
    ),
  });
  const store = fixture.store();
  try {
    const { tables, tableDeclarations, errors } = await store.resourceDeclarations();
    const { diagnostics } = await store.validateAll();
    const columns = [...tables.values()]
      .flat()
      .filter(({ name }) => name.startsWith('@frames/@opentelemetry/views/profiles/'));
    return {
      errors: [...errors.values()].flat().map((error) => error.message),
      invalid: RESOURCES_FILES.flatMap((path) => diagnosticMessagesOf(diagnostics.errors, path)),
      declares_table: tableDeclarations.some(({ name }) => name === 'otel_profiles'),
      stored_columns: columns.length,
    };
  } finally {
    store.dispose();
  }
}

it('declares resources on otel_profiles unless the collector owns the tables and collects no profiles', async () => {
  const [noemata, noemataProfiles, collector, collectorProfiles] = await Promise.all([
    profilesResources('noemata', false),
    profilesResources('noemata', true),
    profilesResources('collector', false),
    profilesResources('collector', true),
  ]);
  expect({ noemata, noemataProfiles, collector, collectorProfiles }).toEqual({
    noemata: { errors: [], invalid: [], declares_table: true, stored_columns: 10 },
    noemataProfiles: { errors: [], invalid: [], declares_table: true, stored_columns: 10 },
    collector: { errors: [], invalid: [], declares_table: false, stored_columns: 0 },
    collectorProfiles: { errors: [], invalid: [], declares_table: false, stored_columns: 10 },
  });
});

it('gives the empty inline view the columns of the otel_profiles entry', () => {
  const { resources } = JSON.parse(packFiles()[TABLES_FILE]!) as ResourcesFileDefinition;
  const table = resources.otel_profiles as { table: { columns: Record<string, { type: string }> } };
  const structure = Object.entries(table.table.columns)
    .map(([name, { type }]) => `${name} ${type}`)
    .join(', ');
  expect(resources.otel_profiles_empty).toMatchObject({
    inline_view: {
      name: 'otel_profiles',
      query: { from: { table_function: { name: 'null', arguments: [`'${structure}'`] } } },
    },
  });
});
