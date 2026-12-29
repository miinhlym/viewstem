import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { observe } from './affordance-inventory.mjs';

const origin = process.env.DOCS_ORIGIN ?? 'http://localhost:4321';
const evidence = process.env.AFFORDANCE_DIR;
const indexes = ['reference', 'dsl', 'ui/components', 'core/types', 'ui'];
const prose = '.sl-markdown-content';
const pathOf = page => new URL(page.url()).pathname;

// Select by content structure, independently of the styles being verified.
export async function checkLinks(page, selector, minimum = 1) {
  const problems = await page.locator(selector).evaluateAll((links, minimum) => {
    const failures = [];
    // Computed colors can be rgba, oklch or color(). Let Chromium resolve alpha.
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const alpha = new Map();
    function painted(color) {
      if (!alpha.has(color)) {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        alpha.set(color, ctx.getImageData(0, 0, 1, 1).data[3]);
      }
      return alpha.get(color) > 0;
    }
    const visible = links.filter(link => link.getClientRects().length);
    if (visible.length < minimum) failures.push('expected at least ' + minimum + ', got ' + visible.length);
    for (const link of visible) {
      const css = getComputedStyle(link);
      if (!css.textDecorationLine.includes('underline') || css.textDecorationThickness === '0px'
        || !painted(css.textDecorationColor) || !link.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
        failures.push(link.textContent.trim() + ' ' + link.getAttribute('href') + ' ' + css.textDecoration);
      }
    }
    return failures;
  }, minimum);
  assert(!problems.length, pathOf(page) + ' ' + selector + ': ' + problems.slice(0, 3).join(', '));
}

async function checkPlainCode(page, selector) {
  const plain = await page.locator(selector).evaluateAll(nodes => {
    const samples = nodes.filter(el => el.checkVisibility());
    return samples.length > 0 && samples.every(el => !getComputedStyle(el).textDecorationLine.includes('underline'));
  });
  assert(plain, pathOf(page) + ' missing or marked plain code: ' + selector);
}

async function checkReading(page, slug) {
  if (slug === 'ui') {
    await checkLinks(page, prose + ' li a[href]');
    for (const target of ['guides/mount-in-browser/', 'components/']) {
      await checkLinks(page, prose + ' li a[href="' + target + '"]');
    }
    await checkPlainCode(page, prose + ' p > code');
    await checkLinks(page, prose + ' p a:has(code)');
  } else {
    await checkLinks(page, prose + ' td a[href]');
  }
  await checkLinks(page, prose + ' p a[href]');
  const plain = await page.locator(prose + ' p, ' + prose + ' p > code').evaluateAll(nodes =>
    nodes.every(node => !getComputedStyle(node).textDecorationLine.includes('underline')));
  assert(plain, pathOf(page) + ' plain prose or code has a link cue');
}

