import { expect, test } from 'vitest';
import { isDeploymentSettingsPath } from '@noemata/cwd/deployment/settings';
import { definitionChainAtValue, resolveSchemaAtPath, type Schema } from '@noemata/tinyschema';
import {
  sqlPositionAtPath,
  sqlPositionAtValue,
  type AuthoredSQLPosition,
} from '@noemata/sql/sql_position_schema.ts';
import { queryFragmentTextSchema } from '@noemata/sql/query_fragment.ts';
import { frameDefinitionSchema } from '@noemata/frames-schema/document/frame_definition.ts';
import { pageDefinitionSchema } from '@noemata/frames-schema/document/page_definition.ts';
import { workflowsFileDefinitionSchema } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { resourcesFileDefinitionSchema } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { templatesFileDefinitionSchema } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { packDataFilePaths, packFiles } from '../testing/pack_files.ts';

const schemas: Record<string, Schema> = {
  frame: frameDefinitionSchema,
  page: pageDefinitionSchema,
  workflows: workflowsFileDefinitionSchema,
  resources: resourcesFileDefinitionSchema,
  templates: templatesFileDefinitionSchema,
};

const files = Object.entries(packFiles())
  .filter(([file]) => !isDeploymentSettingsPath(file))
  .map(([file, text]) => ({
    file,
    value: JSON.parse(text) as unknown,
    schema: schemas[file.split('.').at(-2)!]!,
  }));

test('all shipped fragment declarations have a specific SQL role', () => {
  const missing: string[] = [];
  const counts: Record<string, number> = {};
  function visit(
    value: unknown,
    schema: Schema | undefined,
    path: string,
    inherited?: AuthoredSQLPosition,
  ): void {
    const role = (schema && sqlPositionAtValue(schema, value)) ?? inherited;
    if (typeof value === 'string' && schema) {
      if (role) {
        counts[role] = (counts[role] ?? 0) + 1;
      } else if (definitionChainAtValue(schema, value).includes(queryFragmentTextSchema)) {
        missing.push(path);
      }
    }
    if (value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        visit(
          item,
          schema && resolveSchemaAtPath(schema, [key], value),
          `${path}/${key}`,
          key === 'sql' ? role : undefined,
        );
      }
    }
  }
  for (const { file, value, schema } of files) {
    expect(schema, file).toBeDefined();
    visit(value, schema, file);
  }
  expect(missing).toEqual([]);
  expect(Object.fromEntries(Object.entries(counts).sort())).toEqual({
    data_type: 216,
    expression: 8342,
    group_by: 1601,
    identifier: 2182,
    order_by: 6,
    predicate: 1871,
    relation: 2784,
    select_item: 7294,
    statement: 97,
  });
});

test.each([
  [
    '@frames/@claude_code/claude_code.templates.json',
    'templates/blocks/tool_activity/partial/template/@block/context/block/@block/plot/bar_y/from/@expr/timeseries_query/select/@expr/case/lookup/cases/By MCP server/1/as/Key',
    'select_item',
  ],
  [
    '@frames/@claude_code/detectors.workflows.json',
    'workflows/telemetry_coverage/execute/threshold/from/@expr/query/sql',
    'statement',
  ],
  [
    '@frames/@noemata/providers.templates.json',
    'templates/connectors/slack_post_message/partial/template/execute/@expr/pipeline/2/@expr/assert/error',
    'expression',
  ],
  [
    '@frames/@opentelemetry/detectors.workflows.json',
    'workflows/client_ip_concentration/execute/threshold/from/from/query/select/0/as/Ip',
    'select_item',
  ],
])('preserves the SQL role at %s %s', (file, path, role) => {
  const source = files.find((entry) => entry.file === file)!;
  // Expression tags contain slashes, so decode the path using the authored keys.
  const segments = path.match(/@(?:block|expr)\/[^/]+|[^/]+/g)!;
  expect(sqlPositionAtPath(source.schema, segments, source.value)).toBe(role);
});

test('validates all shipped pack declarations', async () => {
  // Validation checks that referenced data files exist and doesn't read them.
  const dataFiles = Object.fromEntries(packDataFilePaths().map((path) => [path, '']));
  const store = (await createFrameFixture({ ...packFiles(), ...dataFiles })).store();
  try {
    const { diagnostics } = await store.validateAll();
    expect(diagnostics.errors).toEqual([]);
  } finally {
    store.dispose();
  }
});
