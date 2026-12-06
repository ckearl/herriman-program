// Local build with the same code the Lambda runs, using the Chrome installed on this Mac.
// Uploads are read from ../data/uploads/<basename of key> (e.g. editor/uploads/x.pdf -> data/uploads/x.pdf).
//   node cli.mjs ../data/program.json ../out/program.pdf
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { buildPdf } from "./pdf.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const [programPath = "../data/program.json", outPath = "../out/program.pdf"] = process.argv.slice(2);
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const program = JSON.parse(await readFile(path.resolve(programPath), "utf8"));
const { pdf, report, pageCount } = await buildPdf({
  program,
  siteDir: path.join(here, "../docs"),
  launch: () => puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox"] }),
  getUpload: (key) => readFile(path.join(here, "../data/uploads", path.basename(key))),
});
await mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
await writeFile(outPath, pdf);
console.log(JSON.stringify({ out: outPath, pageCount, scorePage: report.scorePage, slots: report.pages.map((p) => p.slot), overflow: report.overflow }, null, 1));
if (report.overflow.length) process.exitCode = 2;
