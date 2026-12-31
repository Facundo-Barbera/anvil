// Shows the notifications of anvil and opens what they are about. It keeps only files whose name changes with their
// content, and never a page, an answer or anything of a session. docs/omarchy-app.md has a version that removes itself.
const KEPT = "anvil-files";
// About two releases. The oldest ones go first.
const MOST = 400;
const HEARD_WITHIN_MS = 1000;

const isKept = ({ method, url }) => {
  const { origin, pathname } = new URL(url);
  return method === "GET" && origin === location.origin && /^\/_next\/static\/(chunks|media)\//.test(pathname);
};

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

async function keep(cache, request, response) {
  await cache.put(request, response);
  const files = await cache.keys();
  await Promise.all(files.slice(0, Math.max(0, files.length - MOST)).map((file) => cache.delete(file)));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (!isKept(request)) return;
  event.respondWith(
    (async () => {
      // A browser without room for them still gets the file.
      const cache = await caches.open(KEPT).catch(() => null);
      const known = await cache?.match(request).catch(() => null);
      if (known) return known;
      const response = await fetch(request);
      if (cache && response.status === 200) event.waitUntil(keep(cache, request, response.clone()).catch(() => {}));
      return response;
    })(),
  );
});

// A window that draws its pages itself goes there without loading. Any other one, such as the sign-in, does not answer.
function goes(client, path) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => resolve(true);
    setTimeout(resolve, HEARD_WITHIN_MS, false);
    client.postMessage({ open: path }, [port2]);
  });
}

self.addEventListener("notificationclick", (event) => {
  const { path } = event.notification.data;
  event.notification.close();
  event.waitUntil(
    (async () => {
      // The one that was used last comes first.
      const [client] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (!client) return self.clients.openWindow(path);
      await client.focus().catch(() => {});
      if (!(await goes(client, path))) await client.navigate(path);
    })(),
  );
});
