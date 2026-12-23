import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { httpActionGeneric, httpRouter } from "convex/server";
import { registerPoppyRoutes } from "../src/index.ts";
import { dispatch } from "../tests/support/router.ts";

const suite = process.env.POPPY_CONFORMANCE ?? "../poppy-conformance";
const hosts = ["example.test", "www.example.test", "shop.example.test:8443"];
const dir = mkdtempSync(join(tmpdir(), "convex-poppy-"));
const key = join(dir, "key.pem");
const cert = join(dir, "cert.pem");

async function verify(tls: boolean, mode: string) {
  const router = httpRouter();
  const server = tls
    ? https.createServer({ key: readFileSync(key), cert: readFileSync(cert) })
    : http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing server address");
    const host = `127.0.0.1:${address.port}`;
    const origin = `${tls ? "https" : "http"}://${host}`;
    const oauth =
      mode === "none"
        ? undefined
        : {
            issuer: origin.replace("http:", "https:"),
            disabled: mode === "disabled",
            scopes: mode === "configured" ? { read: "Read the catalog" } : undefined,
          };
    registerPoppyRoutes(router, {
      organization: { name: "Example", domain: hosts[0] },
      hosts: [...hosts, host],
      oauth,
    });
    router.route({
      path: "/.well-known/oauth-authorization-server",
      method: "GET",
      handler: httpActionGeneric(async () =>
        Response.json({
          issuer: origin,
          protected_resources: [origin],
          grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint: origin + "/token",
          authorization_endpoint: origin + "/authorize",
          revocation_endpoint: origin + "/revoke",
          scopes_supported: ["read"],
        }),
      ),
    });
    server.on("request", async (req, res) => {
      const request = new Request(origin + req.url, {
        method: req.method!,
        headers: req.headers as Record<string, string>,
      });
      const response = await dispatch(router, request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    });
    const run = async (...args: string[]) => {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          join(suite, "dist/cli.js"),
          "--url",
          origin,
          "--oauth",
          mode,
          ...(oauth ? ["--issuer", oauth.issuer] : []),
          ...args,
        ],
        { env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, POPPY_VALIDATOR_ALLOW_PRIVATE: "1" } },
      );
      console.log(`${origin} ${mode}: ${stdout.trim()}`);
    };
    await run("--host", hosts[0], "--allow-host", hosts[1], "--allow-host", hosts[2]);
    if (tls && process.env.POPPY_VALIDATOR) await run("--run-official-validator");
  } finally {
    server.close();
  }
}

try {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  for (const mode of ["none", "configured", "disabled"]) {
    await verify(false, mode);
    await verify(true, mode);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
