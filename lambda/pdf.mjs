// Builds the program PDF from program.json: the editable pages are printed by Chromium from
// docs/print.html (the same page the editor previews), then uploaded PDFs (a front/back
// replacement, the score) are merged in order with pdf-lib.
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";

// The front/back exports are 406.5 x 619.5pt; Chromium rounds the page to ~407.04 x 619.92.
export const PAGE_W = 406.5, PAGE_H = 619.5;

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".ttf": "font/ttf", ".svg": "image/svg+xml", ".json": "application/json" };

// Serve siteDir on 127.0.0.1 so module scripts and fonts load (Chromium blocks them from file://).
function serve(siteDir) {
  return new Promise((resolve) => {
    const root = path.resolve(siteDir);
    const server = http.createServer(async (req, res) => {
      const rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
      const file = path.resolve(root, "." + rel);
      if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
      try {
        const body = await readFile(file);
        res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" }).end(body);
      } catch { res.writeHead(404).end(); }
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

const dataUrl = (bytes, type) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;

/**
 * @param {object} o
 * @param {object} o.program          program.json content
 * @param {string} o.siteDir          path to docs/
 * @param {() => Promise<import('puppeteer-core').Browser>} o.launch
 * @param {(key: string) => Promise<Uint8Array>} o.getUpload  bytes of an uploaded file by its key
 * @returns {Promise<{ pdf: Uint8Array, report: object, pageCount: number }>}
 */
export async function buildPdf({ program, siteDir, launch, getUpload }) {
  const P = program.pages || {};
  // Image uploads are placed as full pages by the renderer; PDF uploads are merged below.
  const uploads = {};
  for (const slot of ["front", "back"]) {
    const up = P[slot]?.mode === "upload" ? P[slot].upload : null;
    if (!up) { if (P[slot]?.mode === "upload") throw new Error(`The ${slot} is set to “uploaded file” but no file is attached.`); continue; }
    if (up.type?.startsWith("image/")) uploads[slot] = { type: up.type, url: dataUrl(await getUpload(up.key), up.type) };
  }

  const { server, origin } = await serve(siteDir);
  const browser = await launch();
  let report, htmlPdf;
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${origin}/print.html`, { waitUntil: "networkidle0" });
    await page.waitForFunction("window.__loaded === true", { timeout: 15000 });
    report = await page.evaluate((program, uploads) => window.__render(program, { uploads }), program, uploads);
    if (errors.length) throw new Error("Page error while rendering: " + errors.join("; "));
    const htmlPages = report.pages.filter((p) => p.source === "html").length;
    htmlPdf = htmlPages ? await page.pdf({ preferCSSPageSize: true, printBackground: true }) : null;
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }

  const out = await PDFDocument.create();
  out.setTitle("Herriman South Community Christmas Concert");
  out.setCreator("herriman-program");
  out.setProducer("herriman-program");
  const html = htmlPdf ? await PDFDocument.load(htmlPdf) : null;
  let h = 0;
  for (const p of report.pages) {
    if (p.source === "html") {
      const [copied] = await out.copyPages(html, [h++]);
      // Trim to the exact export size, keeping the top-left corner fixed like the originals.
      const mb = copied.getMediaBox();
      const top = mb.y + mb.height;
      copied.setMediaBox(mb.x, top - PAGE_H, PAGE_W, PAGE_H);
      copied.setCropBox(mb.x, top - PAGE_H, PAGE_W, PAGE_H);
      out.addPage(copied);
    } else {
      const src = await PDFDocument.load(await getUpload(P[p.slot].upload.key), { ignoreEncryption: true });
      const [first] = await out.copyPages(src, [0]);
      out.addPage(first);
    }
  }
  if (html && h !== html.getPageCount()) throw new Error(`Rendered ${html.getPageCount()} pages but expected ${h}.`);

  if (P.score?.mode === "upload") {
    if (!P.score.upload) throw new Error("The score is set to “uploaded file” but no file is attached.");
    const src = await PDFDocument.load(await getUpload(P.score.upload.key), { ignoreEncryption: true });
    for (const pg of await out.copyPages(src, src.getPageIndices())) out.addPage(pg);
  }

  const pdf = await out.save();
  return { pdf, report, pageCount: out.getPageCount() };
}
