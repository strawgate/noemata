import type { ClaudeCodeSettings } from '@noemata/integrations/claude_code/settings.ts';
import type { ProjectIntegrationsConfig } from '@noemata/project-config/integrations/integrations_config.ts';
import { parseIntegrationSettings, type SettingsOwner } from '../../integrations/settings.ts';

/**
 * The project's validated Claude Code settings, or `undefined` when the
 * project does not list the integration. Read by the frame-validation hook.
 */
export function readClaudeCodeSettings(
  integrations: ProjectIntegrationsConfig | undefined,
  claudeCode: SettingsOwner,
): ClaudeCodeSettings | undefined {
  const installed = integrations?.installed;
  if (installed?.[claudeCode.id] === undefined) {
    return undefined;
  }
  return parseIntegrationSettings<ClaudeCodeSettings>(claudeCode, installed);
}
