import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { parseIntegrationSettings, type SettingsOwner } from '../../integrations/settings.ts';

/** The integrations whose `redact_content` setting the collector config enforces. */
const REDACTING_INTEGRATIONS: ReadonlySet<string> = new Set(['claude_code', 'codex']);

/**
 * The one case redaction cannot cover, as a warning line, or `null` when it
 * can. With `collector: external` the project sends to a collector it does not
 * generate the config for, so the redacting transform statements are never
 * written and content flows into whatever that collector exports to. The gates
 * closed in the agent's own configuration still apply at the source, so this is
 * a partial failure and a warning rather than an error.
 */
export function redactionUnenforceableWarning(
  config: Pick<ProjectConfig, 'collect' | 'integrations'>,
  integration: SettingsOwner,
): string | null {
  const installed = config.integrations?.installed;
  const collector = config.collect?.collector;
  if (
    !REDACTING_INTEGRATIONS.has(integration.id) ||
    installed?.[integration.id] === undefined ||
    !parseIntegrationSettings<{ redact_content?: boolean }>(integration, installed)
      .redact_content ||
    !collector ||
    fromExternalVariant(collector).type !== 'external'
  ) {
    return null;
  }
  return (
    `${integration.id}.redact_content is set, but this project uses an external collector. ` +
    'Redaction of transcripts, tool inputs and tool results is enforced by collector ' +
    'config this project does not own, so that content reaches your database unless the ' +
    'collector owning it redacts too. Prompt text in native telemetry is still suppressed at ' +
    'the source.'
  );
}
