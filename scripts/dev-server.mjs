// Local test server: serves docs/ and routes POST /api to the real Lambda handler.
// Publishing goes to a TEST key (never the live PDF): set by the env below.
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
process.env.BASE ||= "editor/test/2026-herriman-christmas";
process.env.EDITOR_PREFIX ||= "editor/test/";
process.env.PUBLIC_URL ||= "https://example.invalid/test";
process.env.SITE_DIR ||= path.join(here, "../docs");
process.env.SEED_PROGRAM ||= path.join(here, "../data/program.json");
process.env.LOCAL_CHROME ||= "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const { handler } = await import("../lambda/handler.mjs");
const root = path.join(here, "../docs");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".ttf": "font/ttf", ".svg": "image/svg+xml" };
http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api" && req.method === "POST") {
    let body = ""; for await (const c of req) body += c;
    const r = await handler({ requestContext: { http: { method: "POST" } }, body });
    res.writeHead(r.statusCode, r.headers).end(r.body); return;
  }
  if (url.pathname === "/config.js") { res.writeHead(200, { "content-type": "text/javascript" }).end('export const API = "/api";'); return; }
  const file = path.resolve(root, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  let data;
  try { data = await readFile(file); } catch { res.writeHead(404).end("not found"); return; }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" }).end(data);
}).listen(8787, "127.0.0.1", () => console.log("dev server on http://127.0.0.1:8787  (publish -> s3://…/" + process.env.BASE + ".pdf)"));
