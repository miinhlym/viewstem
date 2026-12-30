export { draft, resourceKinds, resourceSchema, resourceSchemaJson } from '../../../../schemas/resource-schemas.mjs';

export const schemaPages = {
  'view-and-component': ['View', 'Component'],
  'state-and-ports': ['Variable'],
  queries: ['Query'],
  datasources: ['Datasource'],
  actions: ['Action'],
  types: ['Type'],
};

export const resourceSchemaAnchor = kind => kind.toLowerCase() + '-json-schema';
export const resourceSchemaUrl = kind => '/schemas/viewstem/' + kind.toLowerCase() + '.json';
