// Program editor: edits program.json, previews it live with the same renderer the PDF uses,
// and publishes through the Lambda (which archives the old PDF and replaces ckearl.com/hc26's file).
import { API } from "./config.js";

const $ = (sel, el = document) => el.querySelector(sel);
const clone = (o) => JSON.parse(JSON.stringify(o));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Tiny DOM builder. Text always goes in as textContent, never HTML.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

const S = {
  password: "", program: null, server: null, live: null, archives: [], publicUrl: "https://ckearl.com/hc26",
  tab: "front", previewUrls: {}, previewReady: false, report: null, busy: false, undo: null,
};

// ---------------------------------------------------------------- API
async function api(action, body = {}) {
  const res = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, password: S.password, ...body }) });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) { const e = new Error(data.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
  return data;
}

// ---------------------------------------------------------------- login
async function login(pw) {
  S.password = pw;
  const data = await api("load");
  sessionStorage.setItem("hp-pw", pw);
  $("#login").hidden = true;
  $("#app").hidden = false;
  await start(data);
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#login-error"); err.hidden = true;
  const btn = e.submitter; btn.disabled = true;
  try { await login($("#password").value); }
  catch (x) { err.textContent = x.status === 401 ? "That password didn't work." : x.message; err.hidden = false; }
  finally { btn.disabled = false; }
});

// ---------------------------------------------------------------- startup, drafts
async function start(data) {
  S.server = data.program; S.live = data.live; S.archives = data.archives || []; S.publicUrl = data.publicUrl || S.publicUrl;
  S.program = clone(S.server);
  const draft = JSON.parse(localStorage.getItem("hp-draft") || "null");
  if (draft && !same(draft.program, S.server)) {
    const stale = draft.base !== S.live?.etag;
    const keep = await ask("Pick up where you left off?",
      `You have unpublished changes from ${fmtTime(draft.savedAt)}.` + (stale ? " Someone has published since then, so keeping them would replace that newer version when you publish." : ""),
      "Keep my changes", "Start from the live version");
    if (keep) S.program = draft.program; else localStorage.removeItem("hp-draft");
  }
  renderTab(); status(); schedulePreview(0);
}

function changed() {
  const dirty = !same(S.program, S.server);
  if (dirty) localStorage.setItem("hp-draft", JSON.stringify({ base: S.live?.etag || null, savedAt: Date.now(), program: S.program }));
  else localStorage.removeItem("hp-draft");
  status();
  schedulePreview();
}

function fmtTime(t) { return t ? new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""; }

function status() {
  const dirty = !same(S.program, S.server);
  const el = $("#status"); el.replaceChildren();
  el.append(S.live ? h("span", {}, "Live version published ", h("b", { text: fmtTime(S.live.modified) }), ` · ${S.archives.length} earlier version${S.archives.length === 1 ? "" : "s"} saved`) : "Nothing published yet");
  if (dirty) el.append(h("span", { class: "error" }, " · Unpublished changes"));
  $("#btn-discard").hidden = !dirty;
  const blocked = (S.report?.overflow || []).length > 0;
  $("#btn-publish").disabled = S.busy || blocked;
  $("#btn-preview").disabled = S.busy;
}

function notice(kind, ...content) {
  const el = $("#notice");
  if (!kind) { el.hidden = true; return; }
  el.className = `notice ${kind}`; el.replaceChildren(...content); el.hidden = false;
}

// ---------------------------------------------------------------- modal
function ask(title, body, okLabel = "OK", cancelLabel = "Cancel") {
  return new Promise((resolve) => {
    $("#modal-title").textContent = title;
    const b = $("#modal-body"); b.replaceChildren(...(typeof body === "string" ? [h("p", { text: body })] : [body]));
    $("#modal-ok").textContent = okLabel; $("#modal-cancel").textContent = cancelLabel;
    $("#modal").hidden = false; $("#modal-ok").focus();
    const done = (v) => { $("#modal").hidden = true; $("#modal-ok").onclick = $("#modal-cancel").onclick = null; resolve(v); };
    $("#modal-ok").onclick = () => done(true); $("#modal-cancel").onclick = () => done(false);
  });
}

