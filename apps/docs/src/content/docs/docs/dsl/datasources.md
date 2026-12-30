---
title: HTTP Datasources
description: Define shared HTTP settings, request fields, secret references, and Login token extraction.
sidebar:
  order: 6
---

The browser resolves `datasourceRef` in its own Registry. To keep the upstream address and credentials on the server, register only the host's public URL in the browser and a private Datasource on the server. The [product lookup example](../../core/guides/http-and-actions/#publish-a-product-lookup) uses the existing Query syntax to send permitted filters.

## Examples by form

Each link opens runnable JSON with its required resources, inputs, and expected result. This table locates forms; the reference below defines required fields and constraints.

| Form | Key fields | Runnable example |
| --- | --- | --- |
| Datasource reference | `datasourceRef`, `request` | <a class="doc-example-action" href="/examples/http-datasource/">Open example</a> |
| HTTP POST | `method`, `path`, `body` | <a class="doc-example-action" href="/examples/query-on-click/">Open example</a> |

## Standalone resource example

This standalone resource uses `example.test` as a placeholder, not a live service. A Query uses it with `datasourceRef` and its own request. The Login example below shows the inline `datasource` form.

```json title="datasource-resource.json"
{
  "kind": "Datasource",
  "id": "projects-api",
  "spec": {
    "kind": "Http",
    "baseUrl": "https://example.test/api"
  }
}
```

## DatasourceSpec

A Datasource holds settings shared by HTTP sources. The source selects `datasourceRef` or inline `datasource` and supplies its own `request`.

| Field | Contract |
| --- | --- |
| `kind` | Required literal `"Http"`. |
| `baseUrl` | Required expression yielding an absolute HTTP or HTTPS base URL. User information, query strings, and fragments are forbidden. |
| `headers`, `params` | Optional expressions yielding plain objects of shared headers and URL parameters. |
| `secrets` | Optional map of aliases to nonempty secret reference strings. The server resolves these references to actual values. |
| `auth` | Optional object with `kind: "Login"`, a required `request`, and a required `token` expression. |

## Reference and inline use

Register the `projects-api` Datasource above together with this Query. The two sources make the same request independently. `example.test` is a placeholder; execution requires a host HTTP executor and a reachable URL.

```json title="datasource-forms.json"
{
  "kind": "Query",
  "id": "compare-sources",
  "spec": {
    "sources": {
      "referenced": {
        "datasourceRef": "projects-api",
        "request": {
          "method": "GET",
          "path": "/projects"
        }
      },
      "inline": {
        "datasource": {
          "kind": "Http",
          "baseUrl": "https://example.test/api"
        },
        "request": {
          "method": "GET",
          "path": "/projects"
        }
      }
    },
    "transform": {
      "input": {
        "referenced": {
          "@path": "/sources/referenced"
        },
        "inline": {
          "@path": "/sources/inline"
        }
      }
    }
  }
}
```

## HttpRequest

