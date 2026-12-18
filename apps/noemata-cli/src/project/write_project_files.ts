import * as clack from '@clack/prompts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { resolveProjectIntegrations } from '../init/integration_contributions.ts';
import { writeServiceConfigs } from '../services/write_service_configs.ts';
import { redactionUnenforceableWarning } from '../services/collector/redaction_warning.ts';
import { writeProjectSettingsFile } from './deployment/project_deployment_settings.ts';
import { getProjectPaths } from './project_paths.ts';
import { stampAuthoredSchemas } from './schema/stamp_authored_schemas.ts';

/**
 * Write the files the services read from `noemata.json`: the service configs,
 * `.settings.json`, the JSON Schemas under `.data/schemas/`, the Noemata
 * entries in `.gitignore`,
 * and a `$schema` key in each authored file under `@frames/` that has none.
 * Reads `noemata.json` and never writes it.
 *
 * Integration content is installed by `installIntegrations`, and `.env` by
 * `prepareProjectEnv`.
 *
 * Assumes the caller has opened a clack block; logs into it rather than framing
 * its own.
 */
export async function writeProjectFiles(project: Project): Promise<void> {
  const paths = getProjectPaths(project);

  await writeServiceConfigs(project);

  // Config the collector config cannot make true. Said once, right where the
  // collector config was (or was not) written.
  const { enabled } = await resolveProjectIntegrations(project);
  await writeProjectSettingsFile(project, enabled);
  for (const integration of enabled) {
    const unenforceable = redactionUnenforceableWarning(project.config, integration);
    if (unenforceable) {
      clack.log.warn(unenforceable);
    }
  }

  const stamped = await stampAuthoredSchemas(paths);
  if (stamped.length > 0) {
    clack.log.info(
      `Added $schema to ${stamped.length} file${stamped.length === 1 ? '' : 's'} under @frames/.`,
    );
  }
}
