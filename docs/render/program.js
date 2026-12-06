// Renders the Herriman program (data/program.json shape) into printable pages.
// Used by docs/print.html, which the editor previews in an iframe and the Lambda prints to PDF,
// so the preview and the published PDF come from the same code.

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// *text* -> red highlight (used in intros)
const rich = (s) => esc(s).replace(/\*([^*]+)\*/g, '<em class="hl">$1</em>');

// Chromium on Lambda has no system fonts, so the music note is drawn, not typed.
export const NOTE = '<svg class="note-glyph" viewBox="0 0 9 13" aria-label="♪"><ellipse cx="3.1" cy="10.6" rx="3" ry="2.15" transform="rotate(-22 3.1 10.6)" fill="currentColor"/><rect x="5.15" y=".6" width="1.05" height="10" fill="currentColor"/><path d="M5.6.6c.3 1.9 1.6 2.6 2.4 3.6.8 1 .6 2.4-.1 3.4.3-1-.1-2-.9-2.6-.6-.5-1.1-.7-1.4-.8z" fill="currentColor"/></svg>';
const num = (n) => (n === "♪" ? NOTE : esc(n));
const STAR = '<svg viewBox="0 0 10 10"><path d="M5 0C5.4 3.6 6.4 4.6 10 5 6.4 5.4 5.4 6.4 5 10 4.6 6.4 3.6 5.4 0 5 3.6 4.6 4.6 3.6 5 0Z" fill="#c9a24a"/></svg>';
const ORNAMENT = `<div class="ornament"><i></i>${STAR}<i></i></div>`;
const FRAME = '<div class="frame-outer"></div><div class="frame-inner"></div>';

export function frontHTML(f) {
  const items = (f.sections || []).map((sec) => {
    const its = (sec.items || []).map((it) => `
      <div class="item${it.audience ? " audience" : ""}${it.columnBreak ? " colbreak" : ""}">
        <div class="num">${num(it.num)}</div>
        <div class="cell">
          ${it.audience && it.tag ? `<div class="tag">${esc(it.tag)}</div>` : ""}
          <div class="title">${esc(it.title)}</div>
          ${it.sub ? `<div class="sub">${esc(it.sub)}</div>` : ""}
          ${it.cue ? `<div class="cue">${esc(it.cue)}</div>` : ""}
        </div>
      </div>`).join("");
    return `<div class="section"><span class="label">${esc(sec.label)}</span></div>${its}`;
  }).join("");
  return `<section class="page front" data-slot="front">${FRAME}
    <div class="content" data-fit>
      <div class="kicker">${esc(f.kicker)}</div>
      <h1>${esc(f.title)}</h1>
      ${ORNAMENT}
      <p class="intro">${rich(f.intro)}</p>
      <div class="cols">${items}</div>
    </div></section>`;
}

const groups = (list) => (list || []).map((g) => `<p class="group"><span class="label">${esc(g.label)}</span>${esc(g.text)}</p>`).join("");

export function backHTML(b, qrSvg) {
  const rows = (b.singAlong || []).map((r) => `<li><span class="n">${num(r.num)}</span><span class="t">${esc(r.title)}${r.note ? `<span class="v"> · ${esc(r.note)}</span>` : ""}</span></li>`).join("");
  const [tl, tr] = b.thanks || [[], []];
  const [ol, or] = b.orchestra || [[], []];
  return `<section class="page back" data-slot="back">${FRAME}
    <div class="content" data-fit>
      <div class="singalong">
        <div class="qr">${qrSvg}<div class="caption">${esc(b.qrCaption)}</div></div>
        <div><h2 class="sa">${esc(b.singAlongTitle)}</h2><ul class="rows">${rows}</ul></div>
      </div>
      <h2 class="thanks">${esc(b.thanksTitle)}</h2>
      ${ORNAMENT}
      <div class="two thanks-cols"><div>${groups(tl)}</div><div>${groups(tr)}</div></div>
      <div class="orch-head"><span class="label">${esc(b.orchestraTitle)}</span></div>
      <div class="two"><div>${groups(ol)}</div><div>${groups(or)}</div></div>
      <p class="closing">${esc(b.closing)}</p>
    </div>
    ${b.footer ? `<div class="footer"><span>${esc(b.footer)}</span></div>` : ""}
  </section>`;
}

export function songHTML(s) {
  const verses = (s.verses || []).map((v) => {
    const lines = String(v.text || "").split("\n").map((l) => `<span class="l">${esc(l)}</span>`).join("");
    if (v.chorus) return `<p class="v chorus"><span class="chorus-label">Chorus</span>${lines}</p>`;
    const prose = !v.n && !String(v.text || "").includes("\n"); // a sentence, not a lyric: no hanging indent
    return `<p class="v${prose ? " prose" : ""}">${v.n ? `<b>${esc(v.n)}</b>` : ""}${lines}</p>`;
  }).join("");
  return `<article class="song"${s.pageBreak ? ' data-page-break' : ""}>
    <div class="snum">${num(s.num)}</div>
    <div><h2>${esc(s.title)}</h2>${s.cue ? `<p class="cue">${esc(s.cue)}</p>` : ""}</div>
    <div class="verses">${verses}</div></article>`;
}

