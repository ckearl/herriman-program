// Herriman program editor backend (AWS Lambda, Function URL).
// One POST endpoint, JSON body { action, password, ... }:
//   load     -> current program.json + live PDF state
//   upload   -> store a PDF/PNG/JPG privately, return its key
//   file     -> short-lived link to an uploaded file (for the editor preview)
//   preview  -> build the PDF, return a short-lived private link to it
//   publish  -> build the PDF, archive the live one as -N (private), replace the live PDF
//               (public-read, no-cache), save program.json. ckearl.com/hc26 and the QR never change.
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { S3Client, GetObjectCommand, PutObjectCommand, CopyObjectCommand, HeadObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";
import { buildPdf } from "./pdf.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const BUCKET = process.env.BUCKET || "herriman-choir-concert";
const BASE = process.env.BASE || "2026-herriman-christmas";
const LIVE_KEY = `${BASE}.pdf`;
const PUBLIC_URL = process.env.PUBLIC_URL || "https://ckearl.com/hc26";
const EDITOR = process.env.EDITOR_PREFIX || "editor/"; // private editor files (overridable for tests)
const PROGRAM_KEY = `${EDITOR}program.json`;
const UPLOADS = "editor/uploads/";
const PREVIEWS = `${EDITOR}previews/`;
const HISTORY = `${EDITOR}history/`;
const MAX_UPLOAD = 4_500_000; // Function URL request limit is 6 MB including base64 overhead
const TYPES = { "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg" };

const s3 = new S3Client({});
chromium.setGraphicsMode = false;

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const json = (status, body) => ({ statusCode: status, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: JSON.stringify(body) });

function checkPassword(pw) {
  const want = Buffer.from(process.env.PASSWORD_SHA256 || "", "hex");
  const got = crypto.createHash("sha256").update(String(pw || ""), "utf8").digest();
  return want.length === 32 && crypto.timingSafeEqual(want, got);
}

async function getBytes(key) {
  const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  return new Uint8Array(await r.Body.transformToByteArray());
}
async function head(key) {
  try { return await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key })); }
  catch (e) { if (e.$metadata?.httpStatusCode === 404 || e.name === "NotFound") return null; throw e; }
}
const signed = (key, seconds = 900) => getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key }), { expiresIn: seconds });

async function archives() {
  const out = [];
  let token;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `${BASE}-`, ContinuationToken: token }));
    for (const o of r.Contents || []) {
      const m = o.Key.match(new RegExp(`^${BASE}-(\\d+)\\.pdf$`));
      if (m) out.push({ n: +m[1], key: o.Key, modified: o.LastModified });
    }
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out.sort((a, b) => a.n - b.n);
}

async function loadProgram() {
  try { return JSON.parse(Buffer.from(await getBytes(PROGRAM_KEY)).toString("utf8")); }
  catch (e) {
    if (e.name !== "NoSuchKey") throw e;
    return JSON.parse(await readFile(process.env.SEED_PROGRAM || path.join(here, "seed/program.json"), "utf8"));
  }
}

function validateProgram(p) {
  if (!p || typeof p !== "object" || !p.pages || !p.front || !p.back || !p.lyrics) throw new HttpError(400, "That doesn't look like a program.");
  for (const slot of ["front", "back", "score"]) {
    const up = p.pages[slot]?.upload;
    if (up && (typeof up.key !== "string" || !up.key.startsWith(UPLOADS) || up.key.includes(".."))) throw new HttpError(400, `Bad file reference for the ${slot}.`);
  }
  if (JSON.stringify(p).length > 1_000_000) throw new HttpError(400, "Program is too large.");
}

async function build(program) {
  validateProgram(program);
  return buildPdf({
    program,
    siteDir: process.env.SITE_DIR || path.join(here, "site"),
    getUpload: getBytes,
    launch: async () => process.env.LOCAL_CHROME
      ? puppeteer.launch({ executablePath: process.env.LOCAL_CHROME, headless: true }) // local testing on a Mac
      : puppeteer.launch({
      args: await puppeteer.defaultArgs({ args: chromium.args, headless: "shell" }),
      executablePath: await chromium.executablePath(),
      headless: "shell",
      defaultViewport: { width: 1200, height: 1600, deviceScaleFactor: 1 },
    }),
  });
}

