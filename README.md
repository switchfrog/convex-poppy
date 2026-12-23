# convex-poppy

Serve [Personal Agent Protocol (Poppy 1.0)](https://personalagentprotocol.org/docs/1.0/spec) discovery (`/.well-known/poppy.json`) and [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) OAuth 2.0 protected-resource metadata (`/.well-known/oauth-protected-resource`) from Convex HTTP actions (`convex/http.ts`) or a standalone Fetch handler.

Static `.well-known` files end up claiming your production domain on preview URLs, while SPA catch-alls answer `/.well-known/oauth-protected-resource` with `200 text/html` where agents look for a JSON `404`. `convex-poppy` validates your public config once at registration, matches the `Host` header per request, and only publishes metadata—enforce sessions, tokens, and scopes in your Convex functions and authorization server.

```sh
npm install convex-poppy
```

Requires `convex` `^1.25.0` and Node.js `>=22.18` (ESM and CommonJS).

## Quickstart

Register the routes in `convex/http.ts`:

```ts
import { httpRouter } from "convex/server";
import { registerPoppyRoutes } from "convex-poppy";

const http = httpRouter();

registerPoppyRoutes(http, {
  organization: { name: "Example", domain: "example.com" },
});

export default http;
```

Requests for `Host: example.com` (or `example.com:443`) return `200` JSON advertising signed-out web browsing (`"web": {}`), and `/.well-known/oauth-protected-resource` returns a JSON `404` (`{"error":"not_found"}`) until an OAuth issuer is configured.

Convex serves HTTP actions on `https://<deployment>.convex.site` (not `*.convex.cloud`, which handles queries and mutations) or an attached custom domain. Agents always fetch `/.well-known/*` at your public HTTPS origin root, so either attach your custom domain in Convex or serve these paths on the front tier owning `example.com` with `createPoppyHandler(options)`. Convex Cloud routes by `Host` at the edge and rejects foreign `Host` headers forwarded to `*.convex.site`.

### Local verification

Select a local deployment (`npx convex deployment select local` or `npx convex deployment create local --select`) and run `npx convex dev`. Local HTTP actions listen on `http://127.0.0.1:3211` by default (check `CONVEX_SITE_URL` if that port was busy):

```sh
curl -i -H 'Host: example.com' http://127.0.0.1:3211/.well-known/poppy.json
curl -i -H 'Host: example.com' http://127.0.0.1:3211/.well-known/oauth-protected-resource
```

`poppy.json` returns `200` with `{"protocol_version":"1.0","organization":{"name":"Example","domain":"example.com"},"web":{}}`, and `oauth-protected-resource` returns `404` JSON. Opening `http://localhost:3211/.well-known/poppy.json` in a browser returns `404` because `Host` does not match (`localhost` is rejected in config); add `"127.0.0.1:3211"` or `"<deployment>.convex.site"` to `hosts` to open it directly during development.

## OAuth, MCP, APIs, and standalone Fetch

Point `oauth` (or `supabaseUrl`), `apis`, and `web` at endpoints you already operate:

```ts
import { httpRouter } from "convex/server";
import { registerPoppyRoutes, type PoppyOptions } from "convex-poppy";

const http = httpRouter();

registerPoppyRoutes(http, {
  organization: {
    name: "Example",
    domain: "example.com",
    logo_uri: "https://example.com/logo.png",
  },
  web: { browser_session_endpoint: "https://example.com/join" },
  apis: [
    { type: "mcp", url: "https://example.com/mcp", description: "Search the catalog" },
    { type: "openapi", url: "https://example.com/openapi.json", description: "Look up orders" },
  ],
  oauth: {
    issuer: "https://auth.example.com",
    scopes_supported: ["orders:read", "poppy:browser-sign-in"],
    scopes: {
      "orders:read": "Read your order history",
      "poppy:browser-sign-in": "Use the website with the permissions you approve",
    },
    scope_hints: { "orders:read": { changes: "none", personal_data: true } },
  },
} satisfies PoppyOptions);

export default http;
```

With an issuer configured and `manageOAuthRoute` active, `/.well-known/oauth-protected-resource` returns `200` JSON with `resource: "https://example.com"`, `authorization_servers: ["https://auth.example.com"]`, and any `scopes_supported` (omit `scopes_supported` to defer scope discovery to your issuer). `registerPoppyRoutes` and `createPoppyHandler` also auto-mount RFC 9728 subpaths for same-host `mcp` APIs (here `/.well-known/oauth-protected-resource/mcp` with `resource: "https://example.com/mcp"`) plus any `oauth.resourcePaths` (such as `["/v1/orders"]`). List each protected resource URL—no trailing slash on the origin—in your issuer's RFC 8414 `protected_resources`.

For Supabase Auth, pass `supabaseUrl: "https://<project>.supabase.co"` instead of `oauth.issuer` to derive `<origin>/auth/v1`. Moving `scopes` and `scope_hints` into a top-level `auth` object auto-merges declared scope keys, `poppy:browser-sign-in` (when `web.browser_session_endpoint` is set), and `mediated-sign-in` v1 scopes into `scopes_supported`.

To pause agent sign-in while keeping `auth.issuer` published, set `oauth.disabled: true` (adds `auth.disabled: true` in `poppy.json`) and omit `scopes`, `scope_hints`, any non-empty `scopes_supported`, and `extensions["mediated-sign-in"]`. If browser sign-in grants full account access rather than narrowed scopes, set `web.unscoped: true` and state that in `poppy:browser-sign-in`. Headless services without a website can set `web: { disabled: true }` alongside `apis` or `agent`.

On a front tier owning `example.com` (or inside a custom `httpAction`), `createPoppyHandler(options)` returns a synchronous `(request: Request) => Response` handler for managed `.well-known` paths and JSON `404` elsewhere:

```ts
import { createPoppyHandler } from "convex-poppy";

export const handlePoppy = createPoppyHandler({
  organization: { name: "Example", domain: "example.com" },
  manageOAuthRoute: true,
});
```

## Router coexistence

When neither `oauth` nor `supabaseUrl` is set, `registerPoppyRoutes` checks `http.lookup("/.well-known/oauth-protected-resource", method)`. If nothing claims the route, `convex-poppy` registers it (and any same-host MCP metadata subpaths) to serve JSON `404`; if an earlier route or `pathPrefix` matches, it leaves metadata routes untouched. Setting `oauth`, `supabaseUrl`, or `manageOAuthRoute: true` claims all managed exact paths, overriding `pathPrefix` fallbacks and throwing if any exact path is already registered on `http`. Pass `manageOAuthRoute: false` when your app serves its own RFC 9728 metadata, and omit `oauth.scopes_supported` and `oauth.resourcePaths`.

With `HttpRouterWithHono` from `convex-helpers/server/hono`, mount your Hono routes on `app` first and pass `new HttpRouterWithHono(app)` to `registerPoppyRoutes`. Because that router's `lookup()` always reports a Hono fallback, `/.well-known/oauth-protected-resource` stays with Hono when no issuer is configured unless you pass `manageOAuthRoute: true`.

`@convex-dev/auth` (`auth.addHttpRoutes(http)`) and `@convex-dev/better-auth` (`auth.registerRoutes`) mount `/.well-known/openid-configuration` and `/api/auth/*`, so they coexist cleanly in `convex/http.ts`. Register auth routes and `registerPoppyRoutes` before any `pathPrefix: "/"` catch-all.

## Options

Options are validated once at registration (throwing `PoppyConfigError`, a `TypeError` subclass, on invalid input) and pre-serialized per host. Everything in `PoppyOptions` is public—never pass secrets or internal URLs. Read `process.env` in `convex/http.ts` for per-deployment values.

Hostnames must be dotted DNS names or canonical IPv4 addresses without a scheme, path, or default `:443` port (`localhost` and `0.0.0.0` are rejected; non-default ports like `shop.example.com:8443` are allowed). All URLs require `https://` without fragments, dot segments, or `:443`.

| Option | Purpose |
| --- | --- |
| `organization` | Required `{ name, domain, logo_uri? }`. |
| `hosts` | Exact `host` / `host:port` allowlist replacing `[organization.domain]`. Sets `organization.domain` and `resource` to the matched host. |
| `enabled` | Serve configured documents (`true`, default) or return JSON `404` on managed routes (`false`). |
| `manageOAuthRoute` | Claim (`true`) or skip (`false`) `/.well-known/oauth-protected-resource` and sub-resource metadata paths. Defaults to `true` with an issuer, or on `registerPoppyRoutes` when `http.lookup()` finds no match. |
| `web` | Defaults to `{}` (signed-out browsing). Optional `browser_session_endpoint` (no query or trailing slash), `unscoped`, and `disabled`. |
| `apis` | `{ type: "openapi" \| "mcp", url, description }[]`. When `manageOAuthRoute` is `true`, same-host `mcp` URLs require a lowercase host, no query, and no root trailing slash. |
| `oauth` | `{ issuer, disabled?, scopes_supported?, resourcePaths?, scopes?, scope_hints? }` (`issuer` takes no query; omit `issuer` with `supabaseUrl`). |
| `auth` | Optional top-level `{ scopes?, scope_hints? }` (replaces inline `oauth.scopes` / `oauth.scope_hints` and auto-merges declared, browser, and mediated scopes into `scopes_supported`). |
| `supabaseUrl` | Supabase project origin (`https://<project>.supabase.co`, no query); derives `oauth.issuer` at `/auth/v1`. |
| `agent` | `{ protocols }` list (`{ type, endpoint, description, access? }`). `type: "poppy"` rejects trailing slashes and accepts `access` (`"session" \| "signed_in"`); `type: "ucp"` requires `extensions.ucp` and a single host's `/.well-known/ucp`. |
| `tasks` | `{ endpoint }` HTTPS URL for tasks, skills, and feedback. |
| `extensions` | Standard names (`browser-control`, `disclosures`, `links`, `mediated-sign-in`, `operations`, `ucp`) or `<domain>/<name>` keys mapped to `{ version, endpoint?, ... }[]`. |
| `supported_versions` | Other `major.minor` versions mapped to separate `https://` discovery URLs on the same host (single-host configs only). |

Exports `registerPoppyRoutes`, `createPoppyHandler`, and types `PoppyOptions`, `Api`, `Extension`, `OAuth`, `Protocol`, and `ScopeHint`.

## Hosts, self-hosting, and HTTP behavior

`convex-poppy` reads `Host` from the request headers before falling back to `new URL(request.url).host`. Convex's local backend constructs `request.url` from `X-Forwarded-Host` while preserving `Host`, so checking `Host` first prevents forwarded-host spoofing across `hosts`. When self-hosting Convex behind a reverse proxy, validate and preserve the public `Host` header and strip or overwrite untrusted `Forwarded`, `X-Forwarded-Host`, and `X-Forwarded-Proto` headers.

Managed routes accept `GET` and `HEAD`, returning `200` for active documents, `405` (`Allow: GET, HEAD`) for other HTTP methods, and JSON `404` (`{"error":"not_found"}`) for unlisted hosts, unconfigured OAuth metadata, or `enabled: false`. Conditional requests follow RFC 9110 even without an `ETag`: `GET` or `HEAD` with `If-None-Match: *` matches any current representation and returns an empty `304` (omitting `Content-Type`), whereas a non-`*` `If-Match` fails with `412`. Every response includes `Cache-Control: no-store`, `Vary: Host`, and `X-Content-Type-Options: nosniff`.

## Development

Runs on Node.js 22.18+ or 24 (both tested in CI) with [`poppy-conformance`](https://github.com/switchfrog/poppy-conformance) built at `../poppy-conformance` (or `POPPY_CONFORMANCE`). Until `poppy-core` is published to npm, point `POPPY_CORE` at the absolute path of a locally packed `poppy-core` tarball (used by `test:package` inside a temporary directory) and install it before running checks:

```sh
(cd ../../packages/poppy-core && npm ci --ignore-scripts && npm pack)
export POPPY_CORE="$PWD/../../packages/poppy-core/poppy-core-0.1.0.tgz"
npm install --no-save --ignore-scripts "$POPPY_CORE"
npm run typecheck
npm test
npm run conformance
npm run test:package
```

## License

[MIT](LICENSE)
