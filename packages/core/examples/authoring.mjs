import {
  createRegistry, createRuntime, defineResourceSet, getAuthoringContracts, getAuthoringRules,
} from '@viewstem/core';

// An editor supplies the schema nodes matched at the cursor and the names
// available in the current declaration, such as ports declared in an inline Query.
function suggestPaths(rules, pointer, ancestors, paths, datasourceHasAuth = false) {
  const atPointer = rules.expressionRules.filter(rule => rule.schemaPointer === pointer);
  const rule = ancestors.map(context => atPointer.find(entry => entry.contextPointer === context)).find(Boolean)
    ?? atPointer.find(entry => entry.contextPointer === undefined);
  if (!rule || rule.syntax === 'cel') return [];
  return paths.filter(path => {
    const root = path.split('/')[1];
    return rule.pathRoots.includes(root)
      && (rule.syntax !== 'template' || root !== 'auth' || rule.conditionalRoots?.auth !== 'datasourceAuth' || datasourceHasAuth);
  });
}

function queryPaths(query) {
  return ['ports', 'sources'].flatMap(root => Object.keys(query[root] ?? {}).map(name =>
    '/' + root + '/' + name.replaceAll('~', '~0').replaceAll('/', '~1')));
}

const component = (id, type) => ({
  kind: 'Component', id,
  spec: {
    ports: { text: { kind: 'Value', required: true, schema: { type } } },
    slots: { icon: {} },
    events: { click: { schema: { type } } },
  },
});

export function authoringExample() {
  const calls = { cel: 0, renderer: 0, resolveResource: 0, authorize: 0, secret: 0, transport: 0 };
  const unexpected = name => () => {
    calls[name]++;
    throw Error('A contract lookup called ' + name);
  };
  const host = type => {
    const registry = createRegistry({
      functions: [{ name: 'formatLabel', inputs: [{ type }], output: { type: 'string' }, run: unexpected('cel') }],
    });
    registry.registerResourceSet(defineResourceSet({
      id: 'editor-components', version: '1',
      components: ['app.Button', 'app.Internal'].map(id => ({
        contract: component(id, type), connectorId: 'example', implementation: unexpected('renderer'),
      })),
    }));
    return createRuntime({
      registry, resourceResolver: unexpected('resolveResource'),
      http: { authorize: unexpected('authorize'), resolveSecret: unexpected('secret'), transport: unexpected('transport') },
    });
  };

  const first = host('string');
  const second = host('number');
  try {
    const rules = getAuthoringRules('Query');
    const queryInput = queryRef => {
      const querySchema = rules.schema.$defs[queryRef.split('/').at(-1)];
      return querySchema.properties.transform.$ref.slice(1) + '/properties/input';
    };
    const topQuery = rules.schema.$defs.Query.properties.spec.$ref;
    const inlineQuery = rules.schema.$defs.InlineQuerySource.properties.query.$ref;
    const port = { kind: 'Value', schema: { type: 'string' } };
    const emptyQuery = { sources: {}, transform: { input: [] } };
    const declaration = {
      ports: { outerLabel: port },
      sources: {
        outerItems: { query: emptyQuery },
        nested: {
          query: {
            ports: { innerLabel: port },
            sources: { innerItems: { query: emptyQuery } },
            transform: { input: { '@path': '/sources/innerItems' } },
          },
          inputs: { innerLabel: { '@path': '/ports/outerLabel' } },
        },
      },
      transform: { input: { '@path': '/sources/nested' } },
    };
    const httpHeaders = '/$defs/HttpRequest/properties/headers';
    const httpAddress = '/$defs/HttpRequest/properties/path';
    const loginContext = '/$defs/Login/properties/request';
    const queryContext = '/$defs/ReferencedHttpSource/properties/request';
    const httpPaths = ['/ports/label', '/secrets/key', '/auth/token'];

    const selection = { components: ['app.Button', 'app.Chart'], celFunctions: ['formatLabel'] };
    const before = getAuthoringContracts(first.registry, selection);
    const otherHost = getAuthoringContracts(second.registry, selection);
    first.registry.registerComponentContract(component('app.Chart', 'string'));
    const after = getAuthoringContracts(first.registry, selection);

    return {
      paths: {
        topLevel: suggestPaths(rules, queryInput(topQuery), [], queryPaths(declaration)),
        inline: suggestPaths(rules, queryInput(inlineQuery), [], queryPaths(declaration.sources.nested.query)),
        login: suggestPaths(rules, httpHeaders, [loginContext], httpPaths, true),
        queryWithAuth: suggestPaths(rules, httpHeaders, [queryContext], httpPaths, true),
        queryWithoutAuth: suggestPaths(rules, httpHeaders, [queryContext], httpPaths),
        loginAddress: suggestPaths(rules, httpAddress, [loginContext], httpPaths),
        queryAddress: suggestPaths(rules, httpAddress, [queryContext], httpPaths, true),
      },
      before, otherHost, after, calls,
    };
  } finally {
    first.dispose();
    second.dispose();
  }
}
