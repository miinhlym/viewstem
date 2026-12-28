import { Failure, readJSON, record } from './project.mjs';

function check(condition) {
  if (!condition) throw new Failure('UNSUPPORTED_PACKAGE', 'Unsupported support inventory.');
}
function match(found) {
  if (!found) throw new Failure('NO_MATCH', 'No match in the installed inventory.', 1);
}
const text = value => typeof value === 'string' && value.trim().length > 0;

export function catalog(path) {
  const rows = readJSON(path);
  check(Array.isArray(rows) && rows.length);
  const ids = new Set();
  for (const row of rows) {
    check(record(row) && text(row.id) && text(row.family) && !ids.has(row.id));
    ids.add(row.id);
    for (const key of ['ports', 'slots', 'events']) {
      check(record(row[key]));
      for (const member of Object.values(row[key])) {
        check(record(member) && (member.required === undefined || typeof member.required === 'boolean'));
        if (key === 'ports') check(member.kind === 'Value');
        if (key !== 'slots') check(record(member.schema) || typeof member.schema === 'boolean');
      }
    }
  }
  return rows;
}

export function inspectUI(path, id, options) {
  const rows = catalog(path);
  if (!id) {
    const list = rows.filter(row => (!options.family || row.family === options.family)
      && (!options.search || row.id.toLowerCase().includes(options.search.toLowerCase())));
    match(list.length);
    return list.map(({ id, family }) => ({ id, family }));
  }
  const row = rows.find(entry => entry.id === id);
  match(row);
  for (const [selector, key] of Object.entries({ input: 'ports', slot: 'slots', event: 'events' })) {
    const name = options[selector];
    if (!name) continue;
    match(Object.hasOwn(row[key], name));
    const member = row[key][name];
    return { ...member, id, [selector]: name, ...(selector === 'event' ? {} : { required: member.required ?? false }) };
  }
  return { id, family: row.family, inputs: Object.keys(row.ports), slots: Object.keys(row.slots), events: Object.keys(row.events) };
}

export function inspectCEL(path, name) {
  const data = readJSON(path);
  check(record(data));
  const { notes = [] } = data;
  check(Array.isArray(notes) && notes.every(text));
  const result = { name, notes };
  for (const group of ['upstream', 'native']) {
    check(Array.isArray(data[group]));
    result[group] = data[group].filter(signature => {
      const parsed = text(signature) && /(?:^|\.)([\w]+)\(.*\):\s*\S.*$/.exec(signature);
      check(parsed);
      return parsed[1] === name;
    });
  }
  match(result.upstream.length || result.native.length);
  return result;
}