const actions = {
  async load() {
    const live = await head(LIVE_KEY);
    return {
      program: await loadProgram(),
      live: live && { etag: live.ETag.replaceAll('"', ""), modified: live.LastModified, bytes: live.ContentLength },
      archives: (await archives()).map(({ n, modified }) => ({ n, modified })),
      publicUrl: PUBLIC_URL,
    };
  },

  async upload({ name, type, data }) {
    if (!TYPES[type]) throw new HttpError(400, "Upload a PDF, PNG or JPG.");
    const bytes = Buffer.from(String(data || ""), "base64");
    if (!bytes.length) throw new HttpError(400, "The file is empty.");
    if (bytes.length > MAX_UPLOAD) throw new HttpError(413, "That file is over 4.5 MB. Export it smaller and try again.");
    const sniff = bytes.subarray(0, 8).toString("latin1");
    const ok = type === "application/pdf" ? sniff.startsWith("%PDF") : type === "image/png" ? sniff.startsWith("\x89PNG") : bytes[0] === 0xff && bytes[1] === 0xd8;
    if (!ok) throw new HttpError(400, "That file doesn't match its type.");
    const hash = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const safe = String(name || "file").replace(/\.[^.]*$/, "").replace(/[^\w.-]+/g, "-").slice(0, 60) || "file";
    const key = `${UPLOADS}${hash}-${safe}${TYPES[type]}`;
    await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: bytes, ContentType: type }));
    return { upload: { key, name: String(name || "file").slice(0, 120), type } };
  },

  async file({ key }) {
    if (typeof key !== "string" || !key.startsWith(UPLOADS) || key.includes("..")) throw new HttpError(400, "Bad file.");
    return { url: await signed(key) };
  },

  async preview({ program }) {
    const { pdf, report, pageCount } = await build(program);
    const key = `${PREVIEWS}${Date.now()}-${crypto.randomBytes(6).toString("hex")}.pdf`;
    await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: pdf, ContentType: "application/pdf", ContentDisposition: 'inline; filename="program-preview.pdf"' }));
    return { url: await signed(key), pageCount, overflow: report.overflow, scorePage: report.scorePage };
  },

  async publish({ program, expectEtag }) {
    const { pdf, report, pageCount } = await build(program);
    if (report.overflow.length) throw new HttpError(422, "Not published, something doesn't fit: " + report.overflow.join("; "));

    const live = await head(LIVE_KEY);
    const liveEtag = live?.ETag.replaceAll('"', "");
    if (live && expectEtag && expectEtag !== liveEtag) throw new HttpError(409, "Someone published a newer version since you opened the editor. Reload to see it (copy anything you need first).");

    let archived = null;
    if (live) {
      const list = await archives();
      const n = (list.at(-1)?.n || 0) + 1;
      archived = `${BASE}-${n}.pdf`;
      // copy-object does not carry the public-read ACL over, so the archive is private.
      await s3.send(new CopyObjectCommand({ Bucket: BUCKET, Key: archived, CopySource: `${BUCKET}/${LIVE_KEY}`, MetadataDirective: "COPY" }));
      const a = await head(archived);
      if (a?.ETag !== live.ETag) throw new HttpError(500, "Couldn't archive the current PDF, so nothing was changed.");
      const prev = await head(PROGRAM_KEY);
      if (prev) await s3.send(new CopyObjectCommand({ Bucket: BUCKET, Key: `${HISTORY}${path.basename(BASE)}-${n}.program.json`, CopySource: `${BUCKET}/${PROGRAM_KEY}` }));
    }

    const md5 = crypto.createHash("md5").update(pdf).digest();
    const put = await s3.send(new PutObjectCommand({
      Bucket: BUCKET, Key: LIVE_KEY, Body: pdf, ContentMD5: md5.toString("base64"), ACL: "public-read",
      ContentType: "application/pdf", ContentDisposition: `inline; filename="${LIVE_KEY}"`, CacheControl: "no-cache",
    }));
    const etag = put.ETag.replaceAll('"', "");
    if (etag !== md5.toString("hex")) throw new HttpError(500, "The upload didn't verify. Try again.");
    await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: PROGRAM_KEY, Body: JSON.stringify(program, null, 2), ContentType: "application/json" }));
    return { ok: true, etag, archived, pageCount, publicUrl: PUBLIC_URL };
  },
};

export const handler = async (event) => {
  if ((event.requestContext?.http?.method || "POST") !== "POST") return json(405, { error: "POST only" });
  let body;
  try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : event.body || "{}"); }
  catch { return json(400, { error: "Bad request." }); }
  if (!checkPassword(body.password)) {
    await new Promise((r) => setTimeout(r, 750)); // slow down guessing
    return json(401, { error: "Wrong password." });
  }
  const fn = actions[body.action];
  if (!fn) return json(400, { error: "Unknown action." });
  try {
    return json(200, await fn(body));
  } catch (e) {
    if (!e.status || e.status >= 500) console.error(body.action, e);
    return json(e.status || 500, { error: e.status ? e.message : "Something went wrong: " + (e.message || e) });
  }
};
