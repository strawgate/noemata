import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { testColumnCodec, testColumnType, testIndexType } from '../../testing/column_type.ts';
import { testProjectionItem } from '../../testing/projection_item.ts';
import { parameterizedRelationOf } from '../../testing/view_fixtures.ts';
import { resourceTableOf } from '../../testing/resource_table.ts';
import { passThroughViewDialect } from '../../testing/test_view_dialect.ts';
import { MergedDocument } from '../../document/merged_document.ts';
import { checkResources } from './check_resources.ts';
import type { ResourceTableResolution } from './resolve_resource_table.ts';
import { resolveResourceEntries } from './resolve_resource_entries.ts';
import { resourcesDocumentKind } from './resources_document_kind.ts';

const LOGS = 'logs';
const PATH = '@frames/otel.resources.json';

const SCALARS = new Map([
  ['PodName', { title: 'Pod', expression: "ResourceAttributes['k8s.pod.name']" }],
  ['Requests', { title: 'Requests', expression: 'count()' }],
  ['Previous', { title: 'Previous', expression: 'any(Body) OVER (ORDER BY Timestamp)' }],
  ['Message', { title: 'Message', expression: 'Body' }],
  ['PodAlias', { title: 'PodAlias', expression: 'PodName' }],
  ['RequestsAlias', { title: 'RequestsAlias', expression: 'Requests' }],
  ['MessageAlias', { title: 'MessageAlias', expression: 'Message' }],
]);

/** The view table `logs` over `otel_logs`, which no `table` entry declares. */
const UNDECLARED = parameterizedRelationOf('logs', { table: 'otel_logs', scalars: SCALARS });

/** The view table `logs` over `otel_logs`, which a `table` entry declares with three columns. */
const DECLARED = parameterizedRelationOf('logs', {
  table: 'otel_logs',
  declaredColumns: {
    Timestamp: 'DateTime64(9)',
    Body: 'String',
    ResourceAttributes: 'Map(String, String)',
  },
  scalars: SCALARS,
});

async function check(
  definition: ResourcesFileDefinition,
  binding: typeof UNDECLARED,
  options: { checks: boolean; resolution?: ResourceTableResolution } = { checks: true },
) {
  const tables = new Map<string, ResourceTableResolution>([
    [LOGS, options.resolution ?? { table: resourceTableOf('otel_logs', binding) }],
  ]);
  const document = MergedDocument.fromText(resourcesDocumentKind, JSON.stringify(definition), {
    path: PATH,
    cached: testInterning.cached,
  });
  const { entries } = await resolveResourceEntries(document, [], {
    validate: true,
    settings: null,
  });
  const { errors } = checkResources({
    path: PATH,
    duplicateNames: document.duplicateNames,
    entries,
    frameId: '@opentelemetry/views/logs',
    tables,
    build: testInterning.cached,
    reachable: () => [],
    checks: options.checks
      ? {
          deployment: 'noemata',
          dialect: passThroughViewDialect(clickhouseDialect),
          supports: () => ({ ok: true }),
          projectionItem: testProjectionItem(clickhouseDialect),
          columnType: testColumnType,
          columnCodec: testColumnCodec,
          indexType: testIndexType,
        }
      : null,
  });
  return { errors: errors.map(({ pointer, message }) => `${pointer}: ${message}`) };
}