async function capture(browser, locale, theme, mobile) {
  const prefix = locale === 'ko' ? '/ko' : '';
  const width = mobile ? 390 : 1440;
  const context = await browser.newContext({ viewport: { width, height: 850 }, colorScheme: theme,
    hasTouch: mobile, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  try {
    for (const slug of indexes) {
      await page.goto(origin + prefix + '/docs/' + slug + '/');
      await page.evaluate(() => document.fonts.ready);
      const id = [locale, theme, width, slug.replace('/', '-')].join('-');
      if (evidence) await page.screenshot({ path: evidence + '/' + id + '.png' });
      await observe(page, slug);
      try {
        await checkReading(page, slug);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'page overflow');
      }
      catch (error) { errors.push(id + ' ' + error.message); }
    }
    if (!errors.length) {
      await checkNavigation(page, mobile);
      await checkSite(page, prefix);
      await controls(page, prefix);
    }
  } finally { await context.close(); }
  return errors;
}

async function handoff() {
  const browser = await chromium.launch();
  try {
    if (evidence) await mkdir(evidence, { recursive: true });
    const failures = [];
    for (const locale of ['en', 'ko']) for (const theme of ['light', 'dark']) {
      const results = await Promise.all([false, true].map(mobile => capture(browser, locale, theme, mobile)));
      failures.push(...results.flat());
    }
    if (failures.length) throw new Error(failures.join('\n'));
  } finally { await browser.close(); }
}

async function checkHeader(page, section) {
  assert(await page.locator('.masthead-links').isVisible(), pathOf(page) + ' missing desktop header');
  const links = page.locator('.masthead-links a:visible');
  const marked = await links.evaluateAll(items => items.filter(item =>
    getComputedStyle(item).textDecorationLine.includes('underline')).map(item => item.pathname));
  assert.deepEqual(marked, [section], pathOf(page) + ' current header item');
}

async function checkActions(page, actions, minimum) {
  const failures = await actions.evaluateAll(links => {
    const height = parseFloat(getComputedStyle(document.documentElement).fontSize) *
      (matchMedia('(pointer: coarse)').matches ? 2.75 : 2);
    return links.filter(a => !getComputedStyle(a, '::after').content.includes('→')
      || a.getBoundingClientRect().height + .5 < height).map(a => a.href);
  });
  assert(await actions.count() >= minimum, pathOf(page) + ' missing example actions');
  assert.deepEqual(failures, [], pathOf(page) + ' missing arrow or short hit area');
}

async function checkSearch(page) {
  await page.waitForFunction(() => !document.querySelector('astro-island[client="load"][ssr]'));
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog');
  const input = dialog.getByRole('combobox');
  await input.fill('State');
  const options = dialog.locator('[data-slot="command-item"]');
  await options.first().waitFor();
  const selected = dialog.locator('[data-slot="command-item"][data-selected]');
  await observe(page, 'search results');
  const seen = new Set();
  for (let i = 0; i <= await options.count(); i++) {
    await input.press('ArrowDown');
    await selected.waitFor();
    const kind = await selected.evaluate(el => {
      const rows = [...el.closest('[role="dialog"]').querySelectorAll('[data-slot="command-item"]')];
      const marked = rows.filter(row => getComputedStyle(row).boxShadow.includes('inset'));
      if (marked.length !== 1 || marked[0] !== el) return 'unmarked';
      return !el.hasAttribute('href') ? 'more' : el.hash ? 'section' : 'page';
    });
    assert.notEqual(kind, 'unmarked', pathOf(page) + ' search selection ' + i);
    seen.add(kind);
    if (seen.size === 3 && kind !== 'more') break;
  }
  assert.deepEqual(seen, new Set(['more', 'page', 'section']), pathOf(page) + ' search result types');
  const href = await selected.getAttribute('href');
  await input.press('Enter');
  await page.waitForURL(new URL(href, origin).href);
}

export async function checkSite(page, prefix) {
  await page.goto(origin + prefix + '/');
  await observe(page, 'home');
  for (const target of ['quickstart', 'reference']) {
    await checkLinks(page, '.integration-actions a[href="' + prefix + '/docs/' + target + '/"]');
  }
  await checkLinks(page, 'main a[href="' + prefix + '/examples/"]');
  for (const path of ['', '/blob/main/CONTRIBUTING.md', '/blob/main/LICENSE']) {
    await checkLinks(page, 'footer nav a[href="https://github.com/miinhlym/viewstem' + path + '"]');
  }
  assert(await page.locator('.guide-link svg').first().isVisible(), 'guide arrow');
  for (const slug of indexes) {
    if (slug === 'dsl') continue; // Already visited in the schema suite.
    await page.goto(origin + prefix + '/docs/' + slug + '/');
    await checkReading(page, slug);
    await observe(page, slug);
  }
  await checkDesktopHeader(page, prefix + '/docs/');
  await checkFocus(page);
  await checkSearch(page);
  await checkTouch(page.context().browser(), prefix);
}

async function checkFocus(page) {
  const link = page.locator(prose + ' li a').first();
  await link.blur();
  const resting = await link.evaluate(el => getComputedStyle(el).outline);
  await link.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert(await link.evaluate((el, resting) => {
    const style = getComputedStyle(el);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.fillStyle = style.outlineColor;
    ctx.fillRect(0, 0, 1, 1);
    return el.matches(':focus-visible') && style.outline !== resting &&
      parseFloat(style.outlineWidth) > 0 && ctx.getImageData(0, 0, 1, 1).data[3] > 0;
  }, resting), pathOf(page) + ' missing visible keyboard focus');
}

export async function checkSchemaIndex(page) {
  await checkReading(page, 'dsl');
  const resourceRows = page.getByRole('row').filter({ has: page.locator('a[href$="-json-schema"]') });
  const actions = resourceRows.getByRole('link', { name: /^(Open example|예제 열기)$/ });
  await checkActions(page, actions, 1);
}

async function checkDesktopHeader(page, section) {
  const viewport = page.viewportSize();
  if (viewport.width <= 608) await page.setViewportSize({ ...viewport, width: 1440 });
  await checkHeader(page, section);
  if (viewport.width <= 608) await page.setViewportSize(viewport);
}

export async function checkExample(page, prefix) {
  await checkDesktopHeader(page, prefix + '/examples/');
}

async function checkJumps(page) {
  for (const id of ['example-result', 'example-code']) {
    const selector = 'a[href="#' + id + '"]';
    await checkLinks(page, selector);
    await page.locator(selector).tap();
    await page.waitForURL('**/#' + id);
    assert(await page.locator('#' + id).isVisible());
  }
}

export async function checkDemo(page) {
  await checkLinks(page, '.usage-intro a');
  await checkLinks(page, '.usage-guide');
  const demo = page.locator('[data-component-demo]').first();
  await demo.locator('[data-demo-tab="json"]').click();
  await demo.locator('[data-demo-tab="json"][aria-selected="true"]').waitFor();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const tabCues = await demo.getByRole('tab').evaluateAll(async tabs => {
    await Promise.all(tabs.flatMap(tab => tab.getAnimations().map(animation => animation.finished)));
    return tabs.map(tab => [tab.getAttribute('aria-selected'), getComputedStyle(tab).boxShadow]);
  });
  assert(tabCues.some(([selected, shadow]) => selected === 'true' && shadow !== 'none') &&
    tabCues.some(([selected, shadow]) => selected === 'false' && shadow === 'none'),
    page.url() + ' active tab must have a distinct shadow');
  await observe(page, 'JSON panel');
  await demo.locator('[data-demo-copy]').click();
  await demo.locator('[data-copy-status]').filter({ hasText: /copied|복사했습니다/ }).waitFor();
  await demo.locator('[data-demo-tab="preview"]').click();
}

async function checkTouch(browser, prefix) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'dark' });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(origin + prefix + '/docs/dsl/queries/');
    const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: prefix ? 'QueryUse' : 'Query use', exact: true }) });
    const names = prefix ? ['참조형', '입력이 있는 인라인', '실행 조건'] : ['Reference', 'Inline with inputs', 'Execution gate'];
    const actions = names.map(name => row.getByRole('link', { name, exact: true }));
    for (const action of actions) await checkActions(page, action, 1);
    await page.getByRole('button', { name: prefix ? '문서 메뉴' : 'Docs menu', exact: true }).tap();
    const sheet = page.getByRole('dialog');
    await sheet.locator('[aria-current="page"]').waitFor();
    await observe(page, 'mobile navigation');
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    await actions[1].tap();
    await page.waitForURL('**/examples/query-inputs/');
    await page.goto(origin + prefix + '/examples/set-state/');
    await checkJumps(page);
  } finally { await context.close(); }
}