| Field | Contract |
| --- | --- |
| `method` | Required expression yielding `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, or `OPTIONS`. |
| `path` | Required expression yielding a path joined after the base URL’s existing path. A leading slash is allowed. Schemes, network paths, query strings, fragments, and traversal segments are rejected. |
| `baseUrl` | Optional override. The Datasource default is evaluated only if this field is omitted. |
| `headers` | Optional object expression. Keys merge case-insensitively and the request wins. Use null to remove an allowed inherited header. |
| `params` | Optional object expression. Request keys override defaults by exact spelling. Values are strings, finite numbers, booleans, or arrays of those values. Array entries repeat the key in order. Null and empty arrays omit the key, and an empty string encodes as `name=`. |
| `body` | Optional expression. Forbidden for GET and HEAD. A string defaults to UTF-8 plain text, and other JSON values default to JSON. Explicit JSON media types serialize all JSON values, including strings and null. Form encoding takes the same object profile as params, and `text/*` takes a string. |

Each header declaration is checked before merging. Names use HTTP token syntax and case-insensitive duplicates fail. Values are strings or null, accepting tab and code points U+0020–U+007E or U+0080–U+00FF. Leading and trailing spaces and tabs are trimmed. The default executor reserves these names and prefixes, including when the declared value is null.

- `Accept-Charset`, `Accept-Encoding`, `Access-Control-Request-Headers`, `Access-Control-Request-Method`, `Connection`, `Content-Length`, `Cookie`, `Cookie2`, `Date`, `DNT`, `Expect`, `Host`, `Keep-Alive`, `Origin`, `Referer`, `Set-Cookie`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`, and `Via`
- `Proxy-*`, `Sec-*`, `User-Agent`, `X-HTTP-Method`, `X-HTTP-Method-Override`, and `X-Method-Override`

The resource JSON Schema checks literal header names and values. Core also checks case-insensitive duplicates and validates headers produced by expressions.

## Expression scope

| Location | Available values |
| --- | --- |
| Request and Login address or method | Query `/ports`. The actual request can use `/auth/token` after Login. Secret resolution is unavailable while computing the destination. |
| Request headers, params, and body | Query `/ports`, authorized `/secrets/<alias>`, and `/auth/token` after Login. |
| Login headers, params, and body | Query `/ports` and authorized `/secrets/<alias>`. |
| `auth.token` | Only the Login `/response` with `status`, `headers`, and `body`. |

The table shows the default behavior. During Login, the token does not exist yet. Reading `/auth/token` in the Login request’s `params` fails with `REFERENCE_NOT_FOUND` without calling the URL policy for that reference. Use the token in the data request after Login succeeds.

A static `{ "@path": "/auth/token" }` in Login `params` fails when you register the Query. For an inline Query, `await runtime.createView()` throws before it returns a View, so there is no `report.queryErrors` to inspect.

Setting `allowUrlCredentials: false` on the [HTTP executor](/docs/core/http/) blocks Secret references in both Login and data request `params`. It also blocks Login token references in data request `params`. A callback allows only approved references in parameters. Both restricted modes block Login tokens in `baseUrl` and `path`. Policy denials produce `EXECUTION_BLOCKED`. Rules for methods, headers and bodies stay the same.

If the policy denies a token in an automatic Query’s data request after Login succeeds, check `report.queryErrors` for `EXECUTION_BLOCKED`.

Login inherits only the fallback `baseUrl`. It accepts a request object with expressions or a path to a complete request object. A request returned by a path is used as data without re-evaluating its fields. The built-in executor evaluates HTTP expressions with `concat` and `formatString`. Registry-registered value functions apply to the surrounding View or Query, while HTTP evaluation runs inside its own executor. Token extraction must produce a nonempty string without whitespace or control characters in the ASCII range. Each execution performs its own Login, and a failed Login stops the data request.

This complete QuerySpec reads the token from a Login JSON response and uses it for the data request. Run it through a trusted executor whose authorization allows both destinations and whose secret resolver maps `projects/service-key` to a credential.

```json title="login-query.json"
{
  "sources": {
    "projects": {
      "datasource": {
        "kind": "Http",
        "baseUrl": "https://example.test/api",
        "secrets": { "serviceKey": "projects/service-key" },
        "auth": {
          "kind": "Login",
          "request": {
            "method": "POST",
            "path": "/login",
            "headers": { "X-API-Key": { "@path": "/secrets/serviceKey" } }
          },
          "token": { "@path": "/response/body/accessToken" }
        },
        "headers": {
          "Authorization": { "@call": "concat", "args": ["Bearer ", { "@path": "/auth/token" }] }
        }
      },
      "request": { "method": "GET", "path": "/projects", "params": { "tag": ["open", "active"] } }
    }
  },
  "transform": { "input": { "@path": "/sources/projects" } }
}
```

## Execution boundary

The default executor accepts 2xx responses, parses JSON and text media types, and uses a null body for HEAD, 204, or 205. It rejects redirects, unsupported bodies such as multipart or binary, unsupported response media types, and invalid JSON. Login and the data request share the plan’s timeout. A secret or Login plan requires a trusted `authorize` callback, and each resolved destination and final URL is checked before transport. Place actual credentials in the server-side secret store. See [HTTP executor](/docs/core/http/) for options, timeout, and the plan and response types.
