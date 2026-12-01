// Dev tool: run Zotero's own citation detector (its pdf.js fork, taken from the local Zotero install)
// and this plugin's fallback detector on one PDF, and print both counts.
//
//   node tools/zotero-detector.mjs paper.pdf [--dump-chars out.json]
//
// ZOTERO_DIR points at the Zotero install (default ~/.local/share/zotero). Nothing from the PDF is
// written anywhere except the optional --dump-chars file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const detector = require("../detector.js");
const figures = require("../figures.js");
const here = path.dirname(fileURLToPath(import.meta.url));

// pdf.js only touches these at module load; text extraction never draws.
globalThis.DOMMatrix ??= class DOMMatrix {
  constructor() { Object.assign(this, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }); }
  scaleSelf() { return this; }
  translateSelf() { return this; }
  multiplySelf() { return this; }
  invertSelf() { return this; }
};
globalThis.Path2D ??= class Path2D {};

function extractBuild() {
  let zoteroDir = process.env.ZOTERO_DIR || path.join(os.homedir(), ".local/share/zotero");
  let omni = path.join(zoteroDir, "app/omni.ja");
  if (!fs.existsSync(omni)) {
    throw new Error(`Zotero not found: ${omni} (set ZOTERO_DIR)`);
  }
  let cache = path.join(here, ".cache");
  let build = path.join(cache, "resource/reader/pdf/build");
  let stamp = path.join(cache, "omni.mtime");
  let mtime = String(fs.statSync(omni).mtimeMs);
  if (!fs.existsSync(build) || !fs.existsSync(stamp) || fs.readFileSync(stamp, "utf8") !== mtime) {
    fs.rmSync(cache, { recursive: true, force: true });
    fs.mkdirSync(cache, { recursive: true });
    execFileSync("unzip", ["-q", "-o", omni, "resource/reader/pdf/build/*", "-d", cache]);
    fs.writeFileSync(stamp, mtime);
  }
  return build;
}

async function main() {
  let args = process.argv.slice(2);
  let dumpIndex = args.indexOf("--dump-chars");
  let pdfPath = args.find((a, i) => !a.startsWith("--") && (dumpIndex === -1 || i !== dumpIndex + 1));
  let dumpPath = dumpIndex === -1 ? null : args[dumpIndex + 1];
  if (!pdfPath || (dumpIndex !== -1 && (!dumpPath || dumpPath.startsWith("--")))) {
    console.error("usage: node tools/zotero-detector.mjs paper.pdf [--dump-chars out.json]");
    process.exit(2);
  }
  let build = extractBuild();
  let pdfjs = await import(path.join(build, "pdf.mjs"));
  pdfjs.GlobalWorkerOptions.workerSrc = path.join(build, "pdf.worker.mjs");
  let doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pdfPath)), verbosity: 0 }).promise;
  try {
    let zotero = await doc.getProcessedData({});
    let zoteroCitations = 0;
    for (let key in zotero.pages) {
      zoteroCitations += zotero.pages[key].overlays.filter(o => o.type === "citation").length;
    }
    let pages = [];
    for (let i = 0; i < Math.min(doc.numPages, detector.MAX_PAGES); i++) {
      pages.push((await doc.getPageData({ pageIndex: i })).chars);
    }
    if (dumpPath) {
      fs.writeFileSync(dumpPath, JSON.stringify(pages));
    }
    let ours = detector.detectCitations(pages);
    let citations = ours.overlays.filter(o => o.type === "citation");
    let figureResult = figures.detectFigures(pages);
    let figureMentions = figureResult.overlays.filter(o => o.type === "citation");
    let figureTargets = figureResult.overlays.filter(o => o.type === "reference");
    console.log(JSON.stringify({
      file: path.basename(pdfPath),
      zoteroCitations,
      ourReferences: ours.referenceCount,
      ourCitations: citations.length,
      examples: citations.slice(0, 5).map(o => `p${o.position.pageIndex + 1} ${o.word.map(c => c.c).join("")}`),
      figureMentions: figureMentions.length,
      figureTargets: figureTargets.map(o => `p${o.position.pageIndex + 1} ${o.references[0].text.slice(0, 40)} (${o.citations.length})`),
    }));
  }
  finally {
    await doc.destroy();
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
