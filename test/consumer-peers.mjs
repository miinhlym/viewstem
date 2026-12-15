import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Only these packages are peers of the two external authors, even when
// the host also packs Svelte. Release candidates use stable x.y.z versions.
const peers = ['@viewstem/core', '@viewstem/dom', '@viewstem/ui'];
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function createViewstemPeerDependencies(packed) {
  return Object.fromEntries(peers.map(name => {
    const matches = packed.filter(pack => pack.name === name);
    assert.equal(matches.length, 1, `Expected one tarball for ${name}`);
    const { version } = matches[0];
    assert.match(version, stableVersion, `Invalid packed version for ${name}`);
    return [name, `^${version}`];
  }));
}

// Resolve from each consumer's own directory without executing browser code.
// The packages expose ESM entry points but do not export package.json.
function resolvePeers(cwd, conditions) {
  const script = 'console.log(JSON.stringify(process.argv.slice(1).map(name => import.meta.resolve(name))))';
  return JSON.parse(execFileSync(process.execPath, [
    ...conditions, '--input-type=module', '-e', script, ...peers,
  ], { cwd, encoding: 'utf8' }));
}

async function packageRoot(url) {
  let root = dirname(await realpath(fileURLToPath(url)));
  while (!existsSync(join(root, 'package.json'))) {
    assert.notEqual(root, dirname(root), `Missing package.json for ${url}`);
    root = dirname(root);
  }
  return root;
}

export async function assertInstalledPeers(directory, author, packed) {
  const manifest = async name => JSON.parse(await readFile(join(directory, 'node_modules', name, 'package.json'), 'utf8'));
  const installed = await manifest(author);
  // Check the installed artifact independently of the manifest generator.
  const versions = new Map(packed.map(({ name, version }) => [name, version]));
  assert.deepEqual(installed.peerDependencies, {
    '@viewstem/core': '^' + versions.get('@viewstem/core'),
    '@viewstem/dom': '^' + versions.get('@viewstem/dom'),
    '@viewstem/ui': '^' + versions.get('@viewstem/ui'),
  }, `Unexpected peers in ${author}`);
  for (const name of peers) {
    const peer = await manifest(name);
    assert.equal(peer.name, name);
    assert.equal(peer.version, versions.get(name), `Unexpected installed version of ${name}`);
  }

  for (const conditions of [[], ['--conditions=browser']]) {
    const hostEntries = resolvePeers(directory, conditions);
    const authorEntries = resolvePeers(join(directory, 'node_modules', author), conditions);
    for (const [index, name] of peers.entries()) {
      const root = await realpath(join(directory, 'node_modules', name));
      assert.equal(await packageRoot(hostEntries[index]), root, `Host did not resolve the packed ${name}`);
      assert.equal(await packageRoot(authorEntries[index]), root, `${author} resolves a different copy of ${name}`);
    }
  }
}
