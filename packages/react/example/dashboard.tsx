import { createContext, useContext, useState } from 'react';
import { defineResourceSet, type ViewSpec } from '@viewstem/core';
import { reactComponent, ViewstemSlot, ViewstemView, type ReactComponentProps } from '@viewstem/react';
import { ui } from '@viewstem/ui';

const integer = { type: 'integer' } as const;
const value = { kind: 'Value', schema: integer, required: true } as const;
const path = (name: string) => ({ '@path': '/states/' + name });
const change = (name: string, next: number) => ({
  action: {
    ports: { target: { kind: 'State', schema: integer, required: true } },
    steps: [{ kind: 'SetState', target: { '@path': '/ports/target' }, value: next }],
  },
  inputs: { target: path(name) },
} as const);

export const contract = {
  kind: 'Component', id: 'SalesChart',
  spec: { ports: { total: value, selected: value }, events: { select: { schema: true } }, slots: { legend: {} } },
} as const;

export const dashboard: ViewSpec = {
  states: {
    period: { kind: 'State', schema: integer, initial: 1 },
    selected: { kind: 'State', schema: integer, initial: 0 },
    total: { kind: 'Derived', schema: integer,
      variable: { ports: { days: value }, expression: 'days * 12' }, inputs: { days: path('period') } },
  },
  render: { id: 'sales', componentRef: 'shadcn.Card.Root', slots: { default: [
    { id: 'day', componentRef: 'shadcn.Button', inputs: { text: 'Today' }, on: { click: change('period', 1) } },
    { id: 'week', componentRef: 'shadcn.Button', inputs: { text: 'Last 7 days' }, on: { click: change('period', 7) } },
    { id: 'chart', componentRef: 'SalesChart', inputs: { total: path('total'), selected: path('selected') },
      on: { select: change('selected', 1) }, slots: { legend: [
        { id: 'units', componentRef: 'shadcn.Badge', inputs: { text: 'Units sold' } },
      ] } },
  ] } },
};

export const Accent = createContext('teal');

export function SalesChart({ inputs, emit, pending }: ReactComponentProps<typeof contract>) {
  const color = useContext(Accent);
  return <figure>
    <button disabled={pending} onClick={() => void emit('select', null)}
      style={{ background: color, width: inputs.total + '%', minWidth: 64, color: 'white', padding: 12 }}>
      {inputs.total}
    </button>
    <figcaption>{inputs.selected ? 'Selected' : 'Select the bar'}</figcaption>
    <ViewstemSlot name="legend" />
  </figure>;
}

export const charts = defineResourceSet({
  id: 'charts', version: '1', components: [reactComponent(contract, SalesChart)],
});

export function Dashboard() {
  const [accent, setAccent] = useState('teal');
  return <Accent.Provider value={accent}>
    <button onClick={() => setAccent(accent === 'teal' ? 'indigo' : 'teal')}>Change theme</button>
    <ViewstemView source={dashboard} resourceSets={[ui, charts]} pending="Loading…"
      renderError={error => <p role="alert">{error.message}</p>} />
  </Accent.Provider>;
}
