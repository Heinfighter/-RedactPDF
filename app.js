// UI for the phone app. All PDF work happens in engine.js, on this device.

const LABELS = {
  name: "Names & custom terms", email: "Emails", phone: "Phone numbers",
  account: "Account & policy numbers", card: "Card numbers", iban: "IBANs", ssn: "SSNs",
};
const STORE = { names: "redactor.names", categories: "redactor.categories", strip: "redactor.stripNames" };

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null));
  return n;
};
const nextFrame = () => new Promise((r) => setTimeout(r, 30)); // let the screen update before heavy work

let engine = null;
let files = [];      // { original: File, bytes: Uint8Array, state, message, url, pw }
let outputs = [];    // blob URLs to free on the next run
let busy = false;
window.redactorState = { get files() { return files; } }; // for testing

// ---------- settings (saved on this device) ----------
function loadSettings() {
  $("names").value = localStorage.getItem(STORE.names) || "";
  const saved = JSON.parse(localStorage.getItem(STORE.categories) || "null");
  for (const c of engine.CATEGORIES) {
    const input = el("input", { type: "checkbox", value: c, checked: saved ? saved.includes(c) : true });
    input.addEventListener("change", saveSettings);
    $("categories").append(el("label", { className: "chip" }, input, LABELS[c]));
  }
  $("strip-names").checked = localStorage.getItem(STORE.strip) !== "false";
}
function saveSettings() {
  localStorage.setItem(STORE.names, $("names").value);
  localStorage.setItem(STORE.categories, JSON.stringify(selectedCategories()));
  localStorage.setItem(STORE.strip, String($("strip-names").checked));
}
const nameList = () => $("names").value.split("\n").map((s) => s.trim()).filter(Boolean);
const selectedCategories = () => [...document.querySelectorAll("#categories input:checked")].map((i) => i.value);

// ---------- status ----------
function setStatus(msg, spin = false) {
  $("status").replaceChildren(spin ? el("span", { className: "spinner" }) : "", msg);
}
function setBusy(b) {
  busy = b;
  $("preview").disabled = $("redact").disabled = b || !engine;
}

// ---------- choosing files ----------
const drop = $("drop");
$("choose").addEventListener("click", () => $("picker").click());
$("picker").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => addFiles(e.dataTransfer.files));
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

async function addFiles(list) {
  // Copy first: the picker's FileList is live and is cleared right after this call.
  for (const f of [...list]) {
    if (!f.name.toLowerCase().endsWith(".pdf") && f.type !== "application/pdf") {
      setStatus(`Skipped ${f.name}: not a PDF`); continue;
    }
    if (files.some((e) => e.original.name === f.name && e.original.size === f.size)) continue;
    const entry = { original: f, bytes: null, state: "checking", message: "" };
    files.push(entry);
    renderFiles();
    try {
      entry.bytes = new Uint8Array(await f.arrayBuffer());
      await engineReady;
      entry.state = engine.isLocked(entry.bytes) ? "locked" : "ready";
      entry.focus = entry.state === "locked";
    } catch (e) {
      entry.state = "error"; entry.message = e.message;
    }
    renderFiles();
  }
}

async function unlockFile(entry, password) {
  if (!password) { entry.message = "Enter the password."; entry.focus = true; renderFiles(); return; }
  entry.state = "unlocking"; entry.message = ""; renderFiles();
  await nextFrame();
  try {
    entry.bytes = engine.unlock(entry.bytes, password);
    entry.url = URL.createObjectURL(new Blob([entry.bytes], { type: "application/pdf" }));
    entry.state = "unlocked";
    entry.pw = null; // forget the password box and what was typed in it
  } catch (e) {
    entry.state = "locked"; entry.message = e.message; entry.focus = true;
  }
  renderFiles();
}

const TAGS = { checking: "Checking…", ready: "Ready", locked: "🔒 Password needed",
  unlocking: "Unlocking…", unlocked: "🔓 Unlocked", error: "Can't read" };
const fmtSize = (b) => b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB";

