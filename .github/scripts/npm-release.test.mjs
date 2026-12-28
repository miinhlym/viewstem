import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import changelog from '../../.changeset/changelog.mjs';
import { readRegistry, isReleasePullRequest, releaseNotes, releaseTargets, shouldPublish, verifyPublishPrerequisites } from './npm-release.mjs';

const repository = 'miinhlym/viewstem';
const sha = 'tested-merge-commit';

test('dependency changelog groups unique source PRs and falls back to commit links', async t => {
  const token = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'changelog-test-token';
  t.after(() => {
    if (token === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = token;
  });

  const url = `https://github.com/${repository}`;
  const commitInfo = (commit, pull) => ({
    commitUrl: `${url}/commit/${commit}`,
    associatedPullRequests: {
      nodes: pull ? [{ number: pull, url: `${url}/pull/${pull}` }] : [],
    },
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: {
      repo__0: {
        commit__aaaaaaa: commitInfo('aaaaaaa', 17),
        commit__bbbbbbb: commitInfo('bbbbbbb', 10),
        commit__ccccccc: commitInfo('ccccccc', 10),
        commit__ddddddd: commitInfo('ddddddd'),
      },
    },
  }));
  const options = { repo: repository };
  const changesets = ['aaaaaaa', 'bbbbbbb', 'ccccccc', 'ddddddd'].map(commit => ({ commit }));
  assert.equal(await changelog.getDependencyReleaseLine(changesets, [], options), '');
  assert.equal(fetch.mock.callCount(), 0);

  const dependencies = [
    { name: '@viewstem/dom', newVersion: '0.1.1' },
    { name: '@viewstem/core', newVersion: '0.1.1' },
  ];
  assert.equal(await changelog.getDependencyReleaseLine(changesets, dependencies, options), [
    `- Updated dependencies ([#10](${url}/pull/10), [#17](${url}/pull/17), [\`ddddddd\`](${url}/commit/ddddddd))`,
    '  - @viewstem/dom@0.1.1',
    '  - @viewstem/core@0.1.1',
  ].join('\n'));
});

test('only the merged Changesets PR on this commit can publish', () => {
  const release = {
    merged_at: '2026-11-09',
    merge_commit_sha: sha,
    user: { login: 'viewstem-release[bot]' },
    base: { ref: 'main', repo: { full_name: repository } },
    head: { ref: 'changeset-release/main', repo: { full_name: repository } },
  };
  assert.ok(isReleasePullRequest(release, repository, sha, 'main'));
  assert.ok(isReleasePullRequest({ ...release, base: { ...release.base, ref: 'trunk' },
    head: { ...release.head, ref: 'changeset-release/trunk' } }, repository, sha, 'trunk'));
  for (const override of [
    { merged_at: null },
    { merge_commit_sha: 'different-commit' },
    { user: { login: 'contributor' } },
    { user: { login: 'github-actions[bot]' } },
    { base: { ...release.base, ref: 'another-branch' } },
    { head: { ...release.head, ref: 'ordinary-pr' } },
    { head: { ...release.head, repo: { full_name: 'fork/viewstem' } } },
  ]) assert.ok(!isReleasePullRequest({ ...release, ...override }, repository, sha, 'main'));
});

test('selects only bumped packages in dependency order', () => {
  const before = { core: '0.1.0', dom: '0.1.0', svelte: '0.2.0', ui: '0.3.0', react: '0.0.0' };
  const uiOnly = { ...before, 'ui': '0.3.1' };
  const all = { core: '0.1.1', dom: '0.1.1', svelte: '0.2.1', ui: '0.3.1', react: '0.1.0' };
  const targets = after => releaseTargets((directory, previous) => ({
    name: `@viewstem/${directory}`, version: (previous ? before : after)[directory],
  }));
  assert.deepEqual(targets(uiOnly), [{ directory: 'ui', name: '@viewstem/ui', version: '0.3.1' }]);
  assert.deepEqual(targets(all).map(({ name, version }) => `${name}@${version}`),
    ['@viewstem/core@0.1.1', '@viewstem/dom@0.1.1', '@viewstem/svelte@0.2.1', '@viewstem/ui@0.3.1', '@viewstem/react@0.1.0']);
  assert.deepEqual(targets(before), []);
  assert.throws(() => targets({ ...before, core: '0.0.9' }), /Invalid version bump/);
});

