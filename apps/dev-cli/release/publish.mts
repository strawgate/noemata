import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { changelogSection } from './changelog_section.mts';
import { preparePublicCommit } from './public_commit.mts';
import { PUBLISHABLE, type PublishablePackage } from './publishable_packages.mts';
import { compareVersions } from './release_branches.mts';
import { releaseTitle } from './release_bumps.mts';
import { ReleaseError } from './release_errors.mts';
import { capture, run, succeeds } from './release_exec.mts';
import { fetchReleaseRefs, latestBranch, supportedBranches } from './release_state.mts';
import { RELEASE_BRANCH } from './snapshot_version.mts';

/**
 * Publishes the release at `origin/<base>` after its release pull request is
 * merged.
 *
 * The script creates a release commit in a clone of the public repository,
 * then packs packages whose versions are not on npm. Packing `noemata` signs
 * and notarizes the tray app. After confirmation, it uploads packages to the
 * `latest` dist-tag in dependency order. It pushes the release commit to `main`
 * and package tags to the public repository, then pushes the tags to the
 * development repository. A minor release also creates a
 * `release/<major>.<minor>` branch in the development repository. The script
 * deploys the website to both Cloudflare Pages projects and creates the
 * `noemata` GitHub Release from its changelog.
 *
 * A patch release of the earlier supported minor release, such as 0.2.3 after
 * 0.3.0, uploads packages to the `release-<major>.<minor>` dist-tag and pushes
 * the release commit to `release/<major>.<minor>` in the public repository.
 * The script does not deploy the website. Its GitHub Release is not marked as
 * the latest release.
 *
 * The script builds every package before uploading because npm versions cannot
 * be replaced. It pushes the public commit after the uploads. Completed steps
 * are skipped on a rerun. The clone and tarballs remain under the system
 * temporary directory, in a directory named for the release commit, until the
 * release completes.
 *
 * Run the command in a terminal so npm can prompt for approval for each
 * package. It requires `npm login`, GitHub CLI and Wrangler access, and the
 * tray signing variables (`apps/tray/README.md`).
 *
 * Usage: `pnpm release:publish [--base <branch>] [--dry-run] [--yes]`.
 * `--dry-run` creates the clone commit, packs packages, runs `pnpm publish
 * --dry-run`, and builds the website without uploading, pushing, or deploying.
 * A later run reuses its tarballs. `--yes` skips the upload confirmation.
 */
const PUBLIC_REPOSITORY = 'noematahq/noemata';
const WEBSITE = '@noemata/website';
const WEBSITE_DEPLOYS = ['deploy:public', 'deploy:preview'];
const SIGNING_VARIABLES = ['NOEMATA_TRAY_SIGNING_IDENTITY', 'NOEMATA_TRAY_NOTARY_PROFILE'];
/** Maximum wait for npm to serve an uploaded version. */
const VISIBILITY_TIMEOUT_MS = 20 * 60_000;
const VISIBILITY_POLL_MS = 30_000;

const rootDir = path.resolve(import.meta.dirname, '../../..');
const here = { cwd: rootDir };
/** Runs npm outside the repository so it does not read the repository's workspaces. */
const outside = { cwd: os.tmpdir() };

interface ReleasedPackage extends PublishablePackage {
  version: string;
  /** The tag Changesets gives a package version, such as `noemata@0.2.1`. */
  tag: string;
}

function say(message: string): void {
  process.stdout.write(`\n${message}\n`);
}

/** Whether npm serves `name@version`. */
function isPublished({ name, version }: ReleasedPackage): boolean {
  const result = spawnSync('npm', ['view', `${name}@${version}`, 'version', '--json'], {
    ...outside,
    encoding: 'utf8',
  });
  // npm exits zero and prints nothing for an unknown version of a known package.
  if (result.status === 0) {
    return result.stdout.trim() !== '';
  }
  if (`${result.stdout}${result.stderr}`.includes('E404')) {
    return false;
  }
  throw new ReleaseError(`npm could not look up ${name}@${version}:\n${result.stderr}`);
}

/** Returns the tag names advertised by `origin` in the repository at `cwd`. */
function remoteTags(cwd: string): Set<string> {
  return new Set(
    capture('git', ['ls-remote', '--tags', '--refs', 'origin'], { cwd })
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.slice(line.indexOf('\t') + 1 + 'refs/tags/'.length)),
  );
}

/**
 * Creates `tag` at `commit` in the repository at `cwd` when needed.
 *
 * @throws {ReleaseError} when the tag exists on another commit.
 */
