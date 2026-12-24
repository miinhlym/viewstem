import type { PublicError } from '@viewstem/core';
export const cancelled = (): PublicError => ({ code: 'CANCELLED', message: 'The React display is closed.' });
export const invalid = (message: string): PublicError => ({ code: 'INVALID_DEFINITION', message });
const allowed = new Set(['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'ASIDE', 'HEADER', 'FOOTER', 'NAV', 'FIGURE', 'FORM', 'FIELDSET', 'LI', 'TD', 'TH']);
export function validateParent(parent: Element | null): void {
  if (!parent || parent.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !allowed.has(parent.tagName)) {
    throw invalid('React display elements require a supported HTML parent.');
  }
}
export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