test('release notes preserve the Markdown of the matching changelog entry', () => {
  const target = { name: '@viewstem/ui', version: '0.1.1' };
  const entry = [
    '### Patch Changes',
    '',
    `- Keep DataTable rows and focus. ([#10](https://github.com/${repository}/pull/10))`,
    '',
    '```markdown',
    '## 0.1.0',
    '  ```',
    '',
    '- Updated dependencies',
    '  - @viewstem/dom@0.1.1',
  ];
  const history = ['# @viewstem/ui', '', '## 0.1.10', '', 'A newer patch.', '', '## 0.1.1', '',
    ...entry, '', '## 0.1.0', '', 'Initial release.'].join('\r\n');
  assert.equal(releaseNotes(history, target), entry.join('\n'));
});

test('release notes stop at the next version after an indented code fence in a change', async () => {
  const target = { name: '@viewstem/ui', version: '0.1.2' };
  const config = JSON.parse(await readFile(new URL('../../.changeset/config.json', import.meta.url), 'utf8'));
  const change = await changelog.getReleaseLine({
    summary: 'Document the migration.\n\n```markdown\n## 0.1.0\n  ```',
  }, 'patch', config.changelog[1]);
  const entry = `### Patch Changes\n\n${change.trim()}`;
  const history = `# @viewstem/ui\n\n## 0.1.2\n\n${entry}\n\n## 0.1.1\n\n- Previous release.\n`;
  assert.equal(releaseNotes(history, target), entry);
});

test('release notes preserve dependency-only entries and reject missing or empty entries', () => {
  const target = { name: '@viewstem/svelte', version: '0.1.1' };
  const entry = '### Patch Changes\n\n- Updated dependencies\n  - @viewstem/core@0.1.1';
  assert.equal(releaseNotes(`# @viewstem/svelte\n\n## 0.1.1\n\n${entry}\n`, target), entry);
  for (const history of ['## 0.1.10\n\nNewer patch.', '## 0.1.1\n\n## 0.1.0\n\nInitial release.']) {
    assert.throws(() => releaseNotes(history, target), /Missing changelog entry for @viewstem\/svelte@0\.1\.1/);
  }
});

test('a retry skips matching tarballs and rejects collisions or stale publication', () => {
  const target = { name: '@viewstem/core', version: '0.1.1' };
  const integrity = 'sha512-example';
  const registry = (latest, versions = {}) => ({ 'dist-tags': { latest }, versions });
  assert.equal(shouldPublish(target, registry('0.1.0'), integrity), true);
  const published = { '0.1.1': { dist: { integrity } } };
  assert.equal(shouldPublish(target, registry('0.1.1', published), integrity), false);
  assert.throws(() => shouldPublish(target, registry('0.1.1', published), 'different'), /different tarball/);
  assert.throws(() => shouldPublish(target, registry('0.1.2'), integrity), /Refusing to move.*back/);
});

const directories = ['core', 'dom', 'svelte', 'ui', 'react'];
const manifests = version => Object.fromEntries(directories.map(directory => [directory, {
  name: `@viewstem/${directory}`, version,
  dependencies: directory === 'core' ? {} : {
    '@viewstem/core': version,
    ...(directory === 'dom' ? {} : { '@viewstem/dom': version }),
  },
}]));
const registryVersions = versions => ({
  'dist-tags': { latest: versions.at(-1) },
  versions: Object.fromEntries(versions.map(version => [version, { dist: { integrity: 'matching' } }])),
});
const fixtures = (previous, current, registry) => ({
  targets: releaseTargets((directory, before) => (before ? previous : current)[directory] ?? null),
  readManifest: (directory, before) => (before ? previous : current)[directory] ?? null,
  readMetadata: async name => registry[name],
});

