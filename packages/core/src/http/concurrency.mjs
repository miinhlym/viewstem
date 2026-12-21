// One queue per executor. Only the outer HTTP lifecycle can release a held seat.
export function createTickets(maxActive, maxQueued) {
  const waiting = new Set();
  let active = 0;
  return function ticket() {
    let state = 'new';
    let wake;
    function reserve() {
      state = 'held';
      wake(true);
      wake = undefined;
    }
    function withdraw() {
      if (state === 'waiting') {
        waiting.delete(reserve);
        state = 'done';
        wake(false);
        wake = undefined;
      } else if (state === 'new') state = 'done';
    }
    return {
      enter() {
        if (state !== 'new') throw new Error('Ticket already used');
        if (active < maxActive) {
          active++;
          state = 'held';
          return true;
        }
        if (waiting.size === maxQueued) {
          state = 'done';
          return false;
        }
        state = 'waiting';
        const pending = new Promise(resolve => { wake = resolve; });
        waiting.add(reserve);
        return pending;
      },
      withdraw,
      finish() {
        if (state !== 'held') return withdraw();
        state = 'done';
        const next = waiting.values().next().value;
        if (!next) { active--; return; }
        // Transfer ownership before the next continuation can run or be cancelled.
        waiting.delete(next);
        next();
      },
    };
  };
}
