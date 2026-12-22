import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const content = new URL('../src/content/docs/', import.meta.url);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const consumer = process.env.VIEWSTEM_DOCS_CONSUMER_DIR;
const resolveDir = consumer ? resolve(consumer) : root;
const origin = 'http://task-guides.test';

async function openExample(page, locale, guide) {
  const markdown = await readFile(new URL(`${locale}/guides/${guide}.md`, content), 'utf8');
  const [, source] = markdown.match(/^\x60{3}js(?: title="src\/main\.js")?\n([\s\S]*?)^\x60{3}$/m) ?? [];
  assert.ok(source, `${locale}/${guide} is missing its runnable example`);

  return mountExample(page, source);
}

async function mountExample(page, source) {
  const { outputFiles, metafile } = await build({
    absWorkingDir: resolveDir,
    stdin: { contents: source + '\nwindow.mountedGuide = { view: await screen.ready, screen };', resolveDir },
    outdir: '.',
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    metafile: true,
  });
  if (consumer) assert.ok(Object.hasOwn(metafile.inputs, 'node_modules/@viewstem/ui/dist/index.js'));
  const assets = {
    '/': {
      contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/main.css">'
        + '<div id="viewstem"></div><script type="module" src="/main.js"></script>',
    },
    '/main.js': {
      contentType: 'text/javascript',
      body: outputFiles.find(file => file.path.endsWith('.js')).text,
    },
    '/main.css': {
      contentType: 'text/css',
      body: outputFiles.find(file => file.path.endsWith('.css')).text,
    },
  };
  const unexpectedRequests = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && Object.hasOwn(assets, url.pathname)) {
      return route.fulfill(assets[url.pathname]);
    }
    unexpectedRequests.push(url.href);
    return route.abort();
  });
  await page.goto(origin);
  await page.waitForFunction(() => Boolean(window.mountedGuide));
  assert.deepEqual(await page.evaluate(async () => (await window.mountedGuide.screen.whenSettled(window.mountedGuide.view.initial)).queryErrors), []);
  return unexpectedRequests;
}

async function verifyBoundedLookup(locale) {
  const guide = await readFile(new URL(`${locale}/core/guides/http-and-actions.md`, content), 'utf8');
  const fences = [...guide.matchAll(/^`{3}js title="bounded-lookup\.mjs"\n([\s\S]*?)^`{3}$/gm)];
  assert.equal(fences.length, 1);
  const { outputFiles } = await build({
    stdin: { contents: fences[0][1], resolveDir },
    bundle: true, write: false, format: 'esm', platform: 'node',
  });
  const { createLookup } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  const started = Promise.withResolvers(), response = Promise.withResolvers();
  let sends = 0, approvals = 0;
  const lookup = createLookup({
    transport() { sends++; started.resolve(); return response.promise; },
    authorize({ caller }) { approvals++; return caller === 'reader'; },
  });
  const request = { datasourceRef: 'catalog', path: '/products' };
  const reader = { caller: 'reader' };
  async function hidden(result) {
    assert.equal(result.status, 403);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    assert.equal(await result.text(), '');
  }
  await hidden(await lookup({ ...request, path: '/private' }, reader));
  await hidden(await lookup(request, { caller: 'guest' }));
  assert.equal(approvals, 1);
  assert.equal(sends, 0);
  const first = lookup(request, reader);
  await Promise.race([started.promise, first.then(() => assert.fail('Expected a pending transfer'))]);
  await hidden(await lookup(request, reader));
  assert.equal(approvals, 2);
  assert.equal(sends, 1);
  response.resolve(Response.json([{ name: 'Keyboard', cost: 20 }]));
  const result = await first;
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await result.json(), [{ name: 'Keyboard' }]);
}