test('a partial batch A blocks batch B until A is retried with matching tarballs', async () => {
  const original = manifests('0.1.0');
  const batchA = manifests('0.1.1');
  const batchB = { ...batchA, ui: { ...batchA.ui, version: '0.1.2' } };
  const registry = Object.fromEntries(directories.map(directory => [
    `@viewstem/${directory}`, registryVersions(directory === 'core' ? ['0.1.0', '0.1.1'] : ['0.1.0']),
  ]));
  const next = fixtures(batchA, batchB, registry);
  await assert.rejects(verifyPublishPrerequisites(next.targets, next.readManifest, next.readMetadata),
    /Previous release @viewstem\/dom@0\.1\.1 is missing/);
  const retry = fixtures(original, batchA, registry);
  const metadata = await verifyPublishPrerequisites(retry.targets, retry.readManifest, retry.readMetadata);
  assert.equal(shouldPublish(retry.targets[0], metadata.get('@viewstem/core'), 'matching'), false);
  for (const target of retry.targets.slice(1)) {
    assert.equal(shouldPublish(target, metadata.get(target.name), 'matching'), true);
    registry[target.name] = registryVersions(['0.1.0', '0.1.1']);
  }
  await verifyPublishPrerequisites(next.targets, next.readManifest, next.readMetadata);
  assert.equal(shouldPublish(next.targets[0], registry['@viewstem/ui'], 'matching'), true);
});

test('every previous main package must exist even when it is unchanged in the new batch', async () => {
  const previous = manifests('0.1.0');
  const current = { ...previous, core: { ...previous.core, version: '0.1.1' } };
  const registry = Object.fromEntries(directories.map(directory => [
    `@viewstem/${directory}`, registryVersions(directory === 'ui' ? [] : ['0.1.0']),
  ]));
  const fixture = fixtures(previous, current, registry);
  await assert.rejects(verifyPublishPrerequisites(fixture.targets, fixture.readManifest, fixture.readMetadata),
    /Previous release @viewstem\/ui@0\.1\.0 is missing/);
});

test('internal dependencies must be public or precede their dependent in the batch', async () => {
  const previous = manifests('0.1.0');
  const current = manifests('0.1.1');
  const registry = Object.fromEntries(directories.map(directory => [
    `@viewstem/${directory}`, registryVersions(['0.1.0']),
  ]));
  const fixture = fixtures(previous, current, registry);
  await verifyPublishPrerequisites(fixture.targets, fixture.readManifest, fixture.readMetadata);
  await assert.rejects(verifyPublishPrerequisites(fixture.targets.toReversed(), fixture.readManifest, fixture.readMetadata),
    /requires @viewstem\/core@0\.1\.1 on npm or earlier/);
  await assert.rejects(verifyPublishPrerequisites(fixture.targets.slice(2), fixture.readManifest, fixture.readMetadata),
    /requires @viewstem\/core@0\.1\.1 on npm or earlier/);
  registry['@viewstem/core'] = registryVersions(['0.1.0', '0.1.1']);
  registry['@viewstem/dom'] = registryVersions(['0.1.0', '0.1.1']);
  await verifyPublishPrerequisites(fixture.targets.slice(2), fixture.readManifest, fixture.readMetadata);
  current.ui.dependencies['@viewstem/core'] = '^0.1.1';
  await assert.rejects(verifyPublishPrerequisites(fixture.targets, fixture.readManifest, fixture.readMetadata),
    /must pin @viewstem\/core to an exact stable version/);
});

test('a release requires a previous manifest for every published package', async () => {
  const previous = manifests('0.1.0');
  delete previous.dom;
  const current = manifests('0.1.0');
  const readManifest = (directory, before) => (before ? previous : current)[directory];
  assert.throws(() => releaseTargets(readManifest), /Missing previous manifest for @viewstem\/dom/);
  await assert.rejects(verifyPublishPrerequisites([], readManifest, async () => registryVersions(['0.1.0'])),
    /Missing previous manifest for @viewstem\/dom/);
});

