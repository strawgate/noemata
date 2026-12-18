import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type {
  DetectionAppears,
  DetectionThreshold,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import type { Played } from './detection_scenario.ts';
import { playOccurrences } from './detection_scenario.ts';

let ctx: FramesIntegrationContext;

beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});

afterAll(async () => {
  await ctx?.dispose();
});

const DETECTION: DetectionThreshold = {
  from: 'traces',
  group_by: 'ServiceName',
  value: 'count()',
  alert: { levels: { info: { below: 3 } } },
  recommend: {
    title: { literal: 'Consolidate the service' },
    name: 'Service consolidation',
    body: { sql: "concat('Consolidate ', ServiceName, '.')" },
    attributes: { estimated_savings: { sql: '3 - value' }, savings_unit: { literal: 'cores' } },
  },
  attributes: {
    'subject.type': { literal: 'service' },
    'subject.service.name': { sql: 'ServiceName' },
  },
};

const APPEARS_DETECTION: DetectionAppears = {
  from: 'traces',
  group_by: 'ServiceName',
  // One seed query; the default seeds in 672 batches.
  initialization: { batch: false },
  alert: { levels: { info: "ServiceName = 'cart'" } },
  recommend: { title: { literal: 'Review' }, body: { literal: 'Review the new service.' } },
};

function play(counts: readonly number[]): Promise<Played> {
  return playOccurrences({
    ctx,
    name: 'recommendation',
    execute: { threshold: DETECTION },
    script: counts,
    spans: (count, window) =>
      Array.from({ length: count }, (_, at) => ({
        service: 'checkout',
        name: `op-${at}`,
        kind: 'server' as const,
        startMs: Date.parse(window.from) + 1000 * (at + 1),
        durationMs: 5,
        status: 'ok' as const,
      })),
  });
}

