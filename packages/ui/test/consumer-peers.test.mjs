import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assertInstalledPeers, createViewstemPeerDependencies } from '../../../test/consumer-peers.mjs';

function tarballs(core, dom, ui) {
  return [
    { name: '@viewstem/ui', version: ui },
    { name: '@viewstem/svelte', version: '0.1.0' },
    { name: '@viewstem/core', version: core },
    { name: '@viewstem/dom', version: dom },
  ];
}

for (const [core, dom, ui] of [
  ['0.1.2', '0.1.2', '0.1.2'],
  ['0.2.0', '0.1.3', '0.1.3'],
  ['0.3.0', '0.1.4', '0.1.4'],
  ['0.4.0', '0.2.0', '0.3.0'],
]) test(`external peers follow packed Core ${core}, DOM ${dom} and UI ${ui} by name`, () => {
  assert.deepEqual(createViewstemPeerDependencies(tarballs(core, dom, ui)), {
    '@viewstem/core': '^' + core, '@viewstem/dom': '^' + dom, '@viewstem/ui': '^' + ui,
  });
});

test('missing, duplicate and invalid peer metadata fail before installation', () => {
  const packed = tarballs('0.2.0', '0.1.3', '0.1.3');
  assert.throws(() => createViewstemPeerDependencies(packed.slice(1)), /one tarball for @viewstem\/ui/);
  assert.throws(() => createViewstemPeerDependencies([...packed, packed[0]]), /one tarball for @viewstem\/ui/);
  for (const version of [undefined, null, '', '*', '^0.2.0', '0.2', '01.2.3']) {
    assert.throws(() => createViewstemPeerDependencies(tarballs(version, '0.1.3', '0.1.3')), /Invalid packed version/);
  }
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'viewstem-peer-check-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function install(name, fields, base = directory) {
    const path = join(base, 'node_modules', name);
    await mkdir(path, { recursive: true });
    const exports = { browser: './browser.js', import: './index.js' };
    await writeFile(join(path, 'package.json'), JSON.stringify({ name, exports, ...fields }));
    await writeFile(join(path, 'index.js'), '');
    await writeFile(join(path, 'browser.js'), '');
  }
  const packed = tarballs('0.2.0', '0.1.3', '0.1.3');
  for (const pack of packed) await install(pack.name, pack);
  const check = () => assertInstalledPeers(directory, 'author', packed);
  return { install, check, author: join(directory, 'node_modules', 'author'), packed };
}

test('installed author must declare all peers and use the packed versions', async t => {
  const { install, check } = await fixture(t);
  const peers = { '@viewstem/core': '^0.2.0', '@viewstem/dom': '^0.1.3' };
  await install('author', {});
  await assert.rejects(check(), /Unexpected peers/);
  await install('author', { peerDependencies: peers });
  await assert.rejects(check(), /Unexpected peers/);
  await install('author', { peerDependencies: { ...peers, '@viewstem/ui': '^0.1.3' } });
  await check();
  await install('@viewstem/dom', { version: '0.1.4' });
  await assert.rejects(check(), /Unexpected installed version of @viewstem\/dom/);
});

for (const version of ['0.1.3', '0.1.4']) test(`external author rejects a nested DOM copy at ${version}`, async t => {
  const { install, check, author, packed } = await fixture(t);
  await install('author', { peerDependencies: createViewstemPeerDependencies(packed) });
  await install('@viewstem/dom', { version }, author);
  await assert.rejects(check(), /author resolves a different copy of @viewstem\/dom/);
});
