import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';

const app = fileURLToPath(new URL('../', import.meta.url));
const dist = path.resolve(process.env.DOCS_DIST || path.join(app, 'dist'));
const content = path.join(app, 'src/content/docs');
const { dependencies } = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
const expectedInstall = `npm install ${['@viewstem/core', '@viewstem/dom', '@viewstem/ui'].map(name => `${name}@${dependencies[name]}`).join(' ')}`;
const text = node => node.nodeName === '#text' ? node.value : (node.childNodes ?? []).map(text).join('');
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
const pages = new Map();
const errors = [];
const inventory = [];
const regions = new Map([['nav', 'navigation'], ['main', 'main'], ['header', 'header'], ['footer', 'footer']]);
const roles = new Map([['button', 'button'], ['summary', 'disclosure'], ['select', 'combobox'], ['textarea', 'textbox']]);
const actionableRoles = new Set(['link', 'button', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem']);
const passiveRoles = new Set(['list', 'listitem', 'presentation', 'none', 'navigation', 'region', 'main', 'search', 'dialog', 'menu', 'tablist', 'tabpanel', 'status', 'alert', 'img', 'heading', 'group', 'separator', 'tooltip', 'progressbar']);
const normalize = value => (value ?? '').replace(/\s+/g, ' ').trim();
const attrsOf = node => Object.fromEntries((node.attrs ?? []).map(({ name, value }) => [name, value]));
const hasClass = (attrs, name) => (attrs.class ?? '').split(/\s+/).includes(name);

// Static identities are deliberately independent of the affordance styles under test.
// Browser observations must use the same tuple and leave ambiguous matches unmatched.
function collectInventory(document, relative) {
  const ids = new Set();
  const links = [];
  let browserInstall;
  const route = `/${relative.replace(/index\.html$/, '')}`;
  const locale = relative.startsWith('ko/') ? 'ko' : 'en';
  const ordinals = new Map();
  let templateIndex = 0;
  function collect(node, context = {}) {
    if (!node.childNodes && !node.tagName) return;
    const attrs = attrsOf(node);
    const sidebar = context.sidebar || attrs.id === 'starlight__sidebar';
    if (!context.template) {
      if (attrs.id) {
        if (ids.has(attrs.id)) errors.push(relative + ': duplicate #' + attrs.id);
        ids.add(attrs.id);
      }
      if (node.tagName === 'a' && attrs.href) links.push({ ...attrs, sidebar });
      if (node.tagName === 'pre' && attrs['aria-labelledby'] === 'site-build-versions') browserInstall = text(node).trim();
    }
    const classes = attrs.class ?? '';
    const owner = attrs['data-demo-target'] !== undefined || attrs['data-example-target'] !== undefined || hasClass(attrs, 'preview-target') || attrs['data-viewstem-ui'] !== undefined ? 'product' : context.owner ?? 'site';
    const editor = context.editor || /(?:^|\s)(?:cm-editor|monaco-editor)(?:\s|$)/.test(classes);
    const hidden = context.hidden || attrs.hidden !== undefined || attrs.inert !== undefined || attrs['aria-hidden'] === 'true';
    const region = attrs.id === 'starlight__sidebar' ? 'sidebar' : regions.get(node.tagName) ?? context.region ?? 'document';
    const explicitRole = (attrs.role ?? '').split(/\s+/)[0];
    let nativeRole = roles.get(node.tagName);
    if (node.tagName === 'a' && 'href' in attrs) nativeRole = 'link';
    if (node.tagName === 'input' && attrs.type !== 'hidden') nativeRole = attrs.type || 'text';
    if (explicitRole === 'separator' && 'tabindex' in attrs) nativeRole = 'separator';
    const candidate = nativeRole || actionableRoles.has(explicitRole) || attrs.onclick !== undefined || attrs.tabindex !== undefined || (explicitRole && !passiveRoles.has(explicitRole));
    if (candidate) {
      const role = explicitRole && !passiveRoles.has(explicitRole) ? explicitRole : nativeRole || 'unknown';
      let excluded = '';
      if (context.template) excluded = 'inert template content';
      else if (hidden) excluded = 'hidden or inert ancestor';
      else if (editor) excluded = 'editor internals';
      else if (!nativeRole && attrs.onclick === undefined) {
        if (explicitRole === 'tabpanel') excluded = 'focusable tab panel';
        else if (node.tagName === 'pre') excluded = 'focusable scrollable code';
        else if (!explicitRole && attrs.tabindex === '-1') excluded = 'programmatic focus target';
      }
      const unknown = role === 'unknown' || (explicitRole && !actionableRoles.has(explicitRole) && !passiveRoles.has(explicitRole));
      const label = normalize(attrs['aria-label'] || attrs.title || attrs.value || text(node));
      const destination = attrs.href ?? attrs.id ?? '';
      const key = JSON.stringify([locale, route, owner, region, role, label, destination, context.template ?? '']);
      const ordinal = (ordinals.get(key) ?? 0) + 1;
      ordinals.set(key, ordinal);
      const locator = attrs.id ? '#' + attrs.id : [region, role, label, destination, ordinal].join(' / ');
      const kind = hasClass(attrs, 'doc-example-action') ? 'example-action' : role === 'link' && region === 'sidebar' ? 'sidebar-link' : role === 'link' && region === 'navigation' ? 'navigation-link' : role;
      inventory.push({
        locale, route, file: relative, owner: editor ? 'editor' : owner, region, role, kind, label, destination, ordinal, locator,
        state: context.template ? 'inert-template' : hidden ? 'hidden' : attrs.disabled !== undefined ? 'disabled' : 'static',
        source: 'static-html', disposition: excluded ? 'excluded' : 'unverified', reason: excluded || 'requires rendered observation',
        template: context.template ?? null,
      });
      if (unknown && !excluded) errors.push(`${relative}: unknown actionable role ${JSON.stringify(role)} at ${locator}`);
    }
    const next = { ...context, sidebar, owner, editor, hidden, region };
    for (const child of node.childNodes ?? []) collect(child, next);
    if (node.tagName === 'template' && node.content) {
      const template = `${context.template ? `${context.template}/` : ''}template[${++templateIndex}]`;
      collect(node.content, { ...next, template });
    }
  }
  collect(document);
  return { ids, links, browserInstall };
}
// Exercise inert duplicates and unknown controls without changing built pages.
collectInventory(parse('<a href="/x">same</a><a href="/x">same</a><template><a id="duplicate" href="/missing">inert</a></template><div role="future-control" tabindex="0"></div>'), 'fixture/index.html');
assert.deepEqual(inventory.filter(row => row.label === 'same').map(row => row.ordinal), [1, 2]);
assert.ok(inventory.some(row => row.state === 'inert-template' && row.reason === 'inert template content'));
assert.ok(errors.some(error => error.includes('future-control')));
inventory.length = 0;
errors.length = 0;
for (const file of walk(dist).filter(file => file.endsWith('.html'))) {
  const document = parse(fs.readFileSync(file, 'utf8'));
  pages.set(file, collectInventory(document, path.relative(dist, file)));
}
let checkedLinks = 0;
let familyPages = 0;
let componentMenus = 0;
for (const [file, { links }] of pages) {
  const relative = path.relative(dist, file);
  const pageUrl = new URL(relative.replace(/index\.html$/, ''), 'https://docs.test/');
  if (/^(ko\/)?docs\//.test(relative) && links.some(a => a.sidebar)) {
    const locale = relative.startsWith('ko/') ? '/ko' : '';
    const prefix = `${locale}/docs/ui/components/`;
    const components = links.filter(a => a.sidebar && a.href.startsWith(prefix) && a.href !== prefix);
    if (components.length !== 66 || new Set(components.map(a => a.href)).size !== 66) errors.push(`${relative}: incomplete UI component sidebar`);
    componentMenus++;
  }
  for (const { href } of links) {
    const url = new URL(href, pageUrl);
    if (url.origin !== pageUrl.origin) continue;
    checkedLinks++;
    let target = path.join(dist, decodeURIComponent(url.pathname));
    if (url.pathname.endsWith('/') || !path.extname(target)) target = path.join(target, 'index.html');
    if (!fs.existsSync(target)) errors.push(`${relative}: missing ${href}`);
    else if (url.hash && pages.has(target) && !pages.get(target).ids.has(decodeURIComponent(url.hash.slice(1)))) errors.push(`${relative}: missing anchor ${href}`);
  }
  if (/^(ko\/)?docs\/ui\/components\/[^/]+\/index\.html$/.test(relative)) {
    familyPages++;
    const current = links.filter(a => a.sidebar && a['aria-current'] === 'page');
    if (current.length !== 1 || current[0].href !== pageUrl.pathname) errors.push(`${relative}: missing or wrong current sidebar entry`);
    for (const rel of ['prev', 'next']) {
      const adjacent = links.filter(a => a.rel === rel);
      if (adjacent.length !== 1 || relative.startsWith('ko/') !== adjacent[0]?.href.startsWith('/ko/')) errors.push(`${relative}: wrong ${rel} locale or count`);
    }
  }
}
for (const locale of ['', 'ko/']) {
  const installation = pages.get(path.join(dist, locale, 'docs/installation/index.html'));
  assert.equal(installation?.browserInstall, expectedInstall, `${locale}installation must show the browser build's npm pins`);
  const reference = pages.get(path.join(dist, locale, 'docs/reference/index.html'));
  assert.ok(reference?.links.some(link => link.sidebar && link.href === `/${locale}docs/dom/`), `${locale}DOM reference must be reachable from the sidebar`);
}
const localizedFiles = prefix => walk(path.join(content, prefix)).filter(file => /\.mdx?$/.test(file)).map(file => path.relative(path.join(content, prefix), file)).sort();
const en = localizedFiles('docs');
assert.deepEqual(en, localizedFiles('ko/docs'), 'English and Korean documentation pages differ');
const inventoryDir = path.resolve(process.env.AFFORDANCE_DIR || (process.env.RUNNER_TEMP ? path.join(process.env.RUNNER_TEMP, 'viewstem-63') : path.join(app, '../../context-archive/issue-63-evidence/candidate')));
// Resolve existing ancestors too, so a symlink cannot redirect evidence into dist.
let ancestor = inventoryDir;
while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
const resolvedDir = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, inventoryDir));
const resolvedDist = fs.realpathSync(dist);
assert.ok(resolvedDir !== resolvedDist && !resolvedDir.startsWith(`${resolvedDist}${path.sep}`), 'Inventory must remain outside dist');
fs.mkdirSync(resolvedDir, { recursive: true });
const inventoryFile = path.join(resolvedDir, 'inventory.jsonl');
assert.ok(!fs.existsSync(inventoryFile) || !fs.lstatSync(inventoryFile).isSymbolicLink(), 'Inventory output must not be a symlink');
fs.writeFileSync(inventoryFile, inventory.map(row => JSON.stringify(row)).join('\n') + '\n');
if (!inventory.some(row => row.disposition === 'unverified')) errors.push('Inventory contains no live actionable roles');
const inventoryCounts = Object.fromEntries([...new Set(inventory.map(row => row.state))].map(state => [state, inventory.filter(row => row.state === state).length]));
const result = { htmlPages: pages.size, localizedPagePairs: en.length, familyPages, componentMenus, checkedLinks, inventory: inventoryCounts, errors };
console.log(JSON.stringify(result, null, 2));
assert.equal(errors.length, 0, 'Documentation integrity checks failed');
