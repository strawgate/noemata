/**
 * Table names written by the demo's ClickHouse exporters. The exporters use
 * `create_schema: false`, so a Noemata deployment publication creates these tables.
 */
export const EXPORTER_TABLES = [
  'otel_logs',
  'otel_traces',
  'otel_metrics_sum',
  'otel_metrics_gauge',
  'otel_metrics_histogram',
  'otel_metrics_exponential_histogram',
  'otel_metrics_summary',
  'otel_profiles',
] as const;
