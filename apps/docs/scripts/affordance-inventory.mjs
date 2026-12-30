import assert from 'node:assert/strict';
import { appendFile, mkdir } from 'node:fs/promises';

const actionable = new Set(['link', 'button', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem']);
const passive = new Set(['application', 'list', 'listbox', 'listitem', 'presentation', 'none', 'navigation', 'region', 'main', 'search', 'dialog', 'menu', 'tablist', 'tabpanel', 'status', 'alert', 'img', 'heading', 'group', 'separator', 'tooltip', 'progressbar']);

export function classify(tag, attrs, context = {}) {
  const explicit = (attrs.role || '').split(/\s+/)[0];
  let native = ({ button: 'button', summary: 'disclosure', select: 'combobox', textarea: 'textbox' })[tag];
  if (tag === 'a' && 'href' in attrs) native = 'link';
  if (tag === 'input' && attrs.type !== 'hidden') native = attrs.type || 'text';
  if (explicit === 'separator' && 'tabindex' in attrs) native = 'separator';
  const candidate = native || actionable.has(explicit) || 'onclick' in attrs || 'tabindex' in attrs || (explicit && !passive.has(explicit));
  if (!candidate) return null;
  const role = explicit && !passive.has(explicit) ? explicit : native || 'unknown';
  let excluded = '';
  if (context.template) excluded = 'inert template content';
  else if (context.hidden) excluded = 'hidden or inert ancestor';
  else if (context.editor) excluded = 'editor internals';
  else if (!native && !('onclick' in attrs) && (!explicit || passive.has(explicit))) {
    if (attrs['data-slot'] === 'scroll-area-viewport') excluded = 'focusable scroll viewport';
    else if (tag === 'span' && !explicit && attrs['data-vs-ui-owner'] === 'viewstem-ui' &&
      'data-trigger-proxy' in attrs && attrs['data-trigger-id'] && attrs['aria-hidden'] === 'true') {
      excluded = 'navigation menu focus proxy';
    } else if (explicit === 'tabpanel') excluded = 'focusable tab panel';
    else if (tag === 'pre') excluded = 'focusable scrollable code';
    else if (attrs.tabindex === '-1') excluded = 'programmatic focus target';
  }
  return { role, excluded, unknown: role === 'unknown' || !!(explicit && !actionable.has(explicit) && !passive.has(explicit)) };
}

const pageNodes = new WeakMap();

export async function observe(page, state, { record = true, required = [] } = {}) {
  const { documentId, raw, samples } = await page.evaluate(selectors => {
    const ids = window.__affordanceNodeIds ||= new WeakMap();
    const documentId = window.__affordanceDocumentId ||= Math.random().toString(36);
    const raw = [...document.querySelectorAll('a[href],button,summary,input,select,textarea,[role],[onclick],[tabindex]')].map(el => {
      if (!ids.has(el)) ids.set(el, window.__affordanceNextId = (window.__affordanceNextId || 0) + 1);
      const attrs = Object.fromEntries([...el.attributes].map(a => [a.name, a.value]));
      const editor = !!el.closest('.cm-editor,.monaco-editor');
      const hidden = !!el.closest('[inert]');
      const owner = editor ? 'editor' : el.closest('[data-demo-target],[data-example-target],.preview-target,[data-viewstem-ui]') ? 'product' : 'site';
      const landmark = el.closest('#starlight__sidebar,nav,main,header,footer');
      const region = el.closest('.integration-actions') ? 'integration' : el.closest('footer nav') ? 'footer-navigation'
        : landmark?.id === 'starlight__sidebar' ? 'sidebar' : landmark?.localName === 'nav' ? 'navigation' : landmark?.localName ?? 'document';
      const css = getComputedStyle(el);
      return { id: ids.get(el), tag: el.localName, attrs, editor, hidden, owner, region,
        label: (attrs['aria-label'] || attrs.title || attrs.value || el.textContent || '').trim().replace(/\s+/g, ' '),
        destination: attrs.href ?? attrs.id ?? '', visible: el.checkVisibility(),
        route: location.pathname, locale: document.documentElement.lang.split('-')[0], width: innerWidth,
        theme: document.documentElement.dataset.theme, decoration: css.textDecoration, weight: css.fontWeight,
        selected: el.hasAttribute('data-selected') || el.getAttribute('aria-selected') === 'true', disabled: el.matches(':disabled,[aria-disabled=true]') };
    });
    const samples = selectors.map(selector => [...document.querySelectorAll(selector)]
      .filter(el => !el.closest('[inert]') && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map(el => ({ id: ids.get(el), text: el.innerText.trim() })));
    return { documentId, raw, samples };
  }, required);
  const ordinals = new Map();
  const candidates = [];
  for (const item of raw) {
    const result = classify(item.tag, item.attrs, item);
    if (!result) continue;
    const key = JSON.stringify([item.route, item.owner, item.region, result.role, item.label, item.destination]);
    const ordinal = (ordinals.get(key) ?? 0) + 1;
    ordinals.set(key, ordinal);
    if (!item.visible || result.excluded) continue;
    assert(!result.unknown, `${item.route} ${state}: unknown actionable role ${JSON.stringify(result.role)} at ${item.tag} id=${JSON.stringify(item.attrs.id)} label=${JSON.stringify(item.label)} tabindex=${JSON.stringify(item.attrs.tabindex)}`);
    candidates.push({ item, key, ordinal, role: result.role });
  }
  let snapshot = pageNodes.get(page);
  if (!snapshot || snapshot.documentId !== documentId) {
    snapshot = { documentId, nodes: new Map(), required: new Map() };
    pageNodes.set(page, snapshot);
  }
  const previous = snapshot.nodes;
  const rows = candidates.map(({ item, key, ordinal, role }) => {
    const old = previous.get(key);
    const ambiguous = old?.ambiguous ?? (ordinals.get(key) > 1 ? 'repeated identity'
      : old && old.id !== item.id ? 'remounted identity' : undefined);
    previous.set(key, { id: item.id, ambiguous });
    const { route, locale, owner, region, label, destination, width, theme, decoration, weight, selected, disabled } = item;
    return { route, locale, owner, region, role, label, destination, ordinal, state, source: 'rendered', width, theme, decoration, weight, selected, disabled, ...(ambiguous && { ambiguous }) };
  });
  // Inventory ordinals span broad landmarks. Only the named slot owns this
  // assertion and its replacement history, even when another section links here.
  // A native anchor can lose its accessible link role. Match the same live
  // nodes by identity, so another link to the same destination cannot mask it.
  const linkIds = required.length ? await page.getByRole('link').evaluateAll(links =>
    links.map(link => window.__affordanceNodeIds.get(link))) : [];
  for (const [index, selector] of required.entries()) {
    const matches = samples[index];
    const prior = snapshot.required.get(selector);
    const first = matches[0];
    const unique = matches.length === 1 && (prior === undefined || prior === first.id);
    snapshot.required.set(selector, unique ? first.id : null);
    const context = page.url() + ' ' + state;
    assert(unique, context + ' missing or ambiguous sample ' + selector + ' count=' + matches.length);
    const match = candidates.find(({ item }) => item.id === first.id);
    assert(match?.item.owner === 'site' && match.role === 'link' && linkIds.includes(first.id) && first.text,
      context + ' expected a site link with visible text ' + selector);
  }
  const evidence = process.env.AFFORDANCE_DIR;
  if (record && evidence) {
    await mkdir(evidence, { recursive: true });
    await appendFile(evidence + '/observed-' + (new URL(page.url()).pathname.startsWith('/ko/') ? 'ko' : 'en') + '.jsonl', rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  }
  return rows;
}
