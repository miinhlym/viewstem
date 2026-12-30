import assert from 'node:assert/strict';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { observe } from './affordance-inventory.mjs';

const origin = process.env.DOCS_ORIGIN ?? 'http://localhost:4321';
const evidence = process.env.AFFORDANCE_DIR;
const indexes = ['reference', 'dsl', 'ui/components', 'core/types', 'ui'];
const prose = '.sl-markdown-content';
const pathOf = page => new URL(page.url()).pathname;

// Select by content structure, independently of the styles being verified.
async function checkCue(page, locator, cue, description, resting) {
  const { failures: problems, count } = await locator.evaluateAll((links, { cue, resting }) => {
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
    function visible(el) {
      return el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        el.getClientRects().length && painted(getComputedStyle(el).color);
    }
    function marked(el) {
      const css = getComputedStyle(el);
      if (!visible(el)) return false;
      if (cue === 'copy') return true;
      if (cue === 'heading') {
        const icon = el.querySelector('svg');
        return icon && visible(icon) && painted(getComputedStyle(icon).fill);
      }
      if (cue === 'focus') return el.matches(':focus-visible') && css.outline !== resting &&
        parseFloat(css.outlineWidth) > 0 && painted(css.outlineColor);
      if (cue === 'selection' || cue === 'tab') {
        // Chromium puts the color first. Split layers only before another color,
        // keeping commas inside rgb() intact and ignoring transparent utility rings.
        return css.boxShadow.split(/,\s*(?=[a-z-]+\()/).some(layer => {
          const color = layer.match(/^([a-z-]+\([^)]*\))/)?.[1];
          return color && painted(color) && layer.includes('inset') === (cue === 'selection') &&
            /[1-9][0-9.]*px/.test(layer);
        });
      }
      if (cue === 'action') {
        const arrow = getComputedStyle(el, '::after');
        const height = parseFloat(getComputedStyle(document.documentElement).fontSize) *
          (matchMedia('(pointer: coarse)').matches ? 2.75 : 2);
        // An in-flow pseudo-element can paint the link's underline even when its own decoration is none.
        return arrow.position === 'absolute' && arrow.textDecorationLine === 'none' &&
          arrow.content.includes('→') && arrow.display !== 'none' && arrow.visibility === 'visible' &&
          Number(arrow.opacity) > 0 && painted(arrow.color) && el.getBoundingClientRect().height + .5 >= height;
      }
      if (cue === 'plain') return !css.textDecorationLine.includes('underline');
      return css.textDecorationLine.includes('underline') && css.textDecorationThickness !== '0px' &&
        painted(css.textDecorationColor) && [...el.querySelectorAll('code')].every(visible);
    }
    // A closed details panel can retain layout boxes for its unpainted content.
    const samples = links.filter(link => link.getClientRects().length &&
      (cue !== 'prose' || !link.closest('details:not([open]) > :not(summary)')));
    if (!samples.length && cue !== 'prose') failures.push('got 0');
    if (cue === 'heading' && samples.length !== links.length) failures.push('hidden heading link');
    if (cue === 'copy' && samples.length !== links.length) failures.push('hidden copy button');
    for (const link of samples) {
      if (!marked(link)) failures.push(cue === 'copy' ? '.expressive-code .copy button #' + (links.indexOf(link) + 1)
        : link.textContent.trim() + ' ' + link.getAttribute('href'));
    }
    return { failures, count: samples.length };
  }, { cue, resting });
  assert(!problems.length, pathOf(page) + ' ' + description + ': ' + problems.slice(0, 3).join(', '));
  return count;
}

// Select the reading surface independently of the CSS rule under test.
const readingLinks = prose + ' a[href]:not(:where(.sl-anchor-link, nav *, [role="button"], [data-slot="button"], ' +
  '.expressive-code *, .cm-editor *, [data-component-demo] *, [data-demo-target] *, [data-example-target] *, ' +
  '.preview-target *, [data-viewstem-ui] *))';
const codeBlocks = prose + ' .expressive-code:not([data-component-demo] *, [data-viewstem-ui] *)';

async function checkRestingPage(page) {
  const links = await checkCue(page, page.locator(readingLinks), 'prose', 'missing prose underline');
  const blocks = page.locator(codeBlocks);
  const copies = await blocks.count();
  if (copies || pathOf(page).endsWith('/docs/quickstart/')) {
    assert(copies > 0, pathOf(page) + ' missing Quickstart code blocks');
    const buttons = blocks.locator('.copy button');
    assert.equal(await buttons.count(), copies, pathOf(page) + ' missing code copy button');
    assert.equal(await blocks.filter({ hasNot: page.locator('.copy button') }).count(), 0,
      pathOf(page) + ' code block without a copy button');
    await checkCue(page, buttons, 'copy', 'invisible code copy button');
  }
  return { links, copies };
}

