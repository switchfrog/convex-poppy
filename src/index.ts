import { httpActionGeneric, ROUTABLE_HTTP_METHODS, type HttpRouter } from "convex/server";
import { createPoppy, metadataPath, type Poppy, type PoppyOptions } from "poppy-core";

export type { Api, Extension, OAuth, PoppyOptions, Protocol, ScopeHint } from "poppy-core";

function handler({ respond }: Poppy) {
  return ({ url, headers, method }: Request): Response => {
    const { pathname, host } = new URL(url);
    const result = respond({
      path: pathname,
      method,
      // Convex may build request.url from X-Forwarded-Host while preserving the original Host.
      host: headers.get("host") ?? host,
      ifMatch: headers.get("if-match"),
      ifNoneMatch: headers.get("if-none-match"),
    });
    if (!result)
      return new Response(method === "HEAD" ? null : '{"error":"not_found"}', {
        status: 404,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          Vary: "Host",
        },
      });
    if (result.status === 304) delete result.headers["Content-Type"];
    return new Response(result.body, result);
  };
}

/** A standalone Fetch handler. Unknown paths return a JSON 404. */
export function createPoppyHandler(options: PoppyOptions) {
  return handler(createPoppy(options));
}

/** Install exact well-known routes. Convex dispatches HEAD through GET. */
export function registerPoppyRoutes(http: HttpRouter, options: PoppyOptions): void {
  const {
    manageOAuthRoute = Boolean(options.oauth || options.supabaseUrl) ||
      !ROUTABLE_HTTP_METHODS.some((method) => http.lookup(metadataPath, method)),
  } = options;
  const poppy = createPoppy({ ...options, manageOAuthRoute });
  for (const path of poppy.paths) {
    // HttpRouterWithHono reports a fallback from lookup() even for unmatched paths.
    if (http.exactRoutes.has(path)) throw new Error(`[convex-poppy] ${path} is already registered`);
  }
  const handle = handler(poppy);
  const action = httpActionGeneric(async (_, request) => handle(request));
  for (const path of poppy.paths) {
    for (const method of ROUTABLE_HTTP_METHODS) http.route({ path, method, handler: action });
  }
}