// ---------------------------------------------------------------- form helpers
function text(obj, key, label, { multiline = false, hint, placeholder, rows } = {}) {
  const input = multiline ? h("textarea", { rows: rows || 2, placeholder }) : h("input", { type: "text", placeholder });
  input.value = obj[key] ?? "";
  // Text boxes grow with their content, so long name lists are never cut off.
  const fit = () => { if (multiline) { input.style.height = "auto"; input.style.height = input.scrollHeight + 2 + "px"; } };
  input.addEventListener("input", () => { obj[key] = input.value; fit(); changed(); });
  if (multiline) requestAnimationFrame(fit);
  return h("div", {}, h("label", { class: "field" }, h("span", { text: label }), input), hint ? h("p", { class: "hint", text: hint }) : null);
}

function check(obj, key, label, { rerender = false } = {}) {
  const box = h("input", { type: "checkbox" }); box.checked = !!obj[key];
  box.addEventListener("change", () => { if (box.checked) obj[key] = true; else delete obj[key]; changed(); if (rerender) renderTab(); });
  return h("label", { class: "check" }, box, label);
}

// A reorderable list of cards. opts: title(item) -> string, body(item, i) -> Node, make() -> new item, addLabel, tools(item, i) -> [Node]
function list(arr, opts) {
  const wrap = h("div");
  arr.forEach((item, i) => {
    const up = h("button", { class: "icon-btn", title: "Move up", "aria-label": "Move up", type: "button", onclick: () => { [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]; changed(); renderTab(); } }, "↑");
    const down = h("button", { class: "icon-btn", title: "Move down", "aria-label": "Move down", type: "button", onclick: () => { [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]]; changed(); renderTab(); } }, "↓");
    const rm = h("button", { class: "icon-btn remove", title: "Remove", "aria-label": "Remove", type: "button", onclick: () => {
      const [removed] = arr.splice(i, 1); S.undo = { arr, i, item: removed }; changed(); renderTab();
      notice("warn", `Removed “${opts.title(removed) || "item"}”. `, h("button", { class: "btn small", type: "button", onclick: () => { const u = S.undo; if (u) { u.arr.splice(u.i, 0, u.item); S.undo = null; changed(); renderTab(); notice(null); } } }, "Undo"));
    } }, "✕");
    up.disabled = i === 0; down.disabled = i === arr.length - 1;
    wrap.append(h("div", { class: `card${opts.sub ? " sub" : ""}` },
      h("div", { class: "card-head" }, h("span", { class: "grow", text: opts.title(item) || "(untitled)" }), h("span", { class: "tools" }, ...(opts.tools ? opts.tools(item, i) : []), up, down, rm)),
      opts.body(item, i)));
  });
  wrap.append(h("div", { class: "add" }, h("button", { class: "btn small", type: "button", onclick: () => { arr.push(opts.make()); changed(); renderTab(); } }, `+ ${opts.addLabel}`)));
  return wrap;
}

const groupTitle = (title, ...right) => h("div", { class: "group-title" }, h("h3", { text: title }), ...right);

// ---------------------------------------------------------------- uploads
const ACCEPT = { page: ".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg", score: ".pdf,application/pdf" };

function sourceToggle(slot, options) {
  const page = S.program.pages[slot] ||= { mode: options[0][0] };
  return h("div", { class: "source", role: "group" }, ...options.map(([mode, label]) =>
    h("button", { type: "button", "aria-pressed": String(page.mode === mode), onclick: () => { page.mode = mode; changed(); renderTab(); } }, label)));
}