// Load only HTML and styles for the full sweep. Hydrated interactions run separately.
export async function checkBuiltDocs(browser) {
  const dist = new URL('../dist/', import.meta.url);
  const files = (await readdir(dist, { recursive: true })).filter(file => /^(ko\/)?docs\/.*index\.html$/.test(file));
  // Keep scripting enabled so Expressive Code does not hide its controls via noscript.
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 } });
  const totals = { pages: 0, links: 0, copies: 0 };
  try {
    await context.route('**/*', route => ['document', 'stylesheet'].includes(route.request().resourceType())
      ? route.continue() : route.abort());
    // Share Chromium with both hydrated locale checks without adding competing sweep tabs.
    const page = await context.newPage();
    await page.mouse.move(1, 1);
    for (const file of files) {
      const html = await readFile(new URL(file, dist), 'utf8');
      if (!html.includes('sl-markdown-content')) continue;
      const path = '/' + file.slice(0, -'index.html'.length);
      const response = await page.goto(origin + path);
      assert(response.ok() && await page.locator(prose).count(), path + ' missing documentation body');
      const { links, copies } = await checkRestingPage(page);
      totals.pages++;
      totals.links += links;
      totals.copies += copies;
    }
    assert(totals.links && totals.copies, 'empty documentation sweep');
    return { restingDocs: totals };
  } finally { await context.close(); }
}

export async function checkLinks(page, selector) {
  await checkCue(page, page.locator(selector), 'link', selector);
}

export async function checkRequiredLinks(page, state, required, record = true) {
  await observe(page, state, { required, record });
  for (const selector of required) await checkLinks(page, selector);
}

async function checkPlainCode(page, selector) {
  await checkCue(page, page.locator(selector), 'plain', 'missing or marked plain code: ' + selector);
}

async function checkReading(page, slug, record = true) {
  if (slug === 'reference') {
    await checkCue(page, page.locator(prose + ' tr:has(td a[href]) td:not(:has(a))'),
      'plain', 'plain table cell has a link cue');
  }
  if (slug === 'ui') {
    await checkLinks(page, prose + ' li a[href]');
    const heading = pathOf(page).startsWith('/ko/') ? '#가이드' : '#guides';
    const guides = prose + ' > div:has(> h2' + heading + ') + ul';
    const intro = prose + ' > p:first-of-type';
    await checkRequiredLinks(page, slug, [
      guides + ' li a[href="guides/mount-in-browser/"]',
      guides + ' li a[href="components/"]',
      intro + ' a[href="../core/"]:has(code)',
      intro + ' a[href="../dom/"]:has(code)',
    ], record);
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
      if (slug !== 'ui') await observe(page, slug);
      try {
        await checkReading(page, slug);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'page overflow');
      }
      catch (error) { errors.push(id + ' ' + error.message); }
    }
    if (!errors.length) {
      if (mobile && theme === 'light') await checkTouch(browser, prefix, true);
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
  const states = await links.evaluateAll(items => items.map(item => ({
    path: item.pathname, current: item.getAttribute('aria-current') === 'page',
    marked: getComputedStyle(item).textDecorationLine.includes('underline'),
  })));
  assert.deepEqual(states.filter(item => item.current || item.marked),
    [{ path: section, current: true, marked: true }], pathOf(page) + ' current header item');
  await checkLinks(page, '.masthead-links a[aria-current="page"]');
  assert(states.some(item => item.path !== section), pathOf(page) + ' missing header peer');
  await checkCue(page, page.locator('.masthead-links a:visible:not([aria-current="page"])'), 'plain', 'header peer');
}

async function checkActions(page, actions, single = false) {
  if (single) assert.equal(await actions.count(), 1, pathOf(page) + ' expected one action');
  await checkCue(page, actions, 'action', 'missing arrow, underlined arrow or short hit area');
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
    await checkCue(page, selected, 'selection', 'invisible search selection');
    seen.add(kind);
    if (seen.size === 3 && kind !== 'more') break;
  }
  assert.deepEqual(seen, new Set(['more', 'page', 'section']), pathOf(page) + ' search result types');
  const href = await selected.getAttribute('href');
  await input.press('Enter');
  await page.waitForURL(new URL(href, origin).href);
}

