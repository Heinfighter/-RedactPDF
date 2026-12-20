// PDF engine for the phone app: unlock, find sensitive text, redact.
// Runs entirely in the browser with MuPDF (WebAssembly). Nothing is uploaded.
// The detection rules mirror redact_pdf.py.

import * as mupdf from "./lib/mupdf/mupdf.js";

export const CATEGORIES = ["name", "email", "phone", "account", "card", "iban", "ssn"];

// ---------------------------------------------------------------------------
// Detection patterns (same as redact_pdf.py)
// ---------------------------------------------------------------------------

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Needs separators between digit groups, so plain amounts aren't matched.
const PHONE_RE = /(?<![\w.,])(?:\+\d{1,3}[ .-]?)?(?:\(\d{1,4}\)[ .-]?)?\d{2,4}[ .-]\d{3,4}(?:[ .-]\d{3,4})?(?![\w.,]\d)/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const CARD_RE = /\b(?:\d[ -]?){12,18}\d\b/g;
const IBAN_RE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g;
// Only the number after the label (group 1) is redacted. "d" flag = match indices.
const ACCOUNT_RE = /\b(?:account|acct|a\/c|customer|client|member|policy|sort\s*code|routing)\s*(?:no\.?|number|num|#|id)?\s*[:#.]?\s*([0-9][0-9 -]{3,}[0-9])/gid;

const WORD_CHAR = "[\\p{L}\\p{N}_]";
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function luhnOk(number) {
  const digits = [...number].filter((c) => c >= "0" && c <= "9").map(Number);
  if (digits.length < 13 || digits.length > 19) return false;
  let total = 0;
  digits.reverse().forEach((d, i) => {
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    total += d;
  });
  return total % 10 === 0;
}

/** Find sensitive text. Returns [{category, start, end, text}] (character offsets). */
export function findSensitive(text, names, categories = CATEGORIES) {
  const found = [];
  const add = (category, start, end) => found.push({ category, start, end });
  const each = (re, fn) => { for (const m of text.matchAll(re)) fn(m); };

  each(EMAIL_RE, (m) => add("email", m.index, m.index + m[0].length));
  each(SSN_RE, (m) => add("ssn", m.index, m.index + m[0].length));
  each(IBAN_RE, (m) => add("iban", m.index, m.index + m[0].length));
  each(ACCOUNT_RE, (m) => add("account", m.indices[1][0], m.indices[1][1]));
  each(CARD_RE, (m) => { if (luhnOk(m[0])) add("card", m.index, m.index + m[0].length); });
  // Phone last, skipping digits already inside a card, IBAN, etc.
  const claimed = found.slice();
  each(PHONE_RE, (m) => {
    const s = m.index, e = m.index + m[0].length;
    if (!claimed.some((f) => s < f.end && f.start < e)) add("phone", s, e);
  });
  // Names and custom terms: whole words only, any case ("Ann" not in "Annual").
  for (const name of names) {
    if (!name.trim()) continue;
    const re = new RegExp(`(?<!${WORD_CHAR})${escapeRe(name.trim())}(?!${WORD_CHAR})`, "giu");
    each(re, (m) => add("name", m.index, m.index + m[0].length));
  }

  const wanted = new Set(categories);
  const seen = new Set();
  return found
    .filter((f) => wanted.has(f.category))
    .filter((f) => {
      const key = `${f.category}:${f.start}:${f.end}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.start - b.start)
    .map((f) => ({ ...f, text: text.slice(f.start, f.end) }));
}

// ---------------------------------------------------------------------------
// Page text with the position of every character
// ---------------------------------------------------------------------------

/** Page text plus, for each UTF-16 code unit, its quad and line (null for line breaks). */
function pageText(page) {
  const stext = page.toStructuredText("preserve-whitespace");
  let text = "";
  const boxes = [];
  let line = 0;
  stext.walk({
    onChar(c, _origin, _font, _size, quad) {
      text += c;
      for (let i = 0; i < c.length; i++) boxes.push({ quad, line });
    },
    endLine() {
      text += "\n";
      boxes.push(null);
      line++;
    },
  });
  stext.destroy?.();
  return { text, boxes };
}

/** One rectangle per line covered by text[start:end] (solid, no gaps between words). */
function rangeRects(boxes, start, end) {
  const byLine = new Map();
  for (let i = start; i < end; i++) {
    const b = boxes[i];
    if (!b) continue;
    const q = b.quad;
    const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
    const r = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const cur = byLine.get(b.line);
    byLine.set(b.line, cur
      ? [Math.min(cur[0], r[0]), Math.min(cur[1], r[1]), Math.max(cur[2], r[2]), Math.max(cur[3], r[3])]
      : r);
  }
  return [...byLine.values()].filter((r) => r[2] > r[0] && r[3] > r[1]);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export class WrongPasswordError extends Error {}
export class LockedError extends Error {}

function open(bytes) {
  try {
    return mupdf.Document.openDocument(bytes, "application/pdf");
  } catch {
    throw new Error("Can't read this PDF. It may be damaged or not a real PDF.");
  }
}

/** True if the PDF needs a password to open. */
export function isLocked(bytes) {
  const doc = open(bytes);
  try { return doc.needsPassword(); } finally { doc.destroy(); }
}

/** Return the PDF without its password. Throws WrongPasswordError. */
export function unlock(bytes, password) {
  const doc = open(bytes);
  try {
    if (!doc.needsPassword()) return bytes;
    if (!doc.authenticatePassword(password)) throw new WrongPasswordError("Wrong password. Try again.");
    return doc.asPDF().saveToBuffer("decrypt").asUint8Array().slice();
  } finally {
    doc.destroy();
  }
}

/**
 * Find (and, with write=true, redact) sensitive information.
 * Returns {result, bytes}; bytes is the redacted PDF when write=true.
 */
export function redact(bytes, { names = [], categories = CATEGORIES, write = false } = {}) {
  const doc = open(bytes);
  try {
    if (doc.needsPassword()) throw new LockedError("This PDF is password-protected. Unlock it first.");
    const pdf = doc.asPDF();
    if (!pdf) throw new Error("This file isn't a PDF.");
    const result = { counts: {}, matches: [], unreadPages: [], pageCount: pdf.countPages() };

    for (let i = 0; i < result.pageCount; i++) {
      const page = pdf.loadPage(i);
      try {
        const { text, boxes } = pageText(page);
        if (!text.trim()) { result.unreadPages.push(i + 1); continue; }
        let redactions = 0;
        for (const m of findSensitive(text, names, categories)) {
          const rects = rangeRects(boxes, m.start, m.end);
          if (!rects.length) continue;
          if (write) {
            for (const r of rects) page.createAnnotation("Redact").setRect(r);
            redactions += rects.length;
          }
          result.counts[m.category] = (result.counts[m.category] || 0) + 1;
          result.matches.push({ category: m.category, text: m.text, page: i + 1 });
        }
        if (redactions) {
          // Delete covered text, black out covered image pixels, draw black boxes.
          page.applyRedactions(true, mupdf.PDFPage.REDACT_IMAGE_PIXELS,
            mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE);
        }
      } finally {
        page.destroy?.();
      }
    }

    if (!write) return { result };

    // Document properties and XMP metadata can also hold names.
    for (const key of ["Title", "Author", "Subject", "Keywords", "Creator", "Producer"]) {
      pdf.setMetaData(`info:${key}`, "");
    }
    const root = pdf.getTrailer().get("Root");
    if (root && root.get("Metadata") && !root.get("Metadata").isNull?.()) root.delete("Metadata");

    const out = pdf.saveToBuffer("garbage=4,compress,decrypt").asUint8Array().slice();
    return { result, bytes: out };
  } finally {
    doc.destroy();
  }
}

/** Render pages to PNG blobs for on-screen checking. */
export function renderPages(bytes, { maxPages = 30, width = 900 } = {}) {
  const doc = open(bytes);
  const images = [];
  try {
    const n = Math.min(doc.countPages(), maxPages);
    for (let i = 0; i < n; i++) {
      const page = doc.loadPage(i);
      try {
        const [x0, , x1] = page.getBounds();
        const zoom = Math.min(2.5, width / Math.max(1, x1 - x0));
        const pix = page.toPixmap(mupdf.Matrix.scale(zoom, zoom), mupdf.ColorSpace.DeviceRGB, false, true);
        images.push(new Blob([pix.asPNG().slice()], { type: "image/png" }));
        pix.destroy?.();
      } finally {
        page.destroy?.();
      }
    }
    return { images, total: doc.countPages() };
  } finally {
    doc.destroy();
  }
}

/** "Jane Doe Policy.pdf" -> "Policy_redacted.pdf" (names removed if asked). */
export function outputName(filename, names, stripNames) {
  let stem = filename.replace(/\.pdf$/i, "");
  if (stripNames) {
    for (const name of [...names].sort((a, b) => b.length - a.length)) {
      if (!name.trim()) continue;
      stem = stem.replace(new RegExp(`(?<!${WORD_CHAR})${escapeRe(name.trim())}(?!${WORD_CHAR})`, "giu"), "");
    }
    stem = stem.replace(/\s{2,}/g, " ").replace(/^[\s\-_+,.]+|[\s\-_+,.]+$/g, "") || "document";
  }
  return `${stem}_redacted.pdf`;
}
