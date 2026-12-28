// Preserve small JSON fields verbatim. A large field can be an entire
// observation, an unknown row ID, a path or a runner exception.
export function preview(value) {
  const json = JSON.stringify(value);
  if (json === undefined || Buffer.byteLength(json) <= 1024) return value;
  const prefix = typeof value === 'string' ? value : json;
  return prefix.slice(0, 128) + '… [truncated]';
}

export function sample() {
  const items = [];
  let count = 0;
  return {
    items,
    get count() { return count; },
    get omitted() { return count - items.length; },
    add(record) {
      count++;
      if (items.length === 32) return;
      items.push(Object.fromEntries(Object.entries(record).map(([k, v]) => [k, preview(v)])));
    },
  };
}

// Rows come from the manifest. Keep metrics and failure evidence even
// when an unusually large case list would exceed the serialized budget.
export function serialize(report) {
  const json = JSON.stringify(report);
  const limit = 1024 * 1024;
  if (Buffer.byteLength(json) < limit) return json;
  const { rows, ...summary } = report;
  summary.omittedRows = rows.length;
  const compact = JSON.stringify(summary);
  if (Buffer.byteLength(compact) < limit) return compact;
  const { metrics, ...details } = summary;
  return JSON.stringify({ ...details, omittedMetrics: Object.keys(metrics).length });
}
