import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { convexAuth } from "@convex-dev/auth/server";
import { createClient } from "@convex-dev/better-auth";
import type { ComponentApi } from "@convex-dev/better-auth/_generated/component.js";
import { betterAuth } from "better-auth";
import { componentsGeneric, httpActionGeneric, httpRouter } from "convex/server";
import { createPoppyHandler, registerPoppyRoutes } from "convex-poppy";
import { dispatch } from "./router.ts";

const organization = { name: "Example", domain: "example.convex.site" };
const origin = "https://" + organization.domain;
const request = (path: string) => new Request(origin + "/.well-known/" + path);
process.env.CONVEX_SITE_URL = origin;

for (const provider of ["convex", "better"]) {
  const http = httpRouter();
  if (provider === "convex") {
    convexAuth({ providers: [] }).auth.addHttpRoutes(http);
  } else {
    const component: unknown = componentsGeneric().betterAuth;
    const auth = createClient(component as ComponentApi);
    auth.registerRoutesLazy(http, () => betterAuth({ baseURL: origin }));
  }
  http.route({
    method: "GET",
    path: "/.well-known/oauth-protected-resource",
    handler: httpActionGeneric(async () => Response.json({ resource: origin })),
  });
  registerPoppyRoutes(http, { organization });
  const oidc = await dispatch(http, request("openid-configuration"));
  if (provider === "convex") {
    assert.equal((await oidc.json()).issuer, origin);
  } else {
    assert.equal(
      oidc.headers.get("location"),
      origin + "/api/auth/convex/.well-known/openid-configuration",
    );
  }
  assert.deepEqual(await (await dispatch(http, request("oauth-protected-resource"))).json(), {
    resource: origin,
  });
  const discovery = await dispatch(http, request("poppy.json"));
  assert.equal(discovery.status, 200);
  assert.deepEqual(
    await discovery.json(),
    await createPoppyHandler({ organization })(request("poppy.json")).json(),
  );
}

const cjs = createRequire(import.meta.url)("convex-poppy");
assert.equal(cjs.createPoppyHandler({ organization })(request("poppy.json")).status, 200);
