import assert from "node:assert/strict";
import { test } from "node:test";
import {
  httpActionGeneric,
  httpRouter,
  ROUTABLE_HTTP_METHODS,
  type GenericActionCtx,
  type GenericDataModel,
} from "convex/server";
import { Hono, HttpRouterWithHono } from "convex-helpers/server/hono";
import { createPoppyHandler, registerPoppyRoutes, type PoppyOptions } from "../src/index.ts";
import { dispatch } from "./support/router.ts";

const discovery = "/.well-known/poppy.json";
const metadata = "/.well-known/oauth-protected-resource";
const organization = { name: "Example", domain: "example.convex.site" };
const origin = "https://" + organization.domain;
const issuer = "https://auth.example.test/tenant";
const oauth = { issuer };
const app = httpActionGeneric(async () => new Response("app"));

function mount(options: Partial<PoppyOptions> = {}) {
  const http = httpRouter();
  registerPoppyRoutes(http, { organization, ...options });
  return (path: string, init?: RequestInit) => dispatch(http, new Request(origin + path, init));
}

for (const path of [discovery, metadata]) {
  test("Convex methods and preconditions on " + path, async () => {
    const fetch = mount({ oauth });
    for (const method of ROUTABLE_HTTP_METHODS.filter((m) => m !== "GET")) {
      const response = await fetch(path, { method, headers: { "If-None-Match": "*" } });
      assert.equal(response.status, 405);
      assert.equal(response.headers.get("allow"), "GET, HEAD");
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    for (const method of ["GET", "HEAD"]) {
      for (const [headers, expected] of [
        [{ "If-Match": "*" }, 200],
        [{ "If-None-Match": '"absent"' }, 200],
        [{ "If-None-Match": "*" }, 304],
        [{ "If-Match": "*", "If-None-Match": "*" }, 304],
        [{ "If-Match": '"absent"', "If-None-Match": "*" }, 412],
      ] as const) {
        const response = await fetch(path, { method, headers });
        assert.equal(response.status, expected);
        assert.equal(response.headers.get("vary"), "Host");
        assert.equal(response.headers.get("x-content-type-options"), "nosniff");
        assert.equal(response.headers.has("set-cookie"), false);
        assert.equal(response.headers.has("content-type"), expected !== 304);
        if (expected === 304 || method === "HEAD") assert.equal(response.body, null);
        else assert.ok(await response.json());
      }
    }
  });
}

test("serves validated snapshots, including scope hints and extensions", async () => {
  const scopes = { read: "Read orders" };
  const hints = { read: { changes: "none", personal_data: true } } as const;
  const extra = { flags: [false, null, 42] };
  const declarations = {
    web: { browser_session_endpoint: origin + "/join", unscoped: true },
    apis: [{ type: "mcp", url: origin + "/mcp", description: "Look up an order" }],
    agent: {
      protocols: [
        { type: "poppy", endpoint: origin + "/ask", description: "Help", access: "signed_in" },
      ],
    },
    tasks: { endpoint: origin + "/tasks" },
    extensions: { "example.test/profile": [{ version: "1", extra }] },
    supported_versions: { "1.1": origin + "/poppy-1.1.json" },
  } as const;
  const expected = structuredClone(declarations);
  const fetch = mount({
    ...declarations,
    oauth: { issuer, scopes, scope_hints: hints, scopes_supported: ["read", "read"] },
  });
  scopes.read = "changed";
  extra.flags.push(true);
  assert.deepEqual(await (await fetch(discovery)).json(), {
    ...expected,
    protocol_version: "1.0",
    organization,
    auth: { issuer, scopes: { read: "Read orders" }, scope_hints: hints },
  });
  assert.deepEqual(await (await fetch(metadata)).json(), {
    resource: origin,
    authorization_servers: [issuer],
    scopes_supported: ["read"],
  });
  assert.equal((await (await fetch(metadata + "/mcp")).json()).resource, origin + "/mcp");
  const empty = mount({ oauth: { issuer, scopes_supported: [] } });
  assert.deepEqual(await (await empty(metadata)).json(), {
    resource: origin,
    authorization_servers: [issuer],
  });
});

test("unconfigured metadata, disabled discovery and denied hosts take priority over preconditions", async () => {
  for (const response of [
    await mount()(metadata, { headers: { "If-Match": "*" } }),
    await mount()(metadata, { method: "OPTIONS" }),
    await mount({ enabled: false, oauth })(discovery),
    await mount({ enabled: false, oauth })(metadata),
    await mount({ oauth })(metadata, { headers: { Host: "preview.test", "If-None-Match": "*" } }),
  ]) {
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { error: "not_found" });
  }
});