function lyricsPage(l, first) {
  const head = first
    ? `<div class="kicker">${esc(l.kicker)}</div><h1>${esc(l.title)}</h1>${ORNAMENT}<p class="intro">${rich(l.intro)}</p>
       <div class="section"><span class="label">${esc(l.sectionLabel)}</span></div>`
    : `<div class="section cont"><span class="label">${esc(l.continuedLabel)}</span></div>`;
  return `<section class="page lyrics" data-slot="lyrics">${FRAME}<div class="content">${head}<div class="cols"><div class="col"></div><div class="col"></div></div></div></section>`;
}

// Build every page into `root`. uploads: { front?: {url, type}, back?: {url, type} } for image uploads
// shown in place of an edited page (PDF uploads are merged by the PDF builder and skipped here).
function placeholderHTML(slot, title, text) {
  return `<section class="page placeholder" data-slot="${slot}">${FRAME}<div class="ph"><div class="label">${esc(slot)}</div><p class="ph-title">${esc(title)}</p><p class="ph-text">${esc(text)}</p></div></section>`;
}

// placeholders: true in the editor preview, so PDF uploads (front/back/score) show as a stand-in page.
export async function renderInto(root, program, { qrSvg, uploads = {}, slots = ["front", "back", "lyrics"], placeholders = false } = {}) {
  root.classList.add("hp");
  root.innerHTML = "";
  const P = program.pages || {};
  const report = { pages: [], scorePage: null, overflow: [] };
  const add = (html) => { root.insertAdjacentHTML("beforeend", html); return root.lastElementChild; };

  for (const slot of ["front", "back"]) {
    if (!slots.includes(slot)) continue;
    const mode = P[slot]?.mode || "edit";
    if (mode === "upload") {
      const up = uploads[slot];
      if (up && up.type?.startsWith("image/")) {
        add(`<section class="page upload-page" data-slot="${slot}"><img src="${esc(up.url)}" alt=""></section>`);
        report.pages.push({ slot, source: "html" });
      } else {
        report.pages.push({ slot, source: "pdf-upload" }); // merged later by the PDF builder
        if (placeholders) add(placeholderHTML(slot, up ? `Uploaded PDF: ${up.name || "file"}` : "No file chosen yet", up ? "This page is used exactly as uploaded. Use “Preview PDF” to see it." : "Choose a file, or switch this page back to “Edit text”."));
      }
      continue;
    }
    add(slot === "front" ? frontHTML(program.front) : backHTML(program.back, qrSvg));
    report.pages.push({ slot, source: "html" });
  }

  await document.fonts.ready;

  if (slots.includes("lyrics") && (P.lyrics?.mode || "edit") !== "none") {
    const L = program.lyrics || { songs: [] };
    const holder = document.createElement("div");
    holder.innerHTML = (L.songs || []).map(songHTML).join("");
    const songs = [...holder.children];
    let page = add(lyricsPage(L, true)); report.pages.push({ slot: "lyrics", source: "html" });
    let cols = [...page.querySelectorAll(".col")]; let ci = 0;
    const newPage = () => { page = add(lyricsPage(L, false)); report.pages.push({ slot: "lyrics", source: "html" }); cols = [...page.querySelectorAll(".col")]; ci = 0; };
    for (const song of songs) {
      if (song.hasAttribute("data-page-break") && cols[0].children.length) newPage();
      for (;;) {
        const col = cols[ci];
        col.appendChild(song);
        if (col.scrollHeight <= col.clientHeight + 0.5) break;
        if (col.children.length === 1) { report.overflow.push(`lyrics: “${song.querySelector("h2").textContent}” is taller than a column`); page.classList.add("overflow-flag"); break; }
        col.removeChild(song);
        if (ci === 0) ci = 1; else newPage();
      }
    }
  }

  // Page where the score (uploaded PDF) starts, for "{scorePage}" in the lyrics.
  if ((P.score?.mode || "none") === "upload") {
    report.scorePage = report.pages.length + 1;
    if (placeholders) add(placeholderHTML("score", P.score.upload ? `Score: ${P.score.upload.name || "uploaded PDF"}` : "Score: no file chosen", "Every page of this PDF follows the lyrics, as uploaded. Use “Preview PDF” to see it."));
  }
  root.querySelectorAll(".lyrics .l").forEach((el) => {
    if (el.textContent.includes("{scorePage}")) el.textContent = el.textContent.replaceAll("{scorePage}", report.scorePage ?? "?");
  });

  // Overflow checks for the fixed layouts.
  for (const el of root.querySelectorAll("[data-fit]")) {
    const over = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    if (over) { const slot = el.closest(".page").dataset.slot; report.overflow.push(`${slot}: content runs past the bottom of the page`); el.closest(".page").classList.add("overflow-flag"); }
  }
  return report;
}
