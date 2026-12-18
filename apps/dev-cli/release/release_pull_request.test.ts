import { describe, expect, it } from 'vitest';
import { releasePullRequestBody } from './release_pull_request.mts';

describe('releasePullRequestBody', () => {
  it('lists the versions and the changelog entries of each package', () => {
    const changelogs: Record<string, string> = {
      noemata: '# noemata\n\n## 0.2.1\n\n### Patch Changes\n\n- abc1234: A fix.\n\n## 0.2.0\n',
      '@noemata/demo': '# @noemata/demo\n\n## 0.2.0\n',
    };
    expect(
      releasePullRequestBody({
        base: 'release/0.2',
        releases: [
          { name: 'noemata', type: 'patch', oldVersion: '0.2.0', newVersion: '0.2.1' },
          { name: '@noemata/demo', type: 'patch', oldVersion: '0.2.0', newVersion: '0.2.1' },
        ],
        changelogOf: (name) => changelogs[name]!,
      }),
    ).toBe(
      [
        '`pnpm release:prepare` versioned the pending changesets on `release/0.2`.',
        '',
        '| Package | From | To |',
        '| --- | --- | --- |',
        '| `noemata` | 0.2.0 | 0.2.1 |',
        '| `@noemata/demo` | 0.2.0 | 0.2.1 |',
        '',
        'After the merge, `pnpm release:publish --base release/0.2` publishes the packages and pushes the release commit and tags. A release of the latest minor release also deploys the website.',
        '',
        '## noemata 0.2.1',
        '',
        '### Patch Changes',
        '',
        '- abc1234: A fix.',
      ].join('\n'),
    );
  });
});
