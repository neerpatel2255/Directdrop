import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";

const types: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

export function webHandler(root: string, origins: string[]) {
  const websocketSources = origins.map((origin) =>
    origin.replace(/^http(s?):/, "ws$1:"),
  );
  const securityHeaders = {
    "Strict-Transport-Security": "max-age=31536000",
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self'",
      `connect-src 'self' ${websocketSources.join(" ")}`.trimEnd(),
      "img-src 'self' data: blob:",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'",
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), screen-wake-lock=(self)",
    "Cross-Origin-Opener-Policy": "same-origin",
    "X-Frame-Options": "DENY",
  };

  return async (req: IncomingMessage, res: ServerResponse) => {
    for (const [name, value] of Object.entries(securityHeaders))
      res.setHeader(name, value);

    const path = (req.url ?? "").split("?")[0];
    const readOnly = req.method === "GET" || req.method === "HEAD";
    if (path === "/healthz" && readOnly) {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end('{"status":"ok"}');
      return;
    }
    if (!readOnly) {
      res.writeHead(405, { Allow: "GET, HEAD", "Cache-Control": "no-store" });
      res.end();
      return;
    }

    const asset = /^\/assets\/[\w.-]+\.(?:js|css|svg)$/.test(path);
    const route = path === "/" || /^\/r\/[A-Za-z0-9-]{1,32}\/?$/.test(path);
    const publicFile = path === "/sw.js" || path === "/favicon.svg";
    const notFound = () => {
      res.writeHead(404, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(
        path.startsWith("/_download/") ? "Download expired" : "Not found",
      );
    };

    if (!route && !asset && !publicFile) {
      notFound();
      return;
    }
    const file = join(root, route ? "index.html" : path.slice(1));
    try {
      const info = await stat(file);
      if (!info.isFile()) {
        notFound();
        return;
      }
      res.writeHead(200, {
        "Content-Type": types[extname(file)],
        "Content-Length": info.size,
        "Cache-Control": asset
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      });
      if (req.method === "HEAD") res.end();
      else await pipeline(createReadStream(file), res);
    } catch (error) {
      if (res.destroyed) return;
      if (
        !res.headersSent &&
        (error as NodeJS.ErrnoException).code === "ENOENT"
      ) {
        notFound();
      } else if (res.headersSent) {
        res.destroy();
      } else {
        res.writeHead(500, { "Cache-Control": "no-store" });
        res.end();
      }
    }
  };
}
