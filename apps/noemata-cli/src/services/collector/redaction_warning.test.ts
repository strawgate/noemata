import { beforeAll, describe, expect, it } from 'vitest';
import { loadIntegrations } from '../../integrations/load_integrations.ts';
import type { LoadedIntegration } from '../../integrations/loaded_integration.ts';
import { requireIntegration } from '../../testing/stand_in_integration.ts';
import { redactionUnenforceableWarning } from './redaction_warning.ts';

describe('redactionUnenforceableWarning', () => {
  let claudeCode: LoadedIntegration;
  let codex: LoadedIntegration;

  beforeAll(async () => {
    const integrations = await loadIntegrations();
    claudeCode = requireIntegration(integrations, 'claude_code');
    codex = requireIntegration(integrations, 'codex');
  });

  it('warns when the collector belongs to someone else', () => {
    const warning = redactionUnenforceableWarning(
      {
        integrations: { installed: { claude_code: { redact_content: true } } },
        collect: { collector: { external: { hosts: 'http://localhost:4318' } } },
      },
      claudeCode,
    );
    expect(warning).toContain('external collector');
  });

  it('warns for each integration that asks for redaction', () => {
    const config = {
      integrations: { installed: { claude_code: {}, codex: { redact_content: true } } },
      collect: { collector: { external: { hosts: 'http://localhost:4318' } } },
    };
    expect(redactionUnenforceableWarning(config, codex)).toContain('codex.redact_content');
    expect(redactionUnenforceableWarning(config, claudeCode)).toBeNull();
  });

  it('stays quiet for a collector this project owns', () => {
    expect(
      redactionUnenforceableWarning(
        {
          integrations: { installed: { claude_code: { redact_content: true } } },
          collect: { collector: { binary: {} } },
        },
        claudeCode,
      ),
    ).toBeNull();
  });

  it('stays quiet when redaction was never asked for', () => {
    expect(
      redactionUnenforceableWarning(
        {
          integrations: { installed: { claude_code: {} } },
          collect: { collector: { external: { hosts: 'http://localhost:4318' } } },
        },
        claudeCode,
      ),
    ).toBeNull();
    expect(redactionUnenforceableWarning({}, claudeCode)).toBeNull();
  });
});