function renderFiles() {
  // Keep a half-typed password (and its focus) when the list is redrawn.
  let focusInput = document.activeElement?.type === "password" ? document.activeElement : null;
  const items = files.map((entry) => {
    const li = el("li", { className: entry.state === "locked" ? "locked" : "" },
      el("span", { className: "name", textContent: entry.original.name }),
      el("span", { className: "size", textContent: fmtSize(entry.original.size) }),
      el("span", { className: "tag " + entry.state, textContent: TAGS[entry.state] }),
      el("button", { className: "x", title: "Remove", textContent: "×", ariaLabel: "Remove", onclick: () => {
        if (entry.url) URL.revokeObjectURL(entry.url);
        files = files.filter((x) => x !== entry); renderFiles();
      } }));

    if (entry.state === "locked") {
      if (!entry.pw) {
        entry.pw = el("input", { type: "password", placeholder: "PDF password", autocomplete: "off" });
        entry.pw.addEventListener("keydown", (e) => { if (e.key === "Enter") unlockFile(entry, entry.pw.value); });
      }
      li.append(el("div", { className: "sub" }, entry.pw,
        el("button", { className: "btn primary small", type: "button", textContent: "Unlock",
          onclick: () => unlockFile(entry, entry.pw.value) }),
        entry.message ? el("span", { className: "msg", textContent: entry.message }) : null));
      if (entry.focus) { focusInput = entry.pw; entry.focus = false; entry.pw.select(); }
    } else if (entry.state === "unlocked") {
      li.append(el("div", { className: "sub" },
        el("a", { href: entry.url, download: entry.original.name, textContent: "Save unlocked copy" }),
        el("span", { className: "hint", textContent: "Same file, no password." })));
    } else if (entry.state === "error") {
      li.append(el("div", { className: "sub" }, el("span", { className: "msg", textContent: entry.message })));
    }
    return li;
  });
  $("files").replaceChildren(...items);
  if (focusInput?.isConnected) focusInput.focus();
}

// ---------- preview / redact ----------
async function run(action) {
  if (busy || !engine) return;
  if (!files.length) { setStatus("Choose at least one PDF first."); return; }
  if (files.some((e) => e.state === "checking" || e.state === "unlocking")) {
    setStatus("Still checking your files. Try again in a moment."); return;
  }
  const locked = files.filter((e) => e.state === "locked");
  if (locked.length) {
    setStatus(`Enter the password for ${locked.map((e) => e.original.name).join(", ")} first, or remove it.`);
    locked[0].focus = true; renderFiles(); return;
  }
  const ready = files.filter((e) => e.state === "ready" || e.state === "unlocked");
  if (!ready.length) { setStatus("None of the files can be read."); return; }
  const categories = selectedCategories();
  const names = nameList();
  if (!categories.length) { setStatus("Choose at least one kind of information to hide."); return; }
  if (action === "redact" && categories.includes("name") && !names.length &&
      !confirm("No names are listed, so names won't be hidden. Continue?")) return;

  saveSettings();
  outputs.forEach(URL.revokeObjectURL); outputs = [];
  $("results").replaceChildren();
  setBusy(true);
  for (const [i, entry] of ready.entries()) {
    setStatus(`${action === "preview" ? "Checking" : "Redacting"} ${entry.original.name} (${i + 1} of ${ready.length})…`, true);
    const card = el("div", { className: "result" }, el("h3", { textContent: entry.original.name }));
    $("results").append(card);
    await nextFrame();
    try {
      const { result, bytes } = engine.redact(entry.bytes, { names, categories, write: action === "redact" });
      renderSummary(card, result);
      if (action === "preview") renderMatches(card, result.matches);
      else await renderOutput(card, entry, bytes, names);
    } catch (e) {
      card.append(el("div", { className: "note err", textContent: e.message || "Something went wrong with this file." }));
    }
  }
  setBusy(false);
  setStatus(action === "preview"
    ? "Preview finished. Nothing has been changed yet."
    : "Done. Check each page below before sharing.");
}