// Compare the very same mounted control with the prose rule on and off.
export async function checkIsolation(control) {
  const result = await control.evaluate(el => {
    const read = () => {
      const css = getComputedStyle(el);
      return [css.textDecoration, css.outline, css.color, css.width, css.height];
    };
    const rules = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
      .filter(rule => rule.selectorText?.includes('.sl-markdown-content a[href]'));
    if (!rules.length) throw Error(location.pathname + ' missing prose rule');
    const initial = read();
    const selectors = rules.map(rule => rule.selectorText);
    try {
      for (const rule of rules) rule.selectorText = ':not(*)';
      return { initial, disabled: read() };
    } finally { rules.forEach((rule, i) => rule.selectorText = selectors[i]); }
  });
  assert.deepEqual(result.initial, result.disabled, control.page().url() + ' product style leak ' + control);
}

async function checkNavigation(page, mobile) {
  await page.waitForFunction(() => !document.querySelector('astro-island[client="load"][ssr]'));
  if (mobile) await page.locator('.site-mobile-toc button').tap();
  const toc = page.locator(mobile ? '[role="menu"]' : '.toc-scroll').filter({ visible: true }).first();
  const current = toc.locator('a[aria-current="location"]');
  await current.waitFor();
  assert(await current.evaluate(el => Number(getComputedStyle(el).fontWeight) >= 600), page.url() + ' current heading');
  await observe(page, 'contents');
  const heading = toc.locator('a:not([aria-current])').first();
  const url = await heading.evaluate(el => el.href);
  await heading.click();
  await page.waitForURL(url);
  for (const selector of ['.page-pagination a[rel]', '[data-slot="breadcrumb"] a']) {
    const link = page.locator(selector).first();
    const target = await link.evaluate(el => el.href);
    await link.click();
    await page.waitForURL(target);
    await page.goBack();
  }
}

