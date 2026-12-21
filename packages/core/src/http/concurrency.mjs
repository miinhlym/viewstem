// One queue per executor. Only the outer HTTP lifecycle can release a held seat.
export function createTickets(maxActive, maxQueued) {
  let active = 0, waiting = 0;
  let head, tail;

  // Each ticket doubles as its own queue node. Handoff and arbitrary
  // cancellation both unlink one known ticket without scanning the queue.
  function settle(ticket, granted) {
    if (ticket.prev) ticket.prev.next = ticket.next;
    else head = ticket.next;
    if (ticket.next) ticket.next.prev = ticket.prev;
    else tail = ticket.prev;
    ticket.prev = ticket.next = undefined;
    waiting--;
    ticket.state = granted ? 'held' : 'done';
    ticket.wake(granted);
    ticket.wake = undefined;
  }

  class Ticket {
    state = 'new';
    prev;
    next;
    wake;

    enter() {
      if (this.state !== 'new') throw new Error('Ticket already used');
      if (active < maxActive) {
        active++;
        this.state = 'held';
        return true;
      }
      if (waiting === maxQueued) {
        this.state = 'done';
        return false;
      }
      const { promise, resolve } = Promise.withResolvers();
      this.wake = resolve;
      this.state = 'waiting';
      this.prev = tail;
      if (tail) tail.next = this;
      else head = this;
      tail = this;
      waiting++;
      return promise;
    }

    withdraw() {
      if (this.state === 'waiting') settle(this, false);
      else if (this.state === 'new') this.state = 'done';
    }

    finish() {
      if (this.state !== 'held') return this.withdraw();
      this.state = 'done';
      // Reserve before resuming, so a new arrival cannot overtake the waiter.
      if (head) settle(head, true);
      else active--;
    }
  }
  return () => new Ticket();
}