async function checkCopySpace(page) {
  const block = page.locator(codeBlocks).first();
  await block.locator('[data-slot="scroll-area-viewport"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const result = await block.evaluate(el => {
    const viewport = el.querySelector('[data-slot="scroll-area-viewport"]');
    const button = el.querySelector('.copy button').getBoundingClientRect();
    const header = el.querySelector('.frame > .header').getBoundingClientRect();
    if (header.height) {
      const code = getComputedStyle(el.querySelector('pre > code'));
      if (button.top < header.top || button.bottom > header.bottom || button.left < header.left + header.width / 2 ||
          button.right > header.right || code.paddingBlockStart !== code.paddingBlockEnd) return { misplaced: true };
    }
    const end = viewport.scrollWidth - viewport.clientWidth;
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('.ec-line .code'));
    try {
      for (const left of [0, end]) {
        viewport.scrollLeft = left;
        if ([...range.getClientRects()].some(r => r.top < button.bottom && r.bottom > button.top &&
          r.left < button.right && r.right > button.left)) return { overlap: viewport.scrollLeft };
      }
    } finally { viewport.scrollLeft = 0; }
    return { end };
  });
  assert(!result.misplaced, pathOf(page) + ' expected copy button in header and balanced code padding');
  assert(result.overlap === undefined, pathOf(page) + ' copy button overlaps first line at scrollLeft ' + result.overlap);
  return result.end;
}

async function checkHeadingLinks(page) {
  await page.mouse.move(1, 1);
  const links = page.locator(prose + ' .sl-heading-wrapper > a.sl-anchor-link');
  await checkCue(page, links, 'heading', 'invisible heading icon');
  const first = links.first();
  const id = await first.evaluate(link => link.previousElementSibling?.id);
  assert(id, pathOf(page) + ' missing heading target');
  await first.click();
  await page.waitForURL(url => decodeURIComponent(url.hash.slice(1)) === id);
}

export async function checkSite(page, prefix) {
  await page.goto(origin + prefix + '/');
  await checkRequiredLinks(page, 'home', [
    '.integration-actions a[href="' + prefix + '/docs/quickstart/"]',
    '.integration-actions a[href="' + prefix + '/docs/reference/"]',
    '.examples-heading a[href="' + prefix + '/examples/"]',
    ...['', '/blob/main/CONTRIBUTING.md', '/blob/main/LICENSE'].map(path =>
      'footer nav a[href="https://github.com/miinhlym/viewstem' + path + '"]'),
  ]);
  assert(await page.locator('.guide-link svg').first().isVisible(), 'guide arrow');
  for (const slug of indexes) {
    if (slug === 'dsl') continue; // Already visited in the schema suite.
    await page.goto(origin + prefix + '/docs/' + slug + '/');
    await checkReading(page, slug);
    if (slug !== 'ui') await observe(page, slug);
    if (slug === 'core/types') await checkHeadingLinks(page);
  }
  await checkDesktopHeader(page, prefix + '/docs/');
  await checkFocus(page);
  await checkSearch(page);
  await checkTouch(page.context().browser(), prefix);
  const size = page.viewportSize();
  try {
    await page.setViewportSize({ width: 1280, height: 850 });
    let maxScroll = 0;
    for (const slug of ['react/types', 'core/guides/http-and-actions', 'installation']) {
      await page.goto(origin + prefix + '/docs/' + slug + '/');
      maxScroll = Math.max(maxScroll, await checkCopySpace(page));
    }
    assert(maxScroll > 0, pathOf(page) + ' expected a horizontally scrolling code sample');
  } finally { await page.setViewportSize(size); }
}

async function checkFocus(page) {
  const link = page.locator(prose + ' li a').first();
  await link.blur();
  const resting = await link.evaluate(el => getComputedStyle(el).outline);
  await link.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await checkCue(page, link, 'focus', 'missing visible keyboard focus', resting);
}

export async function checkSchemaIndex(page, record = true) {
  await observe(page, 'dsl', { record });
  await checkReading(page, 'dsl');
  const resourceRows = page.getByRole('row').filter({ has: page.locator('a[href$="-json-schema"]') });
  const actions = resourceRows.getByRole('link', { name: /^(Open example|예제 열기)$/ });
  await checkActions(page, actions);
}