function uploadBox(slot, what) {
  const page = S.program.pages[slot];
  const input = h("input", { type: "file", accept: slot === "score" ? ACCEPT.score : ACCEPT.page });
  const msg = h("p", { class: "hint" });
  input.addEventListener("change", async () => {
    const f = input.files[0]; if (!f) return;
    const type = f.type || (f.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "");
    if (!["application/pdf", "image/png", "image/jpeg"].includes(type) || (slot === "score" && type !== "application/pdf")) { msg.textContent = slot === "score" ? "Choose a PDF." : "Choose a PDF, PNG or JPG."; return; }
    if (f.size > 4_500_000) { msg.textContent = "That file is over 4.5 MB. Export a smaller copy and try again."; return; }
    msg.replaceChildren(h("span", { class: "spinner" }), "Uploading…"); input.disabled = true;
    try {
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = rej; r.readAsDataURL(f); });
      const { upload } = await api("upload", { name: f.name, type, data });
      page.upload = upload; page.mode = "upload";
      if (type.startsWith("image/")) S.previewUrls[upload.key] = URL.createObjectURL(f);
      changed(); renderTab();
    } catch (e) { msg.textContent = e.message; input.disabled = false; }
  });
  return h("div", { class: "upload-box" },
    page.upload ? h("p", {}, "Using ", h("span", { class: "file-name", text: page.upload.name }), ". Choose another file to replace it.") : h("p", { text: `No file yet. Choose the ${what} to use.` }),
    input, msg,
    slot !== "score" ? h("p", { class: "hint", text: "A PDF or a picture (PNG/JPG) of the whole page. It's used exactly as uploaded. To change its text, switch back to “Edit text”." }) : h("p", { class: "hint", text: "Every page of this PDF goes after the lyrics, exactly as uploaded." }));
}

