import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createCaladriusServer } from "./createServer.js";
import type { FetchLike } from "./sources/msd.js";

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isValidToken(provided: string | null | undefined, allowedTokens: string[]): boolean {
  if (!provided) return false;
  let matched = false;
  for (const token of allowedTokens) {
    if (safeEqual(provided, token)) matched = true;
  }
  return matched;
}

export function parseAllowedTokens(options: { token?: string; tokens?: string[] }): string[] {
  const list: string[] = [];
  if (options.token?.trim()) list.push(options.token.trim());
  if (options.tokens) {
    for (const t of options.tokens) {
      const trimmed = t.trim();
      if (trimmed) list.push(trimmed);
    }
  }
  return [...new Set(list)];
}

async function readBody(req: IncomingMessage, maxBytes = 1_048_576): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error("BODY_TOO_LARGE");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function toWebRequest(req: IncomingMessage, baseUrl: string): Promise<Request> {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", baseUrl);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else {
      headers.set(key, value);
    }
  }

  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? await readBody(req) : undefined;
  return new Request(url, {
    method,
    headers,
    body: body && body.byteLength > 0 ? new Uint8Array(body) : undefined,
  });
}

async function sendWebResponse(webRes: Response, res: ServerResponse): Promise<void> {
  res.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });

  if (!webRes.body) {
    res.end();
    return;
  }

  const nodeStream = Readable.fromWeb(webRes.body as Parameters<typeof Readable.fromWeb>[0]);
  await new Promise<void>((resolve, reject) => {
    nodeStream.on("error", reject);
    res.on("error", reject);
    res.on("finish", resolve);
    nodeStream.pipe(res);
  });
}

export interface HttpServerOptions {
  token?: string;
  tokens?: string[];
  fetchImpl?: FetchLike;
}

export function createCaladriusWebHandler(options: HttpServerOptions = {}) {
  const allowedTokens = parseAllowedTokens(options);
  const { fetchImpl = fetch } = options;
  const mcpHandler = createMcpHandler(() => createCaladriusServer(fetchImpl), {
    legacy: "stateless",
  });

  async function fetchHandler(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return new Response(
        JSON.stringify({ ok: true, service: "caladrius-mcp", version: "0.2.0" }),
        { status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
      );
    }

    let pathToken: string | null = null;
    if (url.pathname === "/mcp") {
      pathToken = null;
    } else if (url.pathname.startsWith("/mcp/")) {
      const rest = url.pathname.slice(5);
      if (!rest || rest.includes("/")) {
        return new Response(JSON.stringify({ error: "Not found" }), {
          status: 404,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      try {
        pathToken = decodeURIComponent(rest);
      } catch {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
    } else {
      return new Response(JSON.stringify({ error: "Not found" }), {
        status: 404,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    if (allowedTokens.length > 0) {
      const authHeader = request.headers.get("authorization");
      const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
      const authorized = isValidToken(pathToken, allowedTokens) || isValidToken(bearerToken, allowedTokens);
      if (!authorized) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "www-authenticate": 'Bearer realm="caladrius-mcp"',
          },
        });
      }
    }

    if (pathToken !== null) {
      const cleanUrl = new URL("/mcp", url.origin);
      const cleanRequest = new Request(cleanUrl, request);
      return mcpHandler.fetch(cleanRequest);
    }

    return mcpHandler.fetch(request);
  }

  return { fetch: fetchHandler, closeMcp: () => mcpHandler.close() };
}

export function createCaladriusHttpServer(options: HttpServerOptions = {}) {
  const { fetch: fetchHandler, closeMcp } = createCaladriusWebHandler(options);

  const server = createServer(async (req, res) => {
    try {
      const webReq = await toWebRequest(req, `http://${req.headers.host ?? "127.0.0.1"}`);
      const webRes = await fetchHandler(webReq);
      await sendWebResponse(webRes, res);
    } catch (error) {
      if (error instanceof Error && error.message === "BODY_TOO_LARGE") {
        res.writeHead(413, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Payload too large" }));
        return;
      }
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Internal server error" }));
      } else {
        res.end();
      }
    }
  });

  return { server, closeMcp };
}

const isEntrypoint = import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`
  || process.argv[1]?.endsWith("http.js");

if (isEntrypoint) {
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || "8020");
  const envTokens = (process.env.CALADRIUS_TOKENS ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const tokens = parseAllowedTokens({
    token: process.env.CALADRIUS_TOKEN,
    tokens: envTokens,
  });

  const { server, closeMcp } = createCaladriusHttpServer({ tokens });
  server.listen(port, host, () => {
    console.log(
      `caladrius-mcp listening on http://${host}:${port}/mcp (tokens: ${tokens.length})`,
    );
  });

  const shutdown = async () => {
    await closeMcp();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