function renderSummary(card, r) {
  const badges = el("div", { className: "badges" },
    el("span", { className: "badge", textContent: `${r.pageCount} page${r.pageCount === 1 ? "" : "s"}` }));
  for (const [cat, n] of Object.entries(r.counts)) {
    badges.append(el("span", { className: "badge" }, `${LABELS[cat]}: `, el("b", { textContent: n })));
  }
  card.append(badges);
  if (!r.matches.length) card.append(el("div", { className: "note warn", textContent: "Nothing found to hide with these settings." }));
  if (r.unreadPages.length) {
    const p = r.unreadPages;
    card.append(el("div", { className: "note err",
      textContent: `No text on page${p.length > 1 ? "s" : ""} ${p.join(", ")}: probably scanned, so NOT redacted. `
        + "Scanned pages need the PC version with OCR." }));
  }
}

const mask = (v) => v.length <= 4 ? "*".repeat(v.length) : v.slice(0, 2) + "*".repeat(v.length - 4) + v.slice(-2);

function renderMatches(card, matches) {
  if (!matches.length) return;
  const rows = matches.map((m) => {
    const td = el("td", { className: "val", textContent: mask(m.text), title: "Tap to show or hide" });
    td.onclick = () => { td.textContent = td.textContent === m.text ? mask(m.text) : m.text; };
    return el("tr", {}, el("td", { textContent: m.page }), el("td", { textContent: LABELS[m.category] }), td);
  });
  card.append(el("table", {},
    el("thead", {}, el("tr", {}, el("th", { textContent: "Page" }), el("th", { textContent: "Type" }),
      el("th", { textContent: "Will be hidden (tap to reveal)" }))),
    el("tbody", {}, ...rows)));
}

async function renderOutput(card, entry, bytes, names) {
  const name = engine.outputName(entry.original.name, names, $("strip-names").checked);
  const file = new File([bytes], name, { type: "application/pdf" });
  const url = URL.createObjectURL(file);
  outputs.push(url);
  entry.output = { name, bytes }; // for testing

  const actions = el("div", { className: "out-actions" },
    el("a", { className: "btn primary", href: url, download: name, textContent: "Save PDF" }));
  if (navigator.canShare?.({ files: [file] })) {
    actions.append(el("button", { className: "btn secondary", type: "button", textContent: "Share…",
      onclick: () => navigator.share({ files: [file], title: name }).catch(() => {}) }));
  }
  card.append(el("div", { className: "hint", textContent: name }), actions);

  // Show the redacted pages as images (phones can't show PDFs inside a page).
  await nextFrame();
  const { images, total } = engine.renderPages(bytes, { maxPages: 30, width: 900 });
  const pages = el("div", { className: "pages" });
  for (const img of images) {
    const src = URL.createObjectURL(img);
    outputs.push(src);
    pages.append(el("img", { src, alt: "Redacted page", loading: "lazy" }));
  }
  if (total > images.length) pages.append(el("p", { className: "hint", textContent: `Showing the first ${images.length} of ${total} pages. Open the saved PDF to check the rest.` }));
  card.append(pages);
}

$("preview").onclick = () => run("preview");
$("redact").onclick = () => run("redact");
$("names").addEventListener("input", saveSettings);
$("strip-names").addEventListener("change", saveSettings);

// ---------- install as an app ----------
// Chrome offers its own install dialog (beforeinstallprompt) only sometimes;
// otherwise the button shows how to install from the browser menu.
let installPrompt = null;
const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
$("install").hidden = installed;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); installPrompt = e;
});
window.addEventListener("appinstalled", () => {
  installPrompt = null; $("install").hidden = true; $("install-help").hidden = true;
});
$("install").onclick = async () => {
  if (!installPrompt) { $("install-help").hidden = !$("install-help").hidden; return; }
  const prompt = installPrompt;
  installPrompt = null;
  prompt.prompt();
  const { outcome } = await prompt.userChoice;
  if (outcome === "accepted") $("install").hidden = true;
};
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

// ---------- start ----------
const engineReady = import("./engine.js").then((mod) => {
  engine = mod;
  loadSettings();
  setBusy(false);
  setStatus("Ready.");
}).catch((e) => {
  setStatus(`Couldn't load the PDF engine (${e.message}). Check your connection and reload.`);
  throw e;
});
