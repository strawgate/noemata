import { changelogSection } from './changelog_section.mts';
import type { PackageRelease } from './release_bumps.mts';

/** The command that publishes a release prepared on `base`. */
export function publishCommand(base: string): string {
  return `pnpm release:publish${base === 'main' ? '' : ` --base ${base}`}`;
}

/**
 * Returns a release pull request description with each published package's
 * version change and changelog entries.
 */
export function releasePullRequestBody(options: {
  base: string;
  /** The releases of published packages. */
  releases: readonly PackageRelease[];
  /** Reads the `CHANGELOG.md` of a published package after `changeset version`. */
  changelogOf(name: string): string;
}): string {
  const { base, releases, changelogOf } = options;
  return [
    `\`pnpm release:prepare\` versioned the pending changesets on \`${base}\`.`,
    [
      '| Package | From | To |',
      '| --- | --- | --- |',
      ...releases.map(
        ({ name, oldVersion, newVersion }) => `| \`${name}\` | ${oldVersion} | ${newVersion} |`,
      ),
    ].join('\n'),
    `After the merge, \`${publishCommand(base)}\` publishes the packages and pushes the release commit and tags. A release of the latest minor release also deploys the website.`,
    ...releases.flatMap(({ name, newVersion }) => {
      const section = changelogSection(changelogOf(name), newVersion);
      return section === undefined ? [] : [`## ${name} ${newVersion}\n\n${section}`];
    }),
  ].join('\n\n');
}
