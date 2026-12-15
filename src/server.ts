import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  const lastErr = consumeLastCapturedError();
  console.error(lastErr ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(lastErr ? String(lastErr) : body), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      // Ensure reverse-proxied requests (Vercel Edge -> Node) preserve https: and forwarded host for CSRF/origin checks
      let effectiveRequest = request;
      try {
        const forwardedProto = request.headers
          .get("x-forwarded-proto")
          ?.split(",")[0]
          ?.trim()
          .toLowerCase();
        const forwardedHost = request.headers
          .get("x-forwarded-host")
          ?.split(",")[0]
          ?.trim();
        const reqUrl = new URL(request.url);
        if (
          forwardedProto === "https" &&
          (reqUrl.protocol !== "https:" || (forwardedHost && reqUrl.host !== forwardedHost))
        ) {
          reqUrl.protocol = "https:";
          if (forwardedHost && /^[a-z0-9.:-]+$/i.test(forwardedHost)) {
            reqUrl.host = forwardedHost;
          }
          const init: RequestInit & { duplex?: "half" } = {
            method: request.method,
            headers: request.headers,
          };
          if (request.method !== "GET" && request.method !== "HEAD" && request.body !== null) {
            init.body = request.body;
            init.duplex = "half";
          }
          effectiveRequest = new Request(reqUrl.toString(), init);
        }
      } catch {}

      const handler = await getServerEntry();
      const response = await handler.fetch(effectiveRequest, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(error instanceof Error ? `${error.name}: ${error.message}\n${error.stack}` : String(error)), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
