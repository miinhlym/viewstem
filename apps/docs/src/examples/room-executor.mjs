import { createHttpExecutor } from '@viewstem/core/http';

/**
 * @param {(url: URL, signal?: AbortSignal | null) => Promise<Response>} send
 * @returns {import('@viewstem/core').RequestExecutor}
 */
export function createRoomExecutor(send) {
  return async (plan, context) => {
    if (plan.datasource.auth || plan.request.body !== undefined) {
      throw { code: 'EXECUTION_BLOCKED', message: 'Expected a room lookup' };
    }
    let request = '';
    let denied = false;
    const execute = createHttpExecutor({
      maxResponseBodyBytes: 4096,
      authorize: ({ method }) => method === 'GET',
      transport: async (input, init) => {
        const url = new URL(String(input));
        request = 'GET ' + url.pathname + url.search;
        const response = await send(url, init?.signal);
        denied = response.status === 403;
        if (!response.ok) void response.body?.cancel().catch(() => {});
        return response;
      },
    });

    try {
      const { status, body: seats } = await execute(plan, context);
      if (status !== 200 || !seats || typeof seats !== 'object' || Array.isArray(seats) ||
          Object.keys(seats).length !== 3 ||
          typeof seats.room !== 'string' || !seats.room.trim() ||
          !Number.isSafeInteger(seats.free) || !Number.isSafeInteger(seats.total) ||
          seats.free < 0 || seats.total < 1 || seats.free > seats.total) {
        throw { code: 'HTTP_ERROR', message: 'Invalid room response' };
      }
      return { status, headers: {}, body: { request, approved: true, denied: false, seats } };
    } catch (error) {
      if (!denied || error.code !== 'HTTP_ERROR') throw error;
      return { status: 403, headers: {}, body: { request, approved: false, denied: true } };
    }
  };
}