// ---------------------------------------------------------------- tabs
const tabs = {
  front() {
    const P = S.program, f = P.front;
    const out = [sourceToggle("front", [["edit", "Edit text"], ["upload", "Use an uploaded file"]])];
    if (P.pages.front.mode === "upload") return [...out, uploadBox("front", "front page")];
    out.push(groupTitle("Heading"), text(f, "kicker", "Small line above the title"), text(f, "title", "Title"),
      text(f, "intro", "Welcome note", { multiline: true, hint: "Put *stars* around words to show them in red, like *Audience song*." }));
    out.push(groupTitle("Program"), list(f.sections, {
      title: (s) => s.label, addLabel: "Add a section (like Prelude)", make: () => ({ label: "New section", items: [] }),
      body: (sec) => h("div", {}, text(sec, "label", "Section name"), list(sec.items, {
        sub: true, title: (it) => [it.num, it.title].filter(Boolean).join("  "), addLabel: "Add an item", make: () => ({ num: "", title: "New item", sub: "" }),
        body: (it) => h("div", {},
          h("div", { class: "row num-title" }, text(it, "num", "Number", { placeholder: "♪" }), text(it, "title", "Title")),
          it.audience ? text(it, "tag", "Red line above the title", { placeholder: "Audience song" }) : null,
          text(it, "sub", "Performers (grey line)"),
          text(it, "cue", "Red note (italic)", { placeholder: "Everyone joins on verse 3" }),
          h("div", {}, check(it, "audience", "Audience song (red number and label)", { rerender: true }), check(it, "columnBreak", "Start the right-hand column here"))),
      })),
    }));
    out.push(h("p", { class: "hint", text: "Use ♪ as the number for prelude and postlude pieces." }));
    return out;
  },

  back() {
    const P = S.program, b = P.back;
    const out = [sourceToggle("back", [["edit", "Edit text"], ["upload", "Use an uploaded file"]])];
    if (P.pages.back.mode === "upload") return [...out, uploadBox("back", "back page")];
    out.push(groupTitle("Sing Along box"), text(b, "singAlongTitle", "Heading"), text(b, "qrCaption", "Words under the QR code"),
      h("p", { class: "hint", text: "The QR code always opens ckearl.com/hc26, so it never needs changing." }),
      list(b.singAlong, { sub: true, title: (r) => [r.num, r.title].filter(Boolean).join("  "), addLabel: "Add a song", make: () => ({ num: "", title: "New song" }),
        body: (r) => h("div", { class: "row three" }, text(r, "num", "Hymn #", { placeholder: "♪" }), text(r, "title", "Song"), text(r, "note", "Note", { placeholder: "verse 3" })) }));
    const twoCols = (cols, name) => h("div", { class: "cols-2" }, ...[0, 1].map((c) => h("div", {}, h("p", { class: "col-label", text: c === 0 ? "Left column" : "Right column" }),
      list(cols[c], { sub: true, title: (g) => g.label, addLabel: `Add to the ${c === 0 ? "left" : "right"}`, make: () => ({ label: "New group", text: "" }),
        tools: (g, i) => [h("button", { class: "icon-btn", type: "button", title: `Move to the ${c === 0 ? "right" : "left"} column`, "aria-label": `Move to the ${c === 0 ? "right" : "left"} column`,
          onclick: () => { cols[c].splice(i, 1); cols[1 - c].push(g); changed(); renderTab(); } }, c === 0 ? "→" : "←")],
        body: (g) => h("div", {}, text(g, "label", "Heading (small capitals)"), text(g, "text", "Names", { multiline: true, rows: 3 })) }))));
    out.push(groupTitle("Thanks"), text(b, "thanksTitle", "Heading"), twoCols(b.thanks, "thanks"));
    out.push(groupTitle("Orchestra"), text(b, "orchestraTitle", "Heading"), twoCols(b.orchestra, "orchestra"));
    out.push(groupTitle("Bottom of the page"), text(b, "closing", "Closing note (italic)", { multiline: true }), text(b, "footer", "Footer in the frame"));
    return out;
  },

  lyrics() {
    const L = S.program.lyrics;
    return [
      groupTitle("Lyrics pages"),
      text(L, "kicker", "Small line above the title"), text(L, "title", "Title"),
      text(L, "intro", "Intro line", { hint: "Put *stars* around words to show them in red." }),
      text(L, "sectionLabel", "Label above the first song"), text(L, "continuedLabel", "Label on the following pages"),
      groupTitle("Songs"),
      h("p", { class: "hint", text: "Songs flow onto as many pages as they need, in this order. Type {scorePage} to show the page where the sheet music starts." }),
      list(L.songs, {
        title: (s) => [s.num, s.title].filter(Boolean).join("  "), addLabel: "Add a song", make: () => ({ num: "", title: "New song", verses: [{ n: "1", text: "" }] }),
        body: (s) => h("div", {},
          h("div", { class: "row num-title" }, text(s, "num", "Hymn #", { placeholder: "♪" }), text(s, "title", "Title")),
          text(s, "cue", "Red note (italic)", { placeholder: "Everyone joins on verse 3" }),
          list(s.verses, { sub: true, title: (v) => (v.chorus ? "Chorus" : v.n ? `Verse ${v.n}` : "Verse"), addLabel: "Add a verse or chorus", make: () => ({ n: String(s.verses.filter((v) => !v.chorus).length + 1), text: "" }),
            body: (v) => h("div", {}, h("div", { class: "row num-title" }, v.chorus ? h("span") : text(v, "n", "Verse #"), h("div", {}, check(v, "chorus", "This is the chorus", { rerender: true }))),
              text(v, "text", "Words (one line per line)", { multiline: true, rows: Math.min(10, (v.text || "").split("\n").length + 1) })) })),
      }),
    ];
  },

  score() {
    const P = S.program;
    const out = [groupTitle("Sheet music"), sourceToggle("score", [["upload", "Include a PDF"], ["none", "No sheet music"]])];
    if (P.pages.score.mode === "upload") out.push(uploadBox("score", "sheet music PDF"));
    return out;
  },
};

function renderTab() {
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === S.tab));
  const panel = $("#panel"); const top = panel.scrollTop;
  panel.replaceChildren(...tabs[S.tab]());
  panel.scrollTop = top;
}
// Show the page being edited in the preview.
const scrollPreview = (slot) => S.previewReady && $("#preview").contentWindow.postMessage({ type: "scrollTo", slot }, location.origin);
for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => { S.tab = b.dataset.tab; $("#panel").scrollTop = 0; renderTab(); scrollPreview(S.tab); });

// ---------------------------------------------------------------- live preview
let previewTimer, renderId = 0;
function schedulePreview(ms = 250) { clearTimeout(previewTimer); previewTimer = setTimeout(renderPreview, ms); }