function ensureTag(cwd: string, tag: string, commit: string): void {
  const ref = `refs/tags/${tag}`;
  if (!succeeds('git', ['rev-parse', '--verify', '--quiet', ref], { cwd })) {
    run('git', ['tag', tag, commit], { cwd });
    return;
  }
  const existing = capture('git', ['rev-parse', `${ref}^{commit}`], { cwd });
  if (existing !== commit) {
    throw new ReleaseError(`The tag ${tag} in ${cwd} is on ${existing}, not on ${commit}.`);
  }
}

/** Packs `released` in the clone and returns the tarball. An existing tarball is reused. */
function pack(released: ReleasedPackage, clone: string, tarballs: string): string {
  const destination = path.join(tarballs, released.name.replace('/', '__'));
  mkdirSync(destination, { recursive: true });
  const packed = () => readdirSync(destination).filter((file) => file.endsWith('.tgz'));
  if (packed().length === 0) {
    run('pnpm', ['--filter', released.name, 'pack', '--pack-destination', destination], {
      cwd: clone,
    });
  }
  const [tarball, ...others] = packed();
  if (tarball === undefined || others.length > 0) {
    throw new ReleaseError(`Expected one tarball of ${released.name} in ${destination}.`);
  }
  return path.join(destination, tarball);
}

/**
 * Returns the latest tag before `noemata.version` for the same minor release,
 * such as `noemata@0.2.1` for version 0.2.2.
 *
 * @throws {ReleaseError} when the public repository has no such tag.
 */
function previousTag(tags: ReadonlySet<string>, noemata: ReleasedPackage): string {
  const [major, minor] = noemata.version.split('.');
  const previous = [...tags]
    .filter((tag) => tag.startsWith(`noemata@${major}.${minor}.`))
    .map((tag) => tag.slice('noemata@'.length))
    .filter((version) => compareVersions(version, noemata.version) < 0)
    .sort(compareVersions)
    .at(-1);
  if (previous === undefined) {
    throw new ReleaseError(`${PUBLIC_REPOSITORY} has no earlier tag of noemata ${major}.${minor}.`);
  }
  return `noemata@${previous}`;
}

async function waitUntilVisible(packages: readonly ReleasedPackage[]): Promise<void> {
  const deadline = Date.now() + VISIBILITY_TIMEOUT_MS;
  let waiting = packages.filter((released) => !isPublished(released));
  while (waiting.length > 0 && Date.now() < deadline) {
    say(`Waiting for npm to serve ${waiting.map(({ tag }) => tag).join(', ')}.`);
    await new Promise((resolve) => setTimeout(resolve, VISIBILITY_POLL_MS));
    waiting = waiting.filter((released) => !isPublished(released));
  }
  if (waiting.length > 0) {
    say(
      `npm does not serve ${waiting.map(({ tag }) => tag).join(', ')} yet. ` +
        'The uploads succeeded; do not publish them again.',
    );
  }
}

