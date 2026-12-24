import type { View } from '@viewstem/core';
import { ViewstemView, reactComponent } from '@viewstem/react';
import { contract, dashboard } from './dashboard.js';

declare const view: View;
<ViewstemView view={view} />;
<ViewstemView source={dashboard} />;
// @ts-expect-error The display cannot both own and borrow the View.
<ViewstemView view={view} source={dashboard} />;
// @ts-expect-error A borrowed View already owns its Registry.
<ViewstemView view={view} resourceSets={[]} />;
// @ts-expect-error A source or a View is required.
<ViewstemView />;
reactComponent(contract, ({ inputs }) => {
  // @ts-expect-error Inputs are immutable.
  inputs.total = 0;
  return <span>{inputs.total.toFixed()}</span>;
});
