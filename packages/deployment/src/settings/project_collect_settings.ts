import type { DeploymentCollectSettings } from '@noemata/cwd/deployment/settings';
import {
  collectSchemaOwner,
  collectsProfiles,
  resolveCollectSchema,
  type ProjectCollectConfig,
} from '@noemata/project-config/collect/collect_config.ts';

/**
 * Returns the resolved collect settings recorded in a revision. The result
 * omits `schema.default_retention` when the owner is `collector` or the
 * project config does not set it, and omits `signals` when the project
 * collects no optional signal.
 */
export function projectCollectSettings(
  collect: Pick<ProjectCollectConfig, 'schema' | 'signals'> | undefined,
): DeploymentCollectSettings {
  const schema = resolveCollectSchema(collect);
  const retention = 'noemata' in schema ? schema.noemata.default_retention : undefined;
  return {
    schema: {
      owner: collectSchemaOwner(schema),
      ...(retention === undefined ? {} : { default_retention: retention }),
    },
    ...(collectsProfiles(collect) ? { signals: { profiles: true } } : {}),
  };
}
