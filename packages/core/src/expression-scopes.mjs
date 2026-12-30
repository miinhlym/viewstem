const render = Object.freeze(['ports', 'states', 'queries', 'repeat', 'actions']);

// The Registry and authoring metadata use the same path roots.
export const expressionScopes = Object.freeze({
  queryTransform: Object.freeze(['ports', 'sources']),
  portsOnly: Object.freeze(['ports']),
  http: Object.freeze(['ports', 'secrets', 'auth']),
  loginRequest: Object.freeze(['ports', 'secrets']),
  loginToken: Object.freeze(['response']),
  action: Object.freeze(['ports', 'steps']),
  state: Object.freeze(['ports', 'states']),
  queryUse: Object.freeze(['ports', 'states', 'queries']),
  render,
  event: Object.freeze([...render, 'event']),
  slot: Object.freeze(['slots']),
});