async function checkDesktopHeader(page, section) {
  const viewport = page.viewportSize();
  if (viewport.width <= 608) await page.setViewportSize({ ...viewport, width: 1440 });
  await checkHeader(page, section);
  if (viewport.width <= 608) await page.setViewportSize(viewport);
}

async function checkJumpButton(page) {
  const jump = page.locator('[data-example-jump]:enabled');
  await jump.waitFor();
  await checkCue(page, jump, 'link', 'missing code jump underline');
}

export async function checkExample(page, prefix) {
  await checkJumpButton(page);
  await checkDesktopHeader(page, prefix + '/examples/');
}

async function checkJumps(page) {
  await checkJumpButton(page);
  await checkRequiredLinks(page, 'jumps', ['a[href="#example-result"]', 'a[href="#example-code"]']);
  for (const id of ['example-result', 'example-code']) {
    const selector = 'a[href="#' + id + '"]';
    await page.locator(selector).tap();
    await page.waitForURL('**/#' + id);
    assert(await page.locator('#' + id).isVisible());
  }
}

async function checkUsage(page, state, record = true) {
  const prefix = pathOf(page).startsWith('/ko/') ? '/ko' : '';
  await checkRequiredLinks(page, state, [
    '.example-usage .usage-intro a[href="#component-json"]',
    '.example-usage > a[href="' + prefix + '/docs/ui/guides/mount-in-browser/"]',
  ], record);
}

async function checkTab(page, demo) {
  const tabs = demo.getByRole('tab');
  await tabs.evaluateAll(items => Promise.all(items.flatMap(tab =>
    tab.getAnimations().map(animation => animation.finished))));
  const selected = demo.getByRole('tab', { selected: true });
  assert.equal(await selected.count(), 1, page.url() + ' expected one selected tab');
  await checkCue(page, selected, 'tab', 'missing visible tab shadow');
  assert(await demo.getByRole('tab', { selected: false }).evaluateAll(items =>
    items.some(tab => getComputedStyle(tab).boxShadow === 'none')), page.url() + ' missing unmarked tab');
}

export async function checkDemo(page, record = true) {
  await checkUsage(page, 'component usage', record);
  const demo = page.locator('[data-component-demo]').first();
  await demo.locator('[data-demo-tab="json"]').click();
  await demo.locator('[data-demo-tab="json"][aria-selected="true"]').waitFor();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await checkTab(page, demo);
  await checkUsage(page, 'JSON panel', record);
  await demo.locator('[data-demo-copy]').click();
  await demo.locator('[data-copy-status]').filter({ hasText: /copied|복사했습니다/ }).waitFor();
  await demo.locator('[data-demo-tab="preview"]').click();
  await demo.locator('[data-demo-tab="preview"][aria-selected="true"]').waitFor();
  await checkUsage(page, 'restored preview', record);
}