async function verifyRoomLookup(page, locale) {
  const guide = await readFile(new URL(`${locale}/core/guides/http-and-actions.md`, content), 'utf8');
  const [, adapter, setup] = guide.match(/^`{3}js title="room-executor\.mjs"\n([\s\S]*?)^`{3}\n[\s\S]*?^`{3}js\n([\s\S]*?)^`{3}$/m);
  const ko = locale === 'ko/docs';
  const definitions = resolve(root, 'apps/docs/src/examples/definitions.ts');
  const unexpected = await mountExample(page, `
    ${adapter}
    ${setup.replace("import { createRoomExecutor } from './room-executor.mjs';", '')}
    import { exampleDefinitions } from ${JSON.stringify(definitions)};
    import { createRenderer } from '@viewstem/dom';
    import { ui } from '@viewstem/ui';
    const { view, resources } = exampleDefinitions('${ko ? 'ko' : 'en'}')['server-lookup'];
    resources[0].spec.baseUrl = location.origin;
    runtime.registry.registerResourceSet(ui);
    runtime.registry.registerResources(resources);
    window.failures = [];
    const screen = createRenderer({ runtime }).mount({
      target: document.getElementById('viewstem'), source: view,
      onError: ({ error }) => window.failures.push(error.code),
    });
  `);
  const button = page.getByRole('button', { name: ko ? '조회하기' : 'Check availability' });
  const room = page.getByLabel(ko ? '열람실 선택' : 'Room', { exact: true });
  const approved = page.getByText(ko ? '승인됨' : 'Approved', { exact: true });
  const denied = page.getByRole('alert').filter({ hasText: ko ? '조회 거부' : 'Denied.' });
  const meter = page.getByRole('progressbar');
  const seats = { room: 'Reading room', free: 8, total: 12 };
  const lookup = async (id, reply) => {
    await room.selectOption(id);
    const url = origin + '/rooms?room=' + id;
    const pending = Promise.withResolvers();
    await page.route(url, pending.resolve, { times: 1 });
    await Promise.all([page.waitForRequest(url), button.click()]);
    const route = await pending.promise;
    assert.equal(route.request().method(), 'GET');
    await page.getByText(ko ? '조회 중…' : 'Checking availability…').waitFor();
    assert.ok(await button.isDisabled());
    await approved.waitFor({ state: 'hidden' });
    await meter.waitFor({ state: 'hidden' });
    if (reply) await route.fulfill(reply);
    else await route.abort();
  };
  const allow = async () => {
    await lookup('reading', { json: seats });
    await approved.waitFor();
    await meter.waitFor();
    await denied.waitFor({ state: 'hidden' });
  };
  await allow();
  await lookup('staff', { status: 403 });
  await denied.waitFor();
  assert.equal(await meter.count(), 0);
  assert.equal(await approved.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.failures), []);
  for (const [reply, expected] of [
    [{ status: 500 }, 'HTTP_ERROR'],
    [null, 'HTTP_ERROR'],
    [{ json: { ...seats, free: 15 } }, 'HTTP_ERROR'],
    [{ json: { ...seats, room: 'x'.repeat(4096) } }, 'LIMIT_EXCEEDED'],
  ]) {
    await allow();
    await lookup('reading', reply);
    await page.waitForFunction(() => window.failures.length > 0);
    assert.deepEqual(await page.evaluate(() => window.failures.splice(0)), [expected]);
    assert.equal(await denied.count(), 0);
    assert.equal(await approved.count(), 0);
    assert.equal(await meter.count(), 0);
  }
  await allow();
  assert.deepEqual(unexpected, []);
}

async function verifyForm(page, labels) {
  const input = page.getByRole('textbox', { name: labels.name });
  const message = page.getByText(labels.validation, { exact: true });
  const readState = () => page.evaluate(() => {
    const { view } = window.mountedGuide;
    return ['name', 'nameMessage'].map(name => view.getState(name).getSnapshot().value);
  });
  await message.waitFor();
  assert.deepEqual(await readState(), ['', labels.validation]);

  await input.fill(labels.typed);
  await message.waitFor({ state: 'hidden' });
  assert.equal(await input.inputValue(), labels.typed);
  assert.deepEqual(await readState(), [labels.typed, '']);

  await input.fill('   ');
  await message.waitFor();
  assert.deepEqual(await readState(), ['   ', labels.validation]);
}