test('CI tests automation on Node 24 and calls the release workflow only from default branch pushes', async () => {
  const ci = await readFile(new URL('../workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /^name: CI\n/);
  assert.match(ci, /group:.*github\.event_name.*github\.event\.pull_request\.number \|\| github\.sha/);
  assert.match(ci, /needs: \[compatibility, ui\]/);
  assert.match(ci, /- name: Test release and deployment automation\n\s+if: matrix\.node == '24\.1\.0'\n\s+run: npm run test:ci/);
  assert.equal(ci.match(/npm run test:ci/g)?.length, 1);
  const releasePlanCondition = ci.split('CHECK_RELEASE_PLAN:')[1].split('\n    steps:')[0];
  assert.match(releasePlanCondition, /github\.event\.pull_request\.head\.ref == format\('changeset-release\/\{0\}', github\.event\.repository\.default_branch\)/);
  assert.doesNotMatch(releasePlanCondition, /user\.login/);
  const compatibility = ci.slice(ci.indexOf('\n  compatibility:'), ci.indexOf('\n  ui:'));
  assert.match(compatibility, /permissions:\n\s+contents: read\n\s+pull-requests: read/);
  assert.match(compatibility, /BEFORE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}\n\s+RELEASE_PR_AUTHOR: \$\{\{ github\.event\.pull_request\.user\.login \}\}\n\s+GITHUB_TOKEN: \$\{\{ github\.token \}\}\n\s+run: node \.github\/scripts\/npm-release\.mjs verify-plan/);
  assert.match(ci, /workflow_dispatch' && 'Manual CI complete' \|\| 'CI complete'/);
  const caller = ci.slice(ci.indexOf('\n  release:'));
  assert.match(caller, /needs: complete\n\s+if: github\.event_name == 'push' && github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/);
  assert.match(caller, /pull-requests: read/);
  assert.doesNotMatch(caller, /pull-requests: write/);
  assert.match(caller, /uses: \.\/\.github\/workflows\/npm-release\.yml/);
  assert.match(caller, /CLOUDFLARE_PRODUCTION_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_PRODUCTION_API_TOKEN \}\}/);
  assert.match(caller, /RELEASE_APP_PRIVATE_KEY: \$\{\{ secrets\.RELEASE_APP_PRIVATE_KEY \}\}/);
});

test('shared conformance runs once after the existing build on Node 24 with bounded failure evidence', async () => {
  const ci = await readFile(new URL('../workflows/ci.yml', import.meta.url), 'utf8');
  const compatibility = ci.split('\n  compatibility:')[1].split('\n  ui:')[0];
  assert.match(compatibility, /timeout-minutes: 10/);
  assert.match(compatibility, /node: \['22\.23\.4', '24\.1\.0'\]/);
  assert.match(compatibility, /CONFORMANCE_REPORT: \$\{\{ runner\.temp \}\}\/viewstem-conformance\/report\.json/);
  const steps = compatibility.split(/(?=^      - )/m);
  for (const name of ['Set up Dart for the experimental value runner',
    'Restore locked Dart dependencies', 'Run shared conformance once',
    'Preserve conformance failure summary', 'Upload conformance failure evidence']) {
    const step = steps.find(step => step.startsWith(`      - name: ${name}\n`));
    assert.ok(step, `Missing step: ${name}`);
    assert.match(step, /if: .*matrix\.node == '24\.1\.0'/);
  }
  assert.ok(compatibility.indexOf('Build all packages once') < compatibility.indexOf('Set up Dart'));
  assert.equal(ci.match(/npm run test:conformance/g)?.length, 1);
  assert.match(compatibility, /dart-lang\/setup-dart@cee4e449d4fea02e63936d7de06aebedcd436e91/);
  assert.match(compatibility, /sdk: '3\.13\.5'/);
  assert.match(steps.find(step => step.includes('name: Restore locked Dart dependencies\n')),
    /working-directory: conformance\/runners\/dart-values\n/);
  assert.match(compatibility, /dart pub get --enforce-lockfile/);
  assert.match(compatibility, /Dart SDK cache hit: \$\{\{ steps\.dart\.outputs\.cache-hit \}\}/);
  assert.match(steps.find(step => step.includes('name: Run shared conformance once\n')), /timeout-minutes: 2/);
  assert.match(steps.find(step => step.includes('name: Preserve conformance failure summary\n')),
    /if: failure\(\).*steps\.dart\.outcome != 'skipped'[\s\S]*if ! test -s .*report\.json.*[\s\S]*failure\.txt/);
  assert.match(compatibility, /uses: actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9/);
  assert.match(compatibility, /retention-days: 3\n\s+if-no-files-found: error/);
  assert.doesNotMatch(ci.split('\n  ui:')[1], /test:conformance|setup-dart/);
});

