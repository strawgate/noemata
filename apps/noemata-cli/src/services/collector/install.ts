import fsp from 'node:fs/promises';
import path from 'node:path';
import * as clack from '@clack/prompts';
import {
  downloadTarballBinary,
  ensureSymlink,
  fetchTextIfFound,
  fileExists,
  parseChecksumFile,
  resolveLatestGitHubTag,
} from '../binary_install.ts';
import { MissingChecksumError } from '../binary_install_errors.ts';
import { NOEMATA_BIN_DIR } from '../process/bin_dir.ts';
import { ServiceUnsupportedError } from '../service_start.ts';
import { readVersionsLock, satisfies, updateVersionsLock } from '../version_lock.ts';

const RELEASE_URL =
  'https://github.com/open-telemetry/opentelemetry-collector-releases/releases/download';
const RELEASE_REPO = 'open-telemetry/opentelemetry-collector-releases';
/** The file in which older releases (such as v0.155.0) list the SHA-256 of every `otelcol-contrib` archive. */
const CHECKSUMS_FILE = 'opentelemetry-collector-releases_otelcol-contrib_checksums.txt';

export interface InstalledCollector {
  /** Absolute path of the `otelcol-contrib` symlink to the installed version. */
  binary: string;
  /** The concrete version that {@link binary} points at, never `latest`. */
  version: string;
}

/**
 * Installs `otelcol-contrib` at {@link version} when it is missing, and
 * returns its path and concrete version. `latest` reuses the version in the
 * project's lock file when that binary is present. Per-version binaries live at
 * `~/.noemata/bin/otelcol-contrib-<v>` so older versions stay
 * available for quick swaps; the active version is symlinked at
 * `~/.noemata/bin/otelcol-contrib`. `latest` resolves via the GitHub
 * `releases/latest` endpoint.
 */
export async function ensureCollectorInstalled(
  version: string,
  lockFile: string,
): Promise<InstalledCollector> {
  const activeBin = path.join(NOEMATA_BIN_DIR, 'otelcol-contrib');
  const lock = await readVersionsLock(lockFile);

  // Lock hit: skip the GitHub `releases/latest` round-trip and any
  // re-download — the version on disk is canonical for this project.
  if (satisfies(version, lock['otelcol-contrib'])) {
    const locked = lock['otelcol-contrib']!;
    const cached = path.join(NOEMATA_BIN_DIR, `otelcol-contrib-${locked}`);
    if (await fileExists(cached)) {
      await ensureSymlink(cached, activeBin);
      return { binary: activeBin, version: locked };
    }
  }

  const resolved = version === 'latest' ? await resolveLatestVersion() : version;
  const versionedBin = path.join(NOEMATA_BIN_DIR, `otelcol-contrib-${resolved}`);

  if (await fileExists(versionedBin)) {
    await ensureSymlink(versionedBin, activeBin);
    await updateVersionsLock(lockFile, { 'otelcol-contrib': resolved });
    return { binary: activeBin, version: resolved };
  }

  await fsp.mkdir(NOEMATA_BIN_DIR, { recursive: true });

  const spinner = clack.spinner();
  spinner.start(`Installing otelcol-contrib ${resolved} (download from GitHub releases, ~25MB)…`);
  try {
    await downloadAndExtract(resolved, versionedBin);
    await ensureSymlink(versionedBin, activeBin);
    spinner.stop(`otelcol-contrib ${resolved} installed.`);
  } catch (err) {
    spinner.stop(`otelcol-contrib install failed.`);
    throw err;
  }

  await updateVersionsLock(lockFile, { 'otelcol-contrib': resolved });
  return { binary: activeBin, version: resolved };
}

async function resolveLatestVersion(): Promise<string> {
  return (await resolveLatestGitHubTag(RELEASE_REPO)).replace(/^v/, '');
}

async function downloadAndExtract(version: string, destBinary: string): Promise<void> {
  const { os: targetOS, arch } = detectPlatform();
  const filename = `otelcol-contrib_${version}_${targetOS}_${arch}.tar.gz`;
  const sha256 = await publishedChecksum(version, filename);
  await downloadTarballBinary({
    url: `${RELEASE_URL}/v${version}/${filename}`,
    member: 'otelcol-contrib',
    destBinary,
    sha256,
  });
}

/**
 * The SHA-256 that release `v<version>` publishes for `filename`. Newer
 * releases (such as v0.160.0) publish `<filename>.sha256` per archive, and
 * older ones list every archive in {@link CHECKSUMS_FILE}. Throws
 * `MissingChecksumError` when the release has neither, as v0.150.0 does.
 */
async function publishedChecksum(version: string, filename: string): Promise<string> {
  const urls = [
    `${RELEASE_URL}/v${version}/${filename}.sha256`,
    `${RELEASE_URL}/v${version}/${CHECKSUMS_FILE}`,
  ];
  const [perFile, aggregate] = await Promise.all(urls.map(fetchTextIfFound));
  const contents = perFile ?? aggregate;
  if (contents === null) {
    throw new MissingChecksumError(filename, urls);
  }
  return parseChecksumFile(contents, filename);
}

function detectPlatform(): { os: 'darwin' | 'linux'; arch: 'amd64' | 'arm64' } {
  let targetOS: 'darwin' | 'linux';
  switch (process.platform) {
    case 'darwin':
      targetOS = 'darwin';
      break;
    case 'linux':
      targetOS = 'linux';
      break;
    default:
      throw new ServiceUnsupportedError(
        `Auto-install of otelcol-contrib is not supported on ${process.platform}.`,
      );
  }

  let arch: 'amd64' | 'arm64';
  switch (process.arch) {
    case 'arm64':
      arch = 'arm64';
      break;
    case 'x64':
      arch = 'amd64';
      break;
    default:
      throw new ServiceUnsupportedError(
        `Auto-install of otelcol-contrib is not supported on ${process.arch}.`,
      );
  }

  return { os: targetOS, arch };
}
