#!/usr/bin/env node
/**
 * Publish @rigour-labs/* workspace packages: each is packed with pnpm, so workspace:* deps are rewritten to real
 * semver ranges in the tarball (npm publish of the folder leaves the workspace: protocol and breaks npx installs), and
 * the tarball is published with npm, which reads the README from it and sends it to the registry (`pnpm publish` sent
 * none, so every package page on npmjs.com said it had no README). Dependencies are published first. A package already
 * published at this version is skipped, so a retry is safe.
 *
 * It does not wait for npm to serve the new versions: npm can take many minutes,
 * and a slow registry must never fail a release that has already happened. The
 * pipeline's "Verify npm release is installable" step does that wait.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishOrder } from './publish-order.mjs';

/**
 * The npm dist-tag a version is published under: `pending` for a stable release (the pipeline moves `latest` to it once
 * the release gates pass), and the release's channel for a prerelease (`next` for a release candidate, `beta` from dev),
 * falling back to the prerelease's own name when semantic-release gives no channel.
 */
export function distTagFor(version, channel) {
  const prerelease = String(version).split('-')[1];
  if (!prerelease) return 'pending';
  const named = String(channel ?? '').trim();
  return named && named !== 'undefined' && named !== 'null' ? named : prerelease.split('.')[0];
}

function isPublished(name, version) {
  try {
    return execFileSync('npm', ['view', `${name}@${version}`, 'version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === version;
  } catch {
    return false;
  }
}

function main() {
  const root = process.cwd();
  const cliPackage = JSON.parse(readFileSync(join(root, 'packages/rigour-cli/package.json'), 'utf8'));
  const distTag = distTagFor(cliPackage.version, process.argv[2]);
  const packagesDir = join(root, 'packages');
  const packages = readdirSync(packagesDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(entry => {
      try {
        return [{ dir: join(packagesDir, entry.name), manifest: JSON.parse(readFileSync(join(packagesDir, entry.name, 'package.json'), 'utf8')) }];
      } catch {
        return [];
      }
    });

  console.log(`Publishing @rigour-labs/* packages with npm dist-tag ${distTag}...`);
  const packed = mkdtempSync(join(tmpdir(), 'rigour-publish-'));
  try {
    for (const { dir, manifest } of publishOrder(packages)) {
      if (isPublished(manifest.name, manifest.version)) {
        console.log(`${manifest.name}@${manifest.version} is already on npm; skipped.`);
        continue;
      }
      const before = new Set(readdirSync(packed));
      execFileSync('pnpm', ['pack', '--pack-destination', packed], { cwd: dir, stdio: 'inherit', env: process.env });
      const tarball = readdirSync(packed).find(file => !before.has(file) && file.endsWith('.tgz'));
      if (!tarball) throw new Error(`pnpm pack wrote no tarball for ${manifest.name}`);
      execFileSync('npm', ['publish', join(packed, tarball), '--access', 'public', '--provenance', '--tag', distTag], { cwd: root, stdio: 'inherit', env: process.env });
    }
  } catch (error) {
    console.error(String(error?.message ?? error));
    process.exit(1);
  } finally {
    rmSync(packed, { recursive: true, force: true });
  }

  console.log('\nPublished @rigour-labs/* packages.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
