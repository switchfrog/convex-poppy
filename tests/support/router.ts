import type { HttpRouter, RoutableMethod } from "convex/server";

export function dispatch(http: HttpRouter, request: Request): Promise<Response> {
  const method = request.method as RoutableMethod | "HEAD";
  const match = http.lookup(new URL(request.url).pathname, method);
  if (!match) throw new Error(`No route for ${method} ${request.url}`);
  // Convex strips invokeHttpAction from its public declarations, not the registered action.
  const action = match[0] as {
    invokeHttpAction(request: Request): Promise<Response>;
  } & (typeof match)[0];
  return action.invokeHttpAction(request);
}