test("respects matching exact and prefix routes without an issuer", async () => {
  for (const route of [{ path: metadata }, { pathPrefix: "/.well-known/" }, { pathPrefix: "/" }]) {
    const http = httpRouter();
    http.route({ ...route, handler: app, method: "GET" });
    registerPoppyRoutes(http, { organization });
    assert.equal(await (await dispatch(http, new Request(origin + metadata))).text(), "app");
    assert.equal(http.lookup(metadata, "OPTIONS"), null);
    assert.equal((await dispatch(http, new Request(origin + discovery))).status, 200);
  }
});

test("Hono fallbacks aren't exact Convex routes and keep metadata by default", async () => {
  type Env = { Bindings: GenericActionCtx<GenericDataModel>; Variables: Record<string, never> };
  const app = new Hono<Env>();
  app.get(metadata, (c) => c.text("Hono metadata"));
  const http = new HttpRouterWithHono(app);
  registerPoppyRoutes(http, { organization });
  assert.equal((await dispatch(http, new Request(origin + discovery))).status, 200);
  assert.equal(
    await (await dispatch(http, new Request(origin + metadata))).text(),
    "Hono metadata",
  );

  const managed = new HttpRouterWithHono(new Hono<Env>());
  registerPoppyRoutes(managed, { organization, manageOAuthRoute: true });
  const missing = await dispatch(managed, new Request(origin + metadata));
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "not_found" });
});

test("delegation allows a later OAuth handler; explicit reservation beats an SPA", async () => {
  const http = httpRouter();
  registerPoppyRoutes(http, { organization, oauth, manageOAuthRoute: false });
  http.route({ path: metadata, method: "GET", handler: app });
  assert.equal(http.lookup(metadata, "GET")?.[0], app);
  assert.equal(
    (await (await dispatch(http, new Request(origin + discovery))).json()).auth.issuer,
    issuer,
  );
  const spa = httpRouter();
  spa.route({ pathPrefix: "/", method: "GET", handler: app });
  registerPoppyRoutes(spa, { organization, manageOAuthRoute: true });
  assert.equal((await dispatch(spa, new Request(origin + metadata))).status, 404);
});

test("fails before registering any paths if metadata is already taken", () => {
  const http = httpRouter();
  http.route({ path: metadata, method: "PATCH", handler: app });
  assert.throws(
    () => registerPoppyRoutes(http, { organization, oauth }),
    /oauth-protected-resource/,
  );
  assert.deepEqual(http.getRoutes(), [[metadata, "PATCH", app]]);
});

test("standalone Fetch uses Host ahead of a forwarded URL and never marks cookies public", () => {
  const handle = createPoppyHandler({ organization });
  const url = "https://forwarded.example" + discovery;
  const response = handle(new Request(url, { headers: { host: organization.domain } }));
  assert.equal(response.status, 200);
  response.headers.append("Set-Cookie", "auth=session; HttpOnly");
  assert.equal(response.headers.get("cache-control"), "no-store");
  for (const host of [
    "",
    "other.test",
    "example.convex.site:443:443",
    "example.convex.site:8443:443",
  ]) {
    assert.equal(handle(new Request(origin + discovery, { headers: { host } })).status, 404);
  }
  assert.equal(handle(new Request(origin + discovery + "/")).status, 404);
  assert.equal(handle(new Request(origin + "/other")).status, 404);
});