async function verifyDashboard(page, labels) {
  const status = value => page.getByText(labels.status + value, { exact: true });
  const week = page.getByText(labels.weekResult, { exact: true });
  const month = page.getByText(labels.monthResult, { exact: true });
  const stale = page.getByText(labels.stale, { exact: true });
  const choose = name => page.getByRole('button', { name, exact: true }).click();
  const snapshot = () => page.evaluate(() => window.mountedGuide.view.getQuery('report').getSnapshot());

  await week.waitFor();
  assert.equal((await snapshot()).dataInputs.period, 'week');

  await choose(labels.month);
  await status('running').waitFor();
  await month.waitFor();
  await status('success').waitFor();
  assert.equal((await snapshot()).dataInputs.period, 'month');

  await choose(labels.fail);
  await status('error').waitFor();
  await stale.waitFor();
  assert.ok(await month.isVisible());
  const failed = await snapshot();
  assert.equal(failed.error.code, 'HTTP_ERROR');
  assert.equal(failed.stale, true);
  assert.equal(failed.dataInputs.period, 'month');

  await choose(labels.week);
  await week.waitFor();
  await status('success').waitFor();
  await stale.waitFor({ state: 'hidden' });
  assert.equal((await snapshot()).stale, false);
}

async function verifyConditionalSettings(page, labels) {
  const toggle = page.getByRole('switch', { name: labels.email, exact: true });
  const detail = page.getByText(labels.digest, { exact: true });
  assert.equal(await detail.count(), 0);
  await toggle.click();
  await detail.waitFor();
  await toggle.click();
  await detail.waitFor({ state: 'hidden' });
}

async function verifyKeyedList(page, labels) {
  for (const project of labels.projects) await page.getByText(project, { exact: true }).waitFor();
}

const cases = {
  docs: {
    name: 'Project name', validation: 'Enter a name.', typed: '  Onboarding  ',
    week: 'Last 7 days', month: 'Last 30 days', fail: 'Simulate a failed request',
    weekResult: 'Last 7 days: 12 visits', monthResult: 'Last 30 days: 46 visits',
    status: 'Report status: ', stale: 'Showing the last successful result.',
    email: 'Email notifications', digest: 'Weekly digest: every Monday', projects: ['Onboarding', 'Billing'],
  },
  'ko/docs': {
    name: '프로젝트 이름', validation: '이름을 입력하세요.', typed: '  온보딩  ',
    week: '최근 7일', month: '최근 30일', fail: '요청 실패 재현',
    weekResult: '최근 7일 방문 12회', monthResult: '최근 30일 방문 46회',
    status: '조회 상태: ', stale: '마지막으로 성공한 결과를 표시합니다.',
    email: '이메일 알림', digest: '주간 요약: 매주 월요일', projects: ['온보딩', '결제'],
  },
};

const browser = await chromium.launch();
try {
  for (const [locale, labels] of Object.entries(cases)) {
    await verifyBoundedLookup(locale);
    console.log(`${locale}/bounded-lookup: admission and private errors passed`);
    const roomPage = await browser.newPage();
    roomPage.setDefaultTimeout(10_000);
    try {
      await verifyRoomLookup(roomPage, locale);
      console.log(`${locale}/server-lookup: documented room integration passed`);
    } finally {
      await roomPage.close();
    }
    for (const [guide, verify] of [
      ['form-validation', verifyForm], ['query-dashboard', verifyDashboard],
      ['conditional-settings', verifyConditionalSettings], ['keyed-list', verifyKeyedList],
    ]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(10_000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.stack));
      try {
        const unexpectedRequests = await openExample(page, locale, guide);
        await verify(page, labels);
        assert.deepEqual(errors, []);
        assert.deepEqual(unexpectedRequests, []);
      } catch (cause) {
        throw new Error(`${locale}/${guide}`, { cause });
      } finally {
        await page.close();
      }
      console.log(`${locale}/${guide}: runtime and browser checks passed`);
    }
  }
} finally {
  await browser.close();
}