describe('recommendation detection on chDB', () => {
  it.for([false, true])(
    'omits unavailable grouped advice on missing-data recovery (body override: %s)',
    async (overrideBody) => {
      const played = await playOccurrences({
        ctx,
        name: 'grouped-action',
        execute: {
          threshold: {
            from: 'traces',
            group_by: 'ServiceName',
            value: 'count()',
            alert: {
              levels: { info: { above: 0 } },
              no_data: 'resolve',
              emit: {
                log: { ...(overrideBody && { body: { literal: 'Review this service.' } }) },
              },
            },
            recommend: {
              title: { literal: 'Review' },
              body: { sql: 'max(SpanName)' },
            },
          },
        },
        script: [['Upgrade to v1'], ['Upgrade to v2'], []],
        spans: (actions, window) =>
          actions.map((name) => ({
            service: 'checkout',
            name,
            kind: 'server' as const,
            startMs: Date.parse(window.from) + 1000,
            durationMs: 5,
            status: 'ok' as const,
          })),
      });
      expect(
        played.records.map((records) =>
          records.map((record) => ({
            kind: record.attributes['noemata.alert.transition'],
            action: record.attributes['noemata.recommendation.body'],
            body: record.body,
          })),
        ),
      ).toEqual([
        [
          {
            kind: 'fired',
            action: 'Upgrade to v1',
            body: overrideBody ? 'Review this service.' : expect.stringContaining('fired at info'),
          },
        ],
        [],
        [
          {
            kind: 'resolved',
            action: undefined,
            body: overrideBody
              ? 'Review this service.'
              : expect.stringContaining('resolved from info'),
          },
        ],
      ]);
    },
  );

  it('caps open recommendations using the shipped installation recommendation limit', async () => {
    const detectors = JSON.parse(
      readFileSync(
        new URL(
          '../../../../../packages/integrations/claude_code/frames/detectors.workflows.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      workflows: {
        context_overhead: { execute: { threshold: { alert: { limit: number } } } };
      };
    };
    const played = await playOccurrences({
      ctx,
      name: 'recommendation-cap',
      execute: {
        threshold: {
          from: 'traces',
          group_by: 'ServiceName',
          value: 'count()',
          alert: {
            levels: { info: { below: 3 } },
            limit: detectors.workflows.context_overhead.execute.threshold.alert.limit,
          },
          recommend: { title: { literal: 'Review' }, body: { literal: 'Review this instance.' } },
        },
      },
      script: [1, 1, 4],
      spans: (count, window) =>
        Array.from({ length: 21 }, (_, index) =>
          Array.from({ length: count }, (_, at) => ({
            service: `instance-${String(index).padStart(2, '0')}`,
            name: `op-${at}`,
            kind: 'server' as const,
            startMs: Date.parse(window.from) + 1000 + at,
            durationMs: 5,
            status: 'ok' as const,
          })),
        ).flat(),
    });
    const instances = Array.from(
      { length: 20 },
      (_, index) => `instance-${String(index).padStart(2, '0')}`,
    );
    expect(
      played.records.map((records) =>
        records
          .map((record) => [
            record.eventName,
            record.attributes['noemata.alert.transition'],
            record.attributes['noemata.detection.group.ServiceName'],
          ])
          .sort((a, b) => String(a[2]).localeCompare(String(b[2]))),
      ),
    ).toEqual([
      instances.map((instance) => ['noemata.detection.threshold', 'fired', instance]),
      [],
      instances.map((instance) => ['noemata.detection.threshold', 'resolved', instance]),
    ]);
  });

  it('opens, stays open without another record, and resolves with recommendation attributes', async () => {
    const played = await play([1, 2, 4]);
    const recommendations = played.records.map((records) =>
      records.filter((record) => record.attributes['noemata.recommendation.name'] !== undefined),
    );

    expect(recommendations[0]).toHaveLength(1);
    expect(recommendations[0]![0]).toMatchObject({
      severity: 'info',
      attributes: {
        'noemata.alert.transition': 'fired',
        'noemata.recommendation.name': 'Service consolidation',
        'noemata.recommendation.title': 'Consolidate the service',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.detection.group.ServiceName': 'checkout',
        'noemata.threshold.value': 1,
        'noemata.recommendation.body': 'Consolidate checkout.',
        estimated_savings: 2,
        savings_unit: 'cores',
        'noemata.alert.condition.below': 3,
        'subject.type': 'service',
        'subject.service.name': 'checkout',
      },
    });
    expect(recommendations[0]![0]!.eventId).toEqual(expect.any(String));
    expect(recommendations[1]).toEqual([]);
    expect(recommendations[2]).toHaveLength(1);
    expect(recommendations[2]![0]).toMatchObject({
      severity: 'info',
      attributes: {
        'noemata.alert.transition': 'resolved',
        'noemata.recommendation.name': 'Service consolidation',
        'noemata.alert.fired_at': recommendations[0]![0]!.attributes['noemata.alert.fired_at'],
      },
    });
    expect(
      recommendations
        .flat()
        .every((record) => record.attributes['noemata.alert.transition'] !== undefined),
    ).toBe(true);

    const replayed = await play([1]);
    expect(
      replayed.records[0]!.find(
        (record) => record.attributes['noemata.recommendation.name'] !== undefined,
      )!.eventId,
    ).toBe(recommendations[0]![0]!.eventId);
  });

  it('enriches a one-shot appearance without manufacturing a recovery', async () => {
    const played = await playOccurrences({
      ctx,
      name: 'appearance-recommendation',
      execute: { appears: APPEARS_DETECTION },
      script: [['checkout'], ['checkout', 'cart'], ['checkout', 'cart']],
      spans: (services, window) =>
        services.map((service, at) => ({
          service,
          name: 'op',
          kind: 'server' as const,
          startMs: Date.parse(window.from) + 1000 * (at + 1),
          durationMs: 5,
          status: 'ok' as const,
        })),
    });

    expect(
      played.records.map((records) =>
        records.map((record) => [record.eventName, record.attributes['noemata.alert.transition']]),
      ),
    ).toEqual([[], [['noemata.detection.appears', 'fired']], []]);
  });
});
