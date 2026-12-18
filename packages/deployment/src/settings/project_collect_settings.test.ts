import { expect, it } from 'vitest';
import { projectCollectSettings } from './project_collect_settings.ts';

it('records the owner, noemata when collect.schema is unset, the default retention when set, and profiles when collected', () => {
  expect({
    no_collect: projectCollectSettings(undefined),
    unset: projectCollectSettings({}),
    collector: projectCollectSettings({ schema: { collector: {} } }),
    noemata: projectCollectSettings({ schema: { noemata: {} } }),
    profiles_off: projectCollectSettings({ signals: { profiles: false } }),
    profiles: projectCollectSettings({ schema: { collector: {} }, signals: { profiles: true } }),
    retention: projectCollectSettings({ schema: { noemata: { default_retention: '7d' } } }),
  }).toEqual({
    no_collect: { schema: { owner: 'noemata' } },
    unset: { schema: { owner: 'noemata' } },
    collector: { schema: { owner: 'collector' } },
    noemata: { schema: { owner: 'noemata' } },
    profiles_off: { schema: { owner: 'noemata' } },
    profiles: { schema: { owner: 'collector' }, signals: { profiles: true } },
    retention: { schema: { owner: 'noemata', default_retention: '7d' } },
  });
});