// Disposable browser controls: a prose link can share an action's destination.
// Neither a missing witness nor invisible paint may turn a broken page green.
async function regressionControls(page, prefix) {
  await page.goto(origin + prefix + '/docs/dsl/');
  const cell = page.locator(prose + ' td').first();
  await cell.evaluate((td, prefix) => {
    td.insertAdjacentHTML('beforeend', ' See <a id="inline-example" href="' + prefix + '/examples/first-view/">First view</a>.');
  }, prefix);
  await checkSchemaIndex(page);
  await checkLinks(page, '#inline-example');
  await page.locator('#inline-example').evaluate(a => a.style.textDecorationColor = 'rgba(255,0,0,0)');
  await assert.rejects(checkLinks(page, '#inline-example'), /First view/);
  await page.goto(origin + prefix + '/docs/ui/');
  if (page.viewportSize().width > 608) {
    await page.locator('.masthead-links').evaluate(el => el.style.display = 'none');
    await assert.rejects(checkHeader(page, prefix + '/docs/'), /missing desktop header/);
  }
  await page.addStyleTag({ content: '.sl-markdown-content a:focus-visible { outline: 2px solid transparent !important }' });
  await assert.rejects(checkFocus(page), /missing visible keyboard focus/);
  await page.locator(prose + ' p > code').evaluateAll(nodes => nodes.forEach(node => node.remove()));
  await assert.rejects(checkReading(page, 'ui'), /plain code/);
  const root = page.locator(prose);
  await root.evaluate(root => root.insertAdjacentHTML('beforeend',
    '<button id="probe">Probe</button><a href="/same">Same</a><a href="/same">Same</a>'));
  const first = await observe(page, 'repeated links', { record: false });
  const repeated = first.filter(item => item.destination === '/same');
  assert.deepEqual(repeated.map(item => item.ordinal), [1, 2]);
  assert(repeated.every(item => item.ambiguous));
  await page.locator('#probe').evaluate(el => el.replaceWith(el.cloneNode(true)));
  const next = await observe(page, 'remount', { record: false });
  assert.equal(next.find(item => item.destination === 'probe')?.ambiguous, 'remounted identity');
  await root.evaluate(root => root.insertAdjacentHTML('beforeend',
    '<div role="future-control" tabindex="0">Unknown</div>'));
  await assert.rejects(observe(page, 'unknown control', { record: false }), /future-control/);
}

async function controls(page, prefix) {
  await regressionControls(page, prefix);
  await page.goto(origin + prefix + '/docs/reference/');
  await page.locator(prose + ' td').first().evaluate(cell => {
    cell.innerHTML = '<code>ordinary</code> <a id="new-link" href="/fresh/"><code>fresh</code></a>';
  });
  await checkPlainCode(page, prose + ' td > code');
  await assert.rejects(checkLinks(page, '#absent'), /got 0/);
  await checkLinks(page, '#new-link');
  const rule = await page.evaluateHandle(() => [...document.styleSheets].flatMap(s => [...s.cssRules])
    .find(r => r.selectorText?.includes('.sl-markdown-content a[href]')));
  const original = await rule.evaluate(rule => rule.selectorText);
  await rule.evaluate(rule => rule.selectorText = ':not(*)');
  await assert.rejects(checkLinks(page, '#new-link'), /fresh/);
  await rule.evaluate((rule, selector) => rule.selectorText = selector, original);
  await checkLinks(page, '#new-link');
  const wraps = await page.locator(prose).first().evaluate(root => {
    const narrow = document.createElement('p');
    narrow.style.width = '120px';
    narrow.innerHTML = '<a href="/fresh/">a-very-long-link-label-that-needs-wrapping</a> <a href="/other/">Next</a>';
    root.prepend(narrow);
    const [first, next] = narrow.querySelectorAll('a');
    const lines = [...first.getClientRects()];
    const other = next.getBoundingClientRect();
    return lines.length > 1 && narrow.scrollWidth <= narrow.clientWidth + 1 &&
      lines.every(line => line.bottom <= other.top || line.right <= other.left);
  });
  assert(wraps, page.url() + ' long link overflow or overlapping target');
  await page.locator('#new-link').hover();
  assert.equal(await page.locator('#new-link').evaluate(el => getComputedStyle(el).textDecorationThickness), '2px');
  await page.goto(origin + prefix + '/docs/ui/components/sonner/');
  const trigger = page.locator('[data-demo-target] button').first();
  await trigger.waitFor();
  await checkIsolation(trigger);
  await trigger.click();
  // The Sonner example has no dismiss button. Its retained toast lives outside the workbench.
  const toast = page.locator('body > [data-demo-notifications] h2').first();
  await toast.waitFor();
  await observe(page, 'detached notification');
  await checkIsolation(toast);
  await page.evaluate(() => {
    const rule = [...document.styleSheets].flatMap(s => [...s.cssRules])
      .find(r => r.selectorText?.includes('.sl-markdown-content a[href]'));
    rule.selectorText += ', [data-demo-target] button';
  });
  await assert.rejects(checkIsolation(trigger), /product style leak/);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await handoff();
