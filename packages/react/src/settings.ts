import type { ViewstemViewProps } from './types.js';

function sameArray(a: readonly unknown[] = [], b: readonly unknown[] = []) {
  return Object.is(a, b) || (Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.every((value, index) => Object.is(value, b[index])));
}
export function hasCreationOptions(props: ViewstemViewProps) {
  return 'inputs' in props || 'url' in props || 'resourceSets' in props;
}
export function sameSettings(a: ViewstemViewProps, b: ViewstemViewProps) {
  return Object.is(a.source, b.source) && Object.is(a.view, b.view) && Object.is(a.inputs, b.inputs) && Object.is(a.url, b.url)
    && (a.source !== undefined || hasCreationOptions(a) === hasCreationOptions(b))
    && sameArray(a.resourceSets, b.resourceSets) && sameArray(a.connectors, b.connectors);
}