test('release PR creation uses the App and production docs depend on publishing', async () => {
  const release = await readFile(new URL('../workflows/npm-release.yml', import.meta.url), 'utf8');
  assert.match(release, /^name: Release npm packages\n/);
  const namedSecret = /secrets:\n\s+CLOUDFLARE_PRODUCTION_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_PRODUCTION_API_TOKEN \}\}/;
  assert.match(release, /workflow_call:\n\s+secrets:\n\s+CLOUDFLARE_PRODUCTION_API_TOKEN:\n\s+required: true/);
  const docs = release.slice(release.indexOf('\n  docs:'));
  assert.match(docs, /needs: \[plan, publish\]\n\s+if: needs\.plan\.outputs\.targets != '\[\]'/);
  assert.match(docs, /uses: \.\/\.github\/workflows\/docs-deploy\.yml/);
  assert.match(docs, namedSecret);
  assert.match(release, /changeset status --output.*\n.*\.type != "none"/);
  const version = release.slice(release.indexOf('\n  version:'), release.indexOf('\n  publish:'));
  assert.match(version, /environment:\n\s+name: release-pr\n\s+deployment: false/);
  assert.match(version, /uses: actions\/create-github-app-token@[a-f0-9]{40}/);
  assert.match(version, /run: test "\$APP_SLUG" = viewstem-release/);
  assert.match(version, /github-token: \$\{\{ steps\.release-app\.outputs\.token \}\}/);
  assert.doesNotMatch(release.slice(release.indexOf('\n  publish:')), /RELEASE_APP_PRIVATE_KEY/);
  assert.match(release, /BEFORE_SHA: \$\{\{ github\.event\.before \}\}\n\s+GITHUB_TOKEN: \$\{\{ github\.token \}\}\n\s+run: node \.github\/scripts\/npm-release\.mjs verify-plan/);
  const publish = release.slice(release.indexOf('\n  publish:'), release.indexOf('\n  tag:'));
  assert.match(publish, /group: npm-publish\n\s+queue: max/);
  assert.match(publish, /fetch-depth: 0/);
  assert.match(publish, /BEFORE_SHA: \$\{\{ github\.event\.before \}\}/);
});

test('only initial React publication accepts an absent npm record and reuses the lookup', async () => {
  const previous = manifests('0.1.0');
  previous.react.version = '0.0.0';
  const current = manifests('0.1.0');
  const { targets, readManifest } = fixtures(previous, current, {});
  let reads = 0;
  const verify = status => verifyPublishPrerequisites(targets, readManifest, name =>
    name !== '@viewstem/react' ? registryVersions(['0.1.0']) : readRegistry(name, async () => {
      reads++;
      return new Response(null, { status });
    }));
  const metadata = await verify(404);
  assert.equal(reads, 1);
  assert.ok(shouldPublish(targets[0], metadata.get('@viewstem/react'), 'new'));
  await assert.rejects(verify(500), /HTTP 500/);
  await assert.rejects(verify(403), /HTTP 403/);
  await assert.rejects(verifyPublishPrerequisites(targets, readManifest, name =>
    readRegistry(name, async () => new Response(null, { status: 404 }))), /core is missing/);
  const published = await verifyPublishPrerequisites(targets, readManifest, () => registryVersions(['0.1.0']));
  assert.equal(shouldPublish(targets[0], published.get('@viewstem/react'), 'matching'), false);
});

test('only the first React release can advance from the sole npm staging placeholder', () => {
  const target = { name: '@viewstem/react', version: '0.1.0' };
  const staged = registryVersions(['0.0.0-stage']);
  assert.equal(shouldPublish(target, staged, 'new'), true);
  assert.throws(() => shouldPublish({ ...target, name: '@viewstem/core' }, staged, 'new'));
  assert.throws(() => shouldPublish({ ...target, version: '0.1.1' }, staged, 'new'));
  assert.throws(() => shouldPublish(target, registryVersions(['0.2.0', '0.0.0-stage']), 'new'));
  assert.throws(() => shouldPublish(target, registryVersions(['0.0.0-beta']), 'new'));
  assert.throws(() => shouldPublish(target, registryVersions(['0.1.0', '0.0.0-stage']), 'new'), /different tarball/);
});
