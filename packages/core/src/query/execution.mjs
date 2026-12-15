import { at, error as publicError, safeError } from '../errors.mjs';

// One root and all its descendants share this lifetime. Independent roots
// share only the Runtime's request slots.
export function createExecution(parentSignal, isOpen, limited) {
  const controller = new AbortController();
  const { signal } = controller;
  let firstFailure;
  const cancel = () => {
    if (limited) firstFailure ??= publicError('CANCELLED');
    controller.abort();
  };
  if (parentSignal?.aborted) cancel();
  else parentSignal?.addEventListener('abort', cancel, { once: true });

  function check() {
    if (signal.aborted || !isOpen()) throw publicError('CANCELLED');
  }

  function failure(error, frame) {
    if (firstFailure) return firstFailure;
    let cause = safeError(error, 'HTTP_ERROR');
    // Unlimited runs keep their original Promise.all ordering and add one
    // diagnostic frame per await. Limited runs need the whole chain now.
    for (let current = frame; current; current = limited && current.parent) {
      const { location, resource } = current;
      cause = at(cause, { location, ...(resource ? { resource } : {}) });
    }
    if (!limited) return cause;
    // Abort listeners may synchronously cancel this run or start another.
    firstFailure ??= cause;
    controller.abort();
    return firstFailure;
  }

  return {
    signal, check, failure, staged: new Map(),
    close() {
      parentSignal?.removeEventListener('abort', cancel);
      controller.abort();
    },
  };
}
