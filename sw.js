// Lets phones install the tracker as an app. It caches nothing on purpose:
// the data lives on the PC, so every request goes straight to the server and
// the app never shows stale numbers.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => e.respondWith(fetch(e.request)));
