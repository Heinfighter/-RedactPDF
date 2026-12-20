// Offline support: keep the app's own files on the device.
// PDFs are never sent anywhere, so they never pass through here.
// Change VERSION whenever you update any app file, so phones fetch the new copy.
const VERSION = "redactor-v2";
const FILES = [
  "./", "index.html", "app.js", "engine.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png",
  "lib/mupdf/mupdf.js", "lib/mupdf/mupdf-wasm.js", "lib/mupdf/mupdf-wasm.wasm",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((hit) => hit || fetch(event.request)),
  );
});
