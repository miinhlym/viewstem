import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export class Failure extends Error {
  constructor(code, message, exit = 2) {
    super(message);
    this.exit = exit;
    this.error = { code, message };
  }
}

export function readJSON(path, code = 'UNSUPPORTED_PACKAGE') {
  let raw;
  try { raw = readFileSync(path); }
  catch { throw new Failure(code === 'INVALID_INPUT' ? 'FILE_ERROR' : 'BROKEN_PACKAGE', 'Cannot read JSON file.'); }
  if (code === 'INVALID_INPUT' && !isUtf8(raw)) throw new Failure(code, 'Invalid UTF-8.', 1);
  try { return JSON.parse(raw.toString('utf8')); }
  catch { throw new Failure(code, 'Malformed JSON.', code === 'INVALID_INPUT' ? 1 : 2); }
}

// import.meta.resolve uses the importing module's location. Run this fixed
// expression at the app, including when the skill lives in a different tree.
const resolver = `
  console.log(JSON.stringify(process.argv.slice(1).map(name => {
    try { return { url: import.meta.resolve(name) }; }
    catch (error) { return { code: error.code }; }
  })));
`;

function installed(name, { url, code }, versions) {
  if (code === 'ERR_MODULE_NOT_FOUND') throw new Failure('PACKAGE_MISSING', `Cannot find @viewstem/${name}.`);
  if (code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw new Failure('UNSUPPORTED_PACKAGE', `Missing public export in @viewstem/${name}.`);
  let file;
  try { file = realpathSync(fileURLToPath(url)); }
  catch { throw new Failure('BROKEN_PACKAGE', `Cannot resolve @viewstem/${name} entry.`); }
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    const path = join(dir, 'package.json');
    let manifest;
    try { manifest = JSON.parse(readFileSync(path, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') continue; break; }
    if (manifest?.name !== `@viewstem/${name}` || typeof manifest.version !== 'string' || !manifest.version.trim()) break;
    versions[name] = manifest.version;
    return pathToFileURL(file);
  }
  throw new Failure('BROKEN_PACKAGE', `Invalid @viewstem/${name} manifest.`);
}

export function project(directory, command, ui, versions) {
  let root;
  try {
    root = realpathSync(directory);
    if (!record(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')))) throw Error();
  } catch { throw new Failure('FILE_ERROR', 'Select an app directory containing package.json.'); }
  const specs = {};
  if (command === 'validate') specs.core = '@viewstem/core';
  if (command === 'cel') specs.core = '@viewstem/core/cel-support.json';
  if (command === 'ui' || ui) specs.ui = '@viewstem/ui/support.json';
  const entries = JSON.parse(execFileSync(process.execPath,
    ['--input-type=module', '-e', resolver, ...Object.values(specs)],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const paths = { root };
  Object.keys(specs).forEach((name, index) => { paths[name] = installed(name, entries[index], versions); });
  return paths;
}
