import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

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
}