async function publish(): Promise<void> {
  const { values } = parseArgs({
    options: {
      base: { type: 'string', default: 'main' },
      'dry-run': { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
    },
  });
  const { base } = values;
  const dryRun = values['dry-run'];
  if (base !== 'main' && !RELEASE_BRANCH.test(base)) {
    throw new ReleaseError(
      `\`${base}\` is not a release base. Use \`main\` or \`release/<major>.<minor>\`.`,
    );
  }
  const development = capture(
    'gh',
    ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'],
    here,
  );
  if (development === PUBLIC_REPOSITORY) {
    throw new ReleaseError(
      `This checkout is a clone of ${PUBLIC_REPOSITORY}. Run the script in the development repository.`,
    );
  }

  fetchReleaseRefs(rootDir);
  if (RELEASE_BRANCH.test(base) && !supportedBranches(rootDir).includes(base)) {
    throw new ReleaseError(`\`${base}\` receives no patches.`);
  }
  /** The `<major>.<minor>` of a patch release of the earlier supported minor release. */
  const earlierMinor =
    RELEASE_BRANCH.test(base) && base !== latestBranch(rootDir)
      ? base.slice('release/'.length)
      : undefined;
  const distTag = earlierMinor === undefined ? 'latest' : `release-${earlierMinor}`;
  const publicBranch = earlierMinor === undefined ? 'main' : base;
  const releaseCommit = capture('git', ['rev-parse', `origin/${base}`], here);
  const at = (file: string) => capture('git', ['show', `${releaseCommit}:${file}`], here);
  const pendingChangesets = capture(
    'git',
    ['ls-tree', '--name-only', releaseCommit, '.changeset/'],
    here,
  )
    .split('\n')
    .filter((file) => file.endsWith('.md') && !file.endsWith('/README.md'));
  if (pendingChangesets.length > 0) {
    throw new ReleaseError(
      `\`origin/${base}\` has ${pendingChangesets.length} pending changesets. ` +
        'Run `pnpm release:prepare` and merge its pull request first.',
    );
  }

  const packages: ReleasedPackage[] = PUBLISHABLE.map((published) => {
    const { version } = JSON.parse(at(published.manifestPath)) as { version: string };
    return { ...published, version, tag: `${published.name}@${version}` };
  });
  const noemata = packages.find(({ name }) => name === 'noemata');
  if (noemata === undefined) {
    throw new ReleaseError('`PUBLISHABLE` does not list noemata.');
  }
  if (RELEASE_BRANCH.test(base) && !noemata.version.startsWith(`${base.split('/')[1]}.`)) {
    throw new ReleaseError(`\`${base}\` holds noemata ${noemata.version}.`);
  }

  const work = path.join(os.tmpdir(), 'noemata-release', releaseCommit.slice(0, 12));
  const clone = path.join(work, 'public');
  const uploadedFile = path.join(work, 'uploaded.json');
  mkdirSync(work, { recursive: true });
  const uploaded = new Set<string>(
    existsSync(uploadedFile) ? (JSON.parse(readFileSync(uploadedFile, 'utf8')) as string[]) : [],
  );
  const unpublished = packages.filter(
    (released) => !uploaded.has(released.tag) && !isPublished(released),
  );

  if (existsSync(clone)) {
    run('git', ['fetch', '--tags', 'origin'], { cwd: clone });
  } else {
    run('gh', ['repo', 'clone', PUBLIC_REPOSITORY, clone], { cwd: work });
  }
  const publicTags = remoteTags(clone);
  const developmentTags = remoteTags(rootDir);
  const missingPublicTags = packages.filter(({ tag }) => !publicTags.has(tag));
  const missingDevelopmentTags = packages.filter(({ tag }) => !developmentTags.has(tag));
  // The public tags are pushed with the commit, so they name the release until then.
  const title = releaseTitle(missingPublicTags.length > 0 ? missingPublicTags : [noemata]);
  /** The `release/<major>.<minor>` branch of a minor release; `undefined` for a patch release. */
  const releaseBranch = /^(\d+\.\d+)\.0$/.exec(noemata.version)?.[1];
  say(
    `Release ${title} from ${releaseCommit.slice(0, 12)} (origin/${base}).\n` +
      packages
        .map(
          (released) =>
            `  ${released.tag}${unpublished.includes(released) ? '' : ' (already on npm)'}`,
        )
        .join('\n') +
      `\nWorking directory: ${work}`,
  );

  // A dry run packs too, and packing noemata signs and notarizes the tray app.
  const missing = unpublished.includes(noemata)
    ? SIGNING_VARIABLES.filter((name) => !process.env[name])
    : [];
  if (missing.length > 0) {
    throw new ReleaseError(
      `Set ${missing.join(' and ')} to sign the tray app (apps/tray/README.md).`,
    );
  }
  if (!dryRun && unpublished.length > 0 && !succeeds('npm', ['whoami'], outside)) {
    throw new ReleaseError('npm has no login. Run `npm login` first.');
  }

  const publicCommit = preparePublicCommit({
    clone,
    source: rootDir,
    releaseCommit,
    branch: publicBranch,
    fallbackParent:
      earlierMinor === undefined ? 'origin/main' : `refs/tags/${previousTag(publicTags, noemata)}`,
    message: `Release ${title}`,
  });
  say(
    publicCommit.pushed
      ? `${PUBLIC_REPOSITORY} already has the release tree at ${publicCommit.commit.slice(0, 12)}.`
      : `The release commit in the clone of ${PUBLIC_REPOSITORY} is ${publicCommit.commit.slice(0, 12)}.`,
  );

  run('pnpm', ['install', '--frozen-lockfile'], { cwd: clone });
  const tarballs = new Map(
    unpublished.map((released) => [released, pack(released, clone, path.join(work, 'tarballs'))]),
  );

  if (dryRun) {
    for (const [released, tarball] of tarballs) {
      run(
        'pnpm',
        [
          'publish',
          tarball,
          '--dry-run',
          '--tag',
          distTag,
          '--access',
          'public',
          '--no-git-checks',
        ],
        { cwd: work },
      );
      say(`Packed ${released.tag}: ${tarball}`);
    }
    if (earlierMinor === undefined) {
      run('pnpm', ['--filter', WEBSITE, 'build'], { cwd: clone });
    }
    say(
      'Dry run complete. A release would:\n' +
        `  upload ${unpublished.map(({ tag }) => tag).join(', ') || 'no package'}\n` +
        `  ${publicCommit.pushed ? 'push no commit' : `push ${publicCommit.commit.slice(0, 12)} to ${publicBranch} of ${PUBLIC_REPOSITORY}`}\n` +
        `  tag ${missingPublicTags.map(({ tag }) => tag).join(', ') || 'nothing'} in ${PUBLIC_REPOSITORY}\n` +
        `  tag ${missingDevelopmentTags.map(({ tag }) => tag).join(', ') || 'nothing'} in ${development}\n` +
        `  upload to the \`${distTag}\` dist-tag\n` +
        (earlierMinor === undefined
          ? `  deploy the website with ${WEBSITE_DEPLOYS.join(' and ')}`
          : '  deploy no website'),
    );
    return;
  }

  if (unpublished.length > 0 && !values.yes) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await terminal.question(
      `\nUpload ${unpublished.map(({ tag }) => tag).join(', ')} to npm? An upload cannot be undone. [y/N] `,
    );
    terminal.close();
    if (answer.trim().toLowerCase() !== 'y') {
      throw new ReleaseError('Stopped before the upload. Nothing was published or pushed.');
    }
  }
  for (const [released, tarball] of tarballs) {
    run('pnpm', ['publish', tarball, '--tag', distTag, '--access', 'public', '--no-git-checks'], {
      cwd: work,
    });
    uploaded.add(released.tag);
    writeFileSync(uploadedFile, JSON.stringify([...uploaded]));
  }

  if (!publicCommit.pushed) {
    const ahead = capture(
      'git',
      ['rev-list', '--parents', `${publicCommit.parent}..${publicCommit.commit}`],
      { cwd: clone },
    );
    if (ahead !== `${publicCommit.commit} ${publicCommit.parent}`) {
      throw new ReleaseError(
        `Refusing to push: ${publicCommit.commit} is not one commit on top of ${publicCommit.parent} in ${PUBLIC_REPOSITORY}.`,
      );
    }
  }
  for (const { tag } of missingPublicTags) {
    ensureTag(clone, tag, publicCommit.commit);
  }
  // `pnpm install` set the clone's hooks to the pre-push gate. The release tree
  // passed that gate in the development repository.
  run(
    'git',
    [
      ...['push', '--no-verify', 'origin'],
      ...(publicCommit.pushed ? [] : [`${publicCommit.commit}:refs/heads/${publicBranch}`]),
      ...missingPublicTags.map(({ tag }) => `refs/tags/${tag}`),
    ],
    { cwd: clone },
  );

  if (missingDevelopmentTags.length > 0) {
    for (const { tag } of missingDevelopmentTags) {
      ensureTag(rootDir, tag, releaseCommit);
    }
    run(
      'git',
      ['push', 'origin', ...missingDevelopmentTags.map(({ tag }) => `refs/tags/${tag}`)],
      here,
    );
  }
  if (releaseBranch !== undefined) {
    const branch = `release/${releaseBranch}`;
    if (!succeeds('gh', ['api', `repos/${development}/git/ref/heads/${branch}`], here)) {
      run(
        'gh',
        [
          ...['api', `repos/${development}/git/refs`],
          ...['--field', `ref=refs/heads/${branch}`, '--field', `sha=${releaseCommit}`],
        ],
        here,
      );
    }
  }

  if (earlierMinor === undefined) {
    for (const deploy of WEBSITE_DEPLOYS) {
      run('pnpm', ['--filter', WEBSITE, deploy], { cwd: clone });
    }
  }

  if (!succeeds('gh', ['release', 'view', noemata.tag, '--repo', PUBLIC_REPOSITORY], here)) {
    const notes = path.join(work, 'release-notes.md');
    writeFileSync(
      notes,
      changelogSection(at('apps/noemata-cli/CHANGELOG.md'), noemata.version) ?? '',
    );
    run(
      'gh',
      [
        ...['release', 'create', noemata.tag, '--repo', PUBLIC_REPOSITORY, '--verify-tag'],
        ...['--title', `noemata ${noemata.version}`, '--notes-file', notes],
        ...(earlierMinor === undefined ? [] : ['--latest=false']),
      ],
      here,
    );
  }

  await waitUntilVisible(packages);
  rmSync(work, { recursive: true, force: true });
  say(
    `Released ${title}.\n` +
      (releaseBranch !== undefined
        ? `- Add \`${noemata.tag}\` to \`sources\` in apps/noemata-cli/src/upgrade/testing/history_rehearsal.ts.\n`
        : earlierMinor === undefined
          ? '- Run `pnpm release:forward-port` and merge its pull request.\n'
          : '') +
      (earlierMinor === undefined
        ? `- Roll the demo out with \`./deploy.sh gke ${noemata.tag}\` in noemata-demo.`
        : `- The demo stays on the latest minor release.`),
  );
}

try {
  await publish();
} catch (error) {
  if (!ReleaseError.is(error)) {
    throw error;
  }
  process.stderr.write(`\n${error.message}\n`);
  process.exitCode = 1;
}