async function checkTouch(browser, prefix, delayMenu = false) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'dark' });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    let delayed = false;
    if (delayMenu) {
      await page.route('**/MobileDocsMenu*.js', async route => {
        delayed = true;
        await new Promise(resolve => setTimeout(resolve, 1100));
        await route.continue();
      });
    }
    await page.goto(origin + prefix + '/docs/dsl/queries/');
    assert(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'expected coarse pointer');
    await observe(page, 'queries');
    const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: prefix ? 'QueryUse' : 'Query use', exact: true }) });
    const names = prefix ? ['참조형', '입력이 있는 인라인', '실행 조건'] : ['Reference', 'Inline with inputs', 'Execution gate'];
    const actions = names.map(name => row.getByRole('link', { name, exact: true }));
    for (const action of actions) await checkActions(page, action, true);
    const menu = page.getByRole('button', { name: prefix ? '문서 메뉴' : 'Docs menu', exact: true });
    await page.locator('astro-island[component-url*="MobileDocsMenu"]:not([ssr])').filter({ has: menu })
      .waitFor({ state: 'attached' });
    if (delayMenu) assert(delayed, 'MobileDocsMenu delay did not run');
    await menu.tap();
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
  async function rejectStyle(content, check, error) {
    const style = await page.addStyleTag({ content });
    try { await assert.rejects(check(), error); }
    finally { await style.evaluate(el => el.remove()); }
  }
  await page.mouse.move(1, 1);
  await page.goto(origin + prefix + '/docs/installation/');
  await checkCopySpace(page);
  await rejectStyle('.expressive-code .copy { transform: translateY(100%) !important }',
    () => checkCopySpace(page), /expected copy button in header/);
  await checkCopySpace(page);
  await page.goto(origin + prefix + '/docs/react/types/');
  await checkCopySpace(page);
  // Force horizontal scrolling even when the first line fits the desktop viewport.
  await rejectStyle(`.expressive-code { max-width: 20rem !important }
    .expressive-code pre > code { padding-block-start: 0.75rem !important }`,
    () => checkCopySpace(page), /copy button overlaps first line/);
  await checkCopySpace(page);

  await page.goto(origin + prefix + '/docs/reference/');
  const reference = () => checkReading(page, 'reference');
  await reference();
  await rejectStyle(prose + ' td:not(:has(a)) { text-decoration: underline !important }',
    reference, /docs\/reference\/ plain table cell/);
  await reference();

  await page.goto(origin + prefix + '/examples/set-state/');
  await checkJumpButton(page);
  await rejectStyle('[data-example-jump] { text-decoration: none !important }',
    () => checkJumpButton(page), /missing code jump underline/);
  await checkJumpButton(page);

  await page.goto(origin + prefix + '/docs/core/');
  await checkRestingPage(page);
  await rejectStyle(prose + ' a[href] { text-decoration: none !important }',
    () => checkRestingPage(page), /docs\/core\/ missing prose underline/);

  await page.goto(origin + prefix + '/docs/quickstart/');
  await checkRestingPage(page);
  await rejectStyle('.sl-anchor-link { opacity: 0 !important; transition: none !important }',
    () => checkHeadingLinks(page), /invisible heading icon/);
  await checkHeadingLinks(page);
  await rejectStyle('.expressive-code .copy button { opacity: 0 !important; transition: none !important }',
    () => checkRestingPage(page), /invisible code copy button/);
  await page.locator(codeBlocks + ' .copy button').first().evaluate(button => button.remove());
  await assert.rejects(checkRestingPage(page), /missing code copy button/);

  await page.goto(origin + prefix + '/');
  const slot = '.integration-actions a[href="' + prefix + '/docs/quickstart/"]';
  const witness = () => checkRequiredLinks(page, 'integration', [slot], false);
  await witness();
  await page.locator(slot).evaluate(el => el.after(el.cloneNode(true)));
  await assert.rejects(witness(), /ambiguous sample.*count=2/);
  await page.locator(slot).first().evaluate(el => el.remove());
  await assert.rejects(witness(), /ambiguous sample.*count=1/);
  const all = '.examples-heading a[href="' + prefix + '/examples/"]';
  await page.locator(all).evaluate(el => {
    document.querySelector('main').append(el.cloneNode(true));
    for (const attr of ['hidden', 'inert']) {
      const copy = el.cloneNode(true);
      copy.setAttribute(attr, '');
      el.after(copy);
    }
  });
  await checkRequiredLinks(page, 'examples', [all], false);
  await page.locator(all + ':visible').first().evaluate(el => document.querySelector('main').append(el));
  await assert.rejects(checkRequiredLinks(page, 'examples', [all], false), /ambiguous sample.*count=0/);
  await page.goto(origin + prefix + '/');
  const quickstart = page.locator(slot);
  for (const [attr, value] of [['role', 'button'], ['role', 'img'], ['data-viewstem-ui', 'true']]) {
    await quickstart.evaluate((el, args) => el.setAttribute(...args), [attr, value]);
    await assert.rejects(witness(), /expected a site link/);
    await quickstart.evaluate((el, attr) => el.removeAttribute(attr), attr);
    await witness();
  }
  await quickstart.evaluate(el => el.textContent = ' ');
  await assert.rejects(witness(), /visible text/);

  await page.goto(origin + prefix + '/docs/ui/components/breadcrumb/');
  // A duplicate that exists only while JSON is selected must fail in that state.
  await page.locator('[data-demo-tab="json"]').first().evaluate(tab => {
    tab.addEventListener('click', () => {
      const guide = document.querySelector('.example-usage > a');
      guide.after(guide.cloneNode(true));
    }, { once: true });
  });
  await assert.rejects(checkDemo(page, false), /JSON panel.*ambiguous sample.*count=2/);
  await page.reload();
  await checkUsage(page, 'component usage', false);
  await page.locator('.example-usage > a').evaluate(el => el.href = '/');
  await assert.rejects(checkUsage(page, 'component usage', false), /mount-in-browser/);
  const demo = page.locator('[data-component-demo]').first();
  await demo.locator('[data-demo-tab="json"]').click();
  await demo.locator('[data-demo-tab="json"][aria-selected="true"]').waitFor();
  await checkTab(page, demo);
  for (const shadow of ['0 1px 2px transparent', '0 0 0 0 black']) {
    await rejectStyle('[data-demo-tab][aria-selected="true"] { box-shadow: ' + shadow + ' !important }',
      () => checkTab(page, demo), /missing visible tab shadow/);
  }

  await page.goto(origin + prefix + '/docs/dsl/');
  const cell = page.locator(prose + ' td').first();
  await cell.evaluate((td, prefix) => {
    td.insertAdjacentHTML('beforeend', ' See <a id="inline-example" href="' + prefix + '/examples/first-view/">First view</a>.');
  }, prefix);
  await checkSchemaIndex(page, false);
  await rejectStyle('.doc-example-action::after { position: static !important }',
    () => checkSchemaIndex(page, false), /underlined arrow/);
  await rejectStyle('.doc-example-action::after { color: transparent !important }',
    () => checkSchemaIndex(page, false), /missing arrow/);
  await cell.evaluate(td => td.insertAdjacentHTML('beforeend',
    '<div aria-hidden="true"><div role="future-control" tabindex="0">Unknown</div></div>'));
  await assert.rejects(checkSchemaIndex(page, false), /future-control/);
  await checkLinks(page, '#inline-example');
  await page.locator('#inline-example').evaluate(a => a.style.textDecorationColor = 'rgba(255,0,0,0)');
  await assert.rejects(checkLinks(page, '#inline-example'), /First view/);
  await page.goto(origin + prefix + '/docs/ui/');
  if (page.viewportSize().width > 608) {
    const header = () => checkHeader(page, prefix + '/docs/');
    await rejectStyle('.masthead-links a { text-decoration-color: transparent !important }', header, /aria-current/);
    await rejectStyle('.masthead-links a:not([aria-current="page"]) { display:none !important }', header, /missing header peer/);
    await page.locator('.masthead-links').evaluate(el => el.style.display = 'none');
    await assert.rejects(checkHeader(page, prefix + '/docs/'), /missing desktop header/);
  }
  const reading = () => checkReading(page, 'ui', false);
  await rejectStyle(prose + ' p > code { opacity:0 }', reading, /plain code/);
  await rejectStyle(prose + ' p a code { visibility:hidden }', reading, /core/);
  await rejectStyle(prose + ' a:focus-visible { opacity:0 !important }',
    () => checkFocus(page), /missing visible keyboard focus/);
  await page.addStyleTag({ content: '.sl-markdown-content a:focus-visible { outline: 2px solid transparent !important }' });
  await assert.rejects(checkFocus(page), /missing visible keyboard focus/);
  await page.locator(prose + ' p > code').evaluateAll(nodes => nodes.forEach(node => node.remove()));
  await assert.rejects(checkReading(page, 'ui', false), /plain code/);
  await page.goto(origin + prefix + '/docs/ui/');
  const root = page.locator(prose);
  await root.evaluate(root => {
    const [guides, reference] = root.querySelectorAll(':scope > ul');
    reference.append(...guides.children);
  });
  await assert.rejects(reading(), /mount-in-browser/);
  await root.evaluate(root => root.insertAdjacentHTML('beforeend',
    '<a id="probe" href="probe">Probe</a><a href="/same">Same</a><a href="/same">Same</a>'));
  const probe = { record: false, required: ['#probe'] };
  const first = await observe(page, 'repeated links', probe);
  const repeated = first.filter(item => item.destination === '/same');
  assert.deepEqual(repeated.map(item => item.ordinal), [1, 2]);
  assert(repeated.every(item => item.ambiguous));
  await page.locator('#probe').evaluate(el => el.replaceWith(el.cloneNode(true)));
  await assert.rejects(observe(page, 'remount', probe), /ambiguous sample/);
  await page.locator('a[href="/same"]').first().evaluate(el => el.remove());
  const next = await observe(page, 'after remount', { record: false });
  assert.equal(next.find(item => item.destination === '/same')?.ambiguous, 'repeated identity');
  await assert.rejects(observe(page, 'still ambiguous', probe), /ambiguous sample/);
  assert.equal(next.find(item => item.destination === 'probe')?.ambiguous, 'remounted identity');
  await page.locator('#probe').evaluate(el => el.style.boxShadow = 'inset 2px 0 transparent');
  await assert.rejects(checkCue(page, page.locator('#probe'), 'selection', 'selection'), /selection/);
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
