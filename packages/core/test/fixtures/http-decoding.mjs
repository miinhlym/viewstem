import { createHttpExecutor } from '@viewstem/core/http';

// Compare with this host's own Fetch decoder. Hosts differ on repeated BOMs.
export async function checkHttpDecoding() {
  let checked = 0;
  for (const type of ['text/plain', 'application/json', 'application/problem+json']) {
    for (const login of [false, true]) for (const count of [0, 1, 2, 3]) for (const malformed of [false, true]) {
      const token = malformed ? 'abc' : login ? 'xyz' : '한😀';
      const json = type !== 'text/plain';
      const text = '\uFEFF'.repeat(count) + (json ? JSON.stringify({ token }) : token);
      const raw = new TextEncoder().encode(text);
      if (malformed) raw[raw.indexOf(97)] = 255;
      const datasource = { kind: 'Http', baseUrl: 'https://example.com' };
      const request = { method: 'GET', path: '/data' };
      if (login) {
        datasource.auth = { kind: 'Login', request: { method: 'POST', path: '/login' },
          token: { '@path': json ? '/response/body/token' : '/response/body' } };
        request.headers = { Authorization: { '@call': 'concat', args: ['Bearer ', { '@path': '/auth/token' }] } };
      }
      async function run(maxResponseBodyBytes) {
        let calls = 0;
        const execute = createHttpExecutor({ maxResponseBodyBytes, authorize: () => true,
          transport() {
            if (++calls > 1) return new Response('ok');
            const body = new ReadableStream({ start(controller) {
              for (const byte of raw) controller.enqueue(Uint8Array.of(byte));
              controller.close();
            } });
            return new Response(body, { headers: { 'content-type': type } });
          } });
        try {
          const result = await execute({ version: 1, datasource, request, inputs: {} });
          return { body: result.body, calls };
        } catch (error) { return { code: error.code, calls }; }
      }
      const expected = await run(undefined);
      for (const limit of [raw.length, raw.length + 100, raw.length - 1]) {
        const actual = await run(limit);
        const target = limit < raw.length ? { code: 'LIMIT_EXCEEDED', calls: 1 } : expected;
        if (JSON.stringify(actual) !== JSON.stringify(target)) {
          throw Error(JSON.stringify({ type, login, count, malformed, limit, actual, target }));
        }
        checked++;
      }
    }
  }
  return checked;
}