async function imageUploads() {
  const out = {};
  for (const slot of ["front", "back"]) {
    const p = S.program.pages[slot];
    if (p?.mode !== "upload" || !p.upload?.type?.startsWith("image/")) continue;
    if (!S.previewUrls[p.upload.key]) { try { S.previewUrls[p.upload.key] = (await api("file", { key: p.upload.key })).url; } catch { continue; } }
    out[slot] = { type: p.upload.type, url: S.previewUrls[p.upload.key] };
  }
  return out;
}

async function renderPreview() {
  if (!S.previewReady || !S.program) return;
  const frame = $("#preview").contentWindow;
  frame.postMessage({ type: "render", id: ++renderId, program: S.program, opts: { uploads: await imageUploads(), placeholders: true } }, location.origin);
}

addEventListener("message", (e) => {
  if (e.origin !== location.origin || !e.data) return;
  if (e.data.type === "print-ready") { S.previewReady = true; renderPreview(); }
  if (e.data.type === "rendered" && e.data.id === renderId) {
    S.report = e.data.report;
    const pages = S.report.pages.length + (S.program.pages.score?.mode === "upload" ? 1 : 0);
    $("#preview-info").textContent = `${S.report.pages.length} program pages` + (S.report.scorePage ? ` · sheet music from page ${S.report.scorePage}` : "");
    if (S.report.overflow.length) notice("bad", "Something doesn't fit, so publishing is paused: ", S.report.overflow.join("; "), ". Shorten it, or move items between columns.");
    else if ($("#notice").classList.contains("bad") && !S.busy) notice(null);
    status();
  }
});

// ---------------------------------------------------------------- actions
$("#btn-discard").addEventListener("click", async () => {
  if (!(await ask("Discard your changes?", "This goes back to the version that's live now.", "Discard changes"))) return;
  S.program = clone(S.server); localStorage.removeItem("hp-draft"); renderTab(); changed(); notice(null);
});

$("#btn-preview").addEventListener("click", async () => {
  const win = window.open("", "_blank");
  if (win) { win.document.title = "Building preview…"; win.document.body.style.font = "16px system-ui"; win.document.body.textContent = "Building the PDF preview…"; }
  S.busy = true; status(); notice("warn", h("span", { class: "spinner" }), "Building the PDF preview…");
  try {
    const r = await api("preview", { program: S.program });
    if (win) win.location = r.url; else window.open(r.url, "_blank");
    notice(r.overflow.length ? "bad" : "ok", r.overflow.length ? "Preview built, but something doesn't fit: " + r.overflow.join("; ") : `Preview opened in a new tab (${r.pageCount} pages). Nothing has been published.`);
  } catch (e) { if (win) win.close(); notice("bad", "Couldn't build the preview: " + e.message); }
  finally { S.busy = false; status(); }
});

$("#btn-publish").addEventListener("click", async () => {
  const ok = await ask("Publish this program?",
    h("div", {}, h("p", {}, "Everyone who scans the QR code or opens ", h("b", { text: S.publicUrl.replace("https://", "") }), " will see this version."),
      h("p", { class: "muted", text: "The current version is saved first, so it can be brought back." })), "Publish");
  if (!ok) return;
  S.busy = true; status(); notice("warn", h("span", { class: "spinner" }), "Publishing… this takes about 10 seconds.");
  try {
    const r = await api("publish", { program: S.program, expectEtag: S.live?.etag });
    S.server = clone(S.program); localStorage.removeItem("hp-draft");
    const data = await api("load"); S.live = data.live; S.archives = data.archives || [];
    notice("ok", "Published! ", h("a", { href: S.publicUrl, target: "_blank", rel: "noopener", text: S.publicUrl.replace("https://", "") }), ` now shows this version (${r.pageCount} pages).` + (r.archived ? " The previous version was saved." : ""));
  } catch (e) { notice("bad", "Not published: " + e.message); }
  finally { S.busy = false; status(); }
});

// ---------------------------------------------------------------- boot
(async () => {
  const pw = sessionStorage.getItem("hp-pw");
  if (pw) { try { await login(pw); return; } catch { sessionStorage.removeItem("hp-pw"); } }
  $("#login").hidden = false; $("#password").focus();
})();