describe('checkResources', () => {
  it('requires every name an entry over a declared table reads to be a declared column', async () => {
    expect(
      await check(
        {
          resources: {
            pod: {
              enabled: true,
              column: { table: LOGS, expression: "ResourceAttributes['k8s.pod.name']" },
            },
            typo: {
              enabled: true,
              column: { table: LOGS, expression: "ResourceAtributes['k8s.pod.name']" },
            },
            by_pod: {
              enabled: true,
              projection: { table: LOGS, order_by: ['pod', 'Timestamp'] },
            },
            by_scalar: { enabled: true, projection: { table: LOGS, order_by: ['PodName'] } },
            by_missing: {
              enabled: true,
              column: { table: LOGS, expression: 'SeverityText', index: 'set' },
            },
          },
        },
        DECLARED,
      ),
    ).toMatchInlineSnapshot(`
      {
        "errors": [
          "/resources/typo/column/expression: Resource "typo": the \`table\` entry that declares "otel_logs" lists no column "ResourceAtributes". Add the column to the declaration, or read a declared column.",
          "/resources/by_pod/projection/order_by/0: Resource "by_pod": "pod" is the key of a column resource. Projection items and rollup dimensions read physical columns and row expressions; replace "pod" with the column resource's expression \`ResourceAttributes['k8s.pod.name']\`.",
          "/resources/by_scalar/projection/order_by/0: Resource "by_scalar": no enabled column resource stores \`PodName\` on view table fixture#logs or a table it imports or derives from. Declare a column resource with "expression": "PodName" bound to one of those tables.",
          "/resources/by_missing/column/expression: Resource "by_missing": the \`table\` entry that declares "otel_logs" lists no column "SeverityText". Add the column to the declaration, or read a declared column.",
        ],
      }
    `);
  });
  it('accepts row scalars in column expressions and refuses aggregate and window scalars', async () => {
    expect(
      await check(
        {
          resources: {
            pod: { enabled: true, column: { table: LOGS, expression: 'PodName' } },
            has_pod: { enabled: true, column: { table: LOGS, expression: "PodName != ''" } },
            requests: { enabled: true, column: { table: LOGS, expression: 'Requests' } },
            previous: { enabled: true, column: { table: LOGS, expression: "Previous != ''" } },
            message: { enabled: true, column: { table: LOGS, expression: 'Message' } },
            message_text: {
              enabled: true,
              column: { table: LOGS, expression: 'Message', index: 'text' },
            },
            lower_message: { enabled: true, column: { table: LOGS, expression: 'lower(Message)' } },
            pod_alias: { enabled: true, column: { table: LOGS, expression: 'PodAlias' } },
            requests_alias: { enabled: true, column: { table: LOGS, expression: 'RequestsAlias' } },
            message_alias: { enabled: true, column: { table: LOGS, expression: 'MessageAlias' } },
          },
        },
        DECLARED,
      ),
    ).toEqual({
      errors: [
        `/resources/requests/column/expression: Resource "requests": \`Requests\` reads "Requests", a measure or aggregate scalar of view table fixture#logs. Column expressions must return one value per row.`,
        `/resources/previous/column/expression: Resource "previous": \`Previous != ''\` reads "Previous", a scalar of view table fixture#logs that evaluates a window function. Column expressions must return one value per row.`,
        `/resources/message/column/expression: Resource "message": \`Message\` is a physical column. Declare an \`index\` or remove the column entry.`,
        `/resources/requests_alias/column/expression: Resource "requests_alias": \`RequestsAlias\` reads "RequestsAlias", a measure or aggregate scalar of view table fixture#logs. Column expressions must return one value per row.`,
        `/resources/message_alias/column/expression: Resource "message_alias": \`MessageAlias\` is a physical column. Declare an \`index\` or remove the column entry.`,
      ],
    });
  });

  it.each(['Message', 'MessageAlias'])(
    'accepts the physical-column alias %s as a rollup dimension',
    async (dimension) => {
      expect(
        await check(
          {
            resources: {
              by_message: {
                enabled: true,
                rollup: {
                  from: LOGS,
                  dimensions: [dimension],
                  measures: ['Requests'],
                  variants: { '1m': { grain: '1m' } },
                },
              },
            },
          },
          DECLARED,
        ),
      ).toEqual({ errors: [] });
    },
  );

  it('requires a stored column for a projection item that names a scalar expression', async () => {
    const definition: ResourcesFileDefinition = {
      resources: { by_pod: { enabled: true, projection: { table: LOGS, order_by: ['PodName'] } } },
    };
    expect(await check(definition, UNDECLARED)).toEqual({
      errors: [
        '/resources/by_pod/projection/order_by/0: Resource "by_pod": no enabled column resource stores `PodName` on view table fixture#logs or a table it imports or derives from. Declare a column resource with "expression": "PodName" bound to one of those tables.',
      ],
    });
  });

  it('refuses a column entry key in a projection or rollup and names its expression', async () => {
    expect(
      await check(
        {
          resources: {
            Body_text: {
              enabled: true,
              column: { table: LOGS, expression: 'lower(Body)' },
            },
            by_text: {
              enabled: true,
              projection: { table: LOGS, order_by: ['Timestamp'], columns: ['Body_text'] },
            },
            by_text_1m: {
              enabled: true,
              rollup: {
                from: LOGS,
                dimensions: ['Body_text'],
                measures: ['Requests'],
                variants: { '1m': { grain: '1m' } },
              },
            },
          },
        },
        DECLARED,
      ),
    ).toEqual({
      errors: [
        `/resources/by_text/projection/columns/0: Resource "by_text": "Body_text" is the key of a column resource. Projection items and rollup dimensions read physical columns and row expressions; replace "Body_text" with the column resource's expression \`lower(Body)\`.`,
        `/resources/by_text_1m/rollup/dimensions/0: Resource "by_text_1m": "Body_text" is the key of a column resource. Projection items and rollup dimensions read physical columns and row expressions; replace "Body_text" with the column resource's expression \`lower(Body)\`.`,
      ],
    });
  });

  it('refuses a column entry key as a projection item of a table without a declaration', async () => {
    expect(
      await check(
        {
          resources: {
            logs_noemata_frame_id: {
              enabled: true,
              column: { table: LOGS, expression: "LogAttributes['noemata.frame.id']" },
            },
            logs_by_scope_event: {
              enabled: true,
              projection: {
                table: LOGS,
                order_by: ['Timestamp'],
                columns: ['ServiceName', 'logs_noemata_frame_id'],
              },
            },
          },
        },
        UNDECLARED,
      ),
    ).toEqual({
      errors: [
        `/resources/logs_by_scope_event/projection/columns/1: Resource "logs_by_scope_event": "logs_noemata_frame_id" is the key of a column resource. Projection items and rollup dimensions read physical columns and row expressions; replace "logs_noemata_frame_id" with the column resource's expression \`LogAttributes['noemata.frame.id']\`.`,
      ],
    });
  });

  it('reports a source that cannot use resources for enabled entries only', async () => {
    const definition: ResourcesFileDefinition = {
      resources: {
        installed: { enabled: true, column: { table: LOGS, expression: 'PodName' } },
        optional: { enabled: false, column: { table: LOGS, expression: 'PodName' } },
      },
    };
    const resolution = {
      unsupported: { reason: 'the source is a call to the table function null.' },
    };
    expect(await check(definition, UNDECLARED, { checks: true, resolution })).toEqual({
      errors: [
        '/resources/installed/column/table: Resource "installed": the source is a call to the table function null.',
      ],
    });
  });

  it('requires no enabled column resource for a disabled projection', async () => {
    const definition: ResourcesFileDefinition = {
      resources: {
        pod: { enabled: false, column: { table: LOGS, expression: 'PodName' } },
        by_pod: { enabled: false, projection: { table: LOGS, order_by: ['PodName'] } },
      },
    };
    expect(await check(definition, UNDECLARED)).toEqual({ errors: [] });
  });

  it('reports each undeclared column a projection or a rollup reads, and only for a declared table', async () => {
    const definition: ResourcesFileDefinition = {
      resources: {
        has_key: {
          enabled: true,
          column: {
            table: LOGS,
            expression: "arrayExists(key -> key = 'k8s.pod.name', mapKeys(ResourceAttributes))",
          },
        },
        by_severity: {
          enabled: true,
          projection: { table: LOGS, order_by: ['Timestamp'], columns: ['Body', 'SeverityText'] },
        },
        by_service_1m: {
          enabled: true,
          rollup: {
            from: LOGS,
            dimensions: ['ServiceName', 'Message', { as: { Scope: 'lower(ScopeName)' } }],
            measures: ['Requests', { as: { Errors: 'countIf(SeverityNumber >= 17)' } }],
            where: "TraceId != '' AND Body != '' AND Scope != ''",
            variants: { '1m': { grain: '1m' } },
          },
        },
      },
    };
    expect({
      declared: await check(definition, DECLARED),
      undeclared: await check(definition, UNDECLARED),
    }).toEqual({
      declared: {
        errors: [
          '/resources/by_severity/projection/columns/1: Resource "by_severity": the `table` entry that declares "otel_logs" lists no column "SeverityText". Add the column to the declaration, or read a declared column.',
          '/resources/by_service_1m/rollup/dimensions/2/as/Scope: Resource "by_service_1m": the `table` entry that declares "otel_logs" lists no column "ScopeName". Add the column to the declaration, or read a declared column.',
          '/resources/by_service_1m/rollup/measures/1/as/Errors: Resource "by_service_1m": the `table` entry that declares "otel_logs" lists no column "SeverityNumber". Add the column to the declaration, or read a declared column.',
          '/resources/by_service_1m/rollup/dimensions/0: Resource "by_service_1m": the `table` entry that declares "otel_logs" lists no column "ServiceName". Add the column to the declaration, or read a declared column.',
          '/resources/by_service_1m/rollup/where: Resource "by_service_1m": the `table` entry that declares "otel_logs" lists no column "TraceId". Add the column to the declaration, or read a declared column.',
        ],
      },
      undeclared: { errors: [] },
    });
  });

  it('without a driver, checks a bare name over a declared table unless it is a view scalar', async () => {
    const definition: ResourcesFileDefinition = {
      resources: {
        by_scalar: {
          enabled: true,
          projection: { table: LOGS, order_by: ['Timestamp'], columns: ['PodName', 'ScopeName'] },
        },
        by_pod_1m: {
          enabled: true,
          rollup: {
            from: LOGS,
            dimensions: ['PodName', 'Message', 'ServiceName'],
            measures: ['Requests'],
            variants: { '1m': { grain: '1m' } },
          },
        },
      },
    };
    expect(await check(definition, DECLARED, { checks: false })).toEqual({
      errors: [
        '/resources/by_scalar/projection/columns/1: Resource "by_scalar": the `table` entry that declares "otel_logs" lists no column "ScopeName". Add the column to the declaration, or read a declared column.',
        '/resources/by_pod_1m/rollup/dimensions/2: Resource "by_pod_1m": the `table` entry that declares "otel_logs" lists no column "ServiceName". Add the column to the declaration, or read a declared column.',
      ],
    });
  });
});
