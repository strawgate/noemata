import { RuntimeConfigError } from '@noemata/project-config/runtime_config_errors.ts';
import { compareVersions } from '../clickhouse/version_compare.ts';

/** Enables the collector feature required by a `profiles` pipeline. */
export const PROFILES_FEATURE_GATE = '--feature-gates=+service.profilesSupport';

/** The first collector version whose ClickHouse exporter writes `otel_profiles`. */
const MIN_PROFILES_COLLECTOR_VERSION = '0.156.0';

/**
 * Throws a {@link RuntimeConfigError} when `version`, the collector version of
 * a project that collects profiles, is older than the first version that
 * exports them. `latest` passes because it names no concrete version;
 * `buildCollectorStart` checks the version that it resolves to.
 */
export function assertCollectorExportsProfiles(version: string): void {
  if (version !== 'latest' && compareVersions(version, MIN_PROFILES_COLLECTOR_VERSION) < 0) {
    throw new RuntimeConfigError(
      'collect.collector.binary.version',
      `Collector ${version} cannot export profiles to ClickHouse. ` +
        `Set \`version\` to ${MIN_PROFILES_COLLECTOR_VERSION} or later, or remove \`collect.signals.profiles\`.`,
    );
  }
}
