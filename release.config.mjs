// semantic-release configuration.
//
// Every branch publishes to npm and tags the release in git (the tags are how semantic-release computes the next
// version, on main and on the prerelease channels alike). Only a stable release from main becomes a GitHub Release:
// a release candidate on `next` (or a beta on `dev`) is an npm prerelease under its dist-tag and a git tag, nothing
// more, so the Releases page and its watchers see one release per stable version.
import { execFileSync } from 'node:child_process';

const STABLE_BRANCH = 'main';

// Release notes list what a user gets, features first. chore, test, ci, docs and refactor commits stay out: the
// angular preset drops them unless they carry a breaking change.
const GROUP_ORDER = ['Features', 'Bug Fixes', 'Performance Improvements', 'Reverts'];

function groupRank(title) {
  const rank = GROUP_ORDER.indexOf(title);
  return rank === -1 ? GROUP_ORDER.length : rank;
}

/** The branch this run releases from: GitHub Actions' ref on a push, the checked-out branch elsewhere (a local dry run). */
function releaseBranch(env = process.env) {
  const ref = env.GITHUB_REF ?? '';
  if (ref.startsWith('refs/heads/')) {
    return ref.slice('refs/heads/'.length);
  }
  return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim();
}

const githubRelease = [
  '@semantic-release/github',
  { assets: [{ path: 'packages/rigour-cli/dist/cli.js', label: 'Rigour CLI' }] },
];

function releaseConfig(branch) {
  return {
    branches: [
      STABLE_BRANCH,
      { name: 'dev', channel: 'beta', prerelease: 'beta' },
      { name: 'next', channel: 'next', prerelease: 'rc' },
    ],
    plugins: [
      '@semantic-release/commit-analyzer',
      [
        '@semantic-release/release-notes-generator',
        {
          // An issue reference is `#` and a number: `#internal` in prose or `&#64;` in an HTML entity is not one.
          parserOpts: { issuePrefixes: ['(?<!&)#(?=[0-9])'] },
          writerOpts: { commitGroupsSort: (a, b) => groupRank(a.title) - groupRank(b.title) },
        },
      ],
      ['@semantic-release/npm', { npmPublish: false }],
      [
        '@semantic-release/exec',
        {
          prepareCmd: 'node scripts/set-release-version.mjs ${nextRelease.version}',
          publishCmd: 'node scripts/publish-packages.mjs ${nextRelease.channel}',
        },
      ],
      ...(branch === STABLE_BRANCH ? [githubRelease] : []),
    ],
  };
}

export default releaseConfig(releaseBranch());
