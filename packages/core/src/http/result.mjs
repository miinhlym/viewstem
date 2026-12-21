import { record } from '../definition.mjs';

function invalid() { throw new TypeError('Invalid selected JSON'); }

// Count the compact JSON representation while copying exactly the data we inspect.
// A clock check can run host code, so never clone the source in a second pass.
export function capture(value, limit, check, overflow) {
  const stack = [];
  const active = new Set();
  const completed = new WeakMap();
  let remaining = limit, units = 0, entries = 0;

  function charge(bytes) {
    if (bytes > remaining) overflow();
    remaining -= bytes;
  }

  function string(text) {
    charge(2); // quotes
    for (let i = 0; i < text.length; i++) {
      const code = text.codePointAt(i);
      if (code === 34 || code === 92 || (code >= 8 && code <= 13 && code !== 11)) charge(2);
      else if (code < 32 || (code >= 0xd800 && code <= 0xdfff)) charge(6);
      else if (code <= 0x7f) charge(1);
      else if (code <= 0x7ff) charge(2);
      else if (code <= 0xffff) charge(3);
      else { charge(4); i++; units++; }
      if (++units >= 1024) { units -= 1024; check(); }
    }
  }

  function visit(source) {
    if (source === null) charge(4);
    else if (typeof source === 'boolean') charge(source ? 4 : 5);
    else if (typeof source === 'string') string(source);
    else if (Number.isFinite(source)) charge(JSON.stringify(source).length);
    else {
      if (active.has(source)) invalid();
      const hit = completed.get(source);
      if (hit) {
        charge(hit.bytes);
        return hit.output;
      }
      const array = Array.isArray(source);
      if (!array && !record(source)) invalid();
      const start = remaining;
      charge(2); // both delimiters
      const length = array ? Object.getOwnPropertyDescriptor(source, 'length').value : 0;
      // Even single-digit elements need separators. Reject before enumerating a huge array.
      if (array && length > Math.floor((remaining + 1) / 2)) overflow();
      const keys = Reflect.ownKeys(source);
      check();
      if (array && (keys.length !== length + 1 || keys.pop() !== 'length')) invalid();
      const output = array ? [] : {};
      active.add(source);
      stack.push({ source, output, array, keys, index: 0, start });
      return output;
    }
    return source;
  }

  check();
  const result = visit(value);
  while (stack.length) {
    const frame = stack.at(-1);
    const { source, output, array, keys, index, start } = frame;
    if (index === keys.length) {
      completed.set(source, { output, bytes: start - remaining });
      active.delete(source);
      stack.pop();
      continue;
    }
    if (++entries === 256) { entries = 0; check(); }
    const key = keys[index];
    if (typeof key !== 'string' || (array && key !== String(index))) invalid();
    if (index) charge(1);
    if (!array) { string(key); charge(1); }
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
    frame.index++;
    Object.defineProperty(output, key, {
      value: visit(descriptor.value), enumerable: true, writable: true, configurable: true,
    });
  }
  check();
  return result;
}
