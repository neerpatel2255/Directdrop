const downloads = new Map();

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);

self.addEventListener("message", (event) => {
  const { type, id, name } = event.data ?? {};
  const port = event.ports[0];
  if (
    type !== "download" ||
    !port ||
    !/^[0-9a-f-]{36}$/.test(id) ||
    typeof name !== "string"
  )
    return;
  const timer = setTimeout(() => {
    downloads.delete(id);
    port.close();
  }, 7000);
  downloads.set(id, { name, port, timer });
  port.postMessage("ready");
});

self.addEventListener("fetch", (event) => {
  const { origin, pathname: path } = new URL(event.request.url);
  if (origin !== self.location.origin || !path.startsWith("/_download/"))
    return;
  const id = path.slice("/_download/".length);
  const entry = downloads.get(id);
  if (!entry) {
    event.respondWith(new Response("Download expired", { status: 404 }));
    return;
  }
  downloads.delete(id);
  clearTimeout(entry.timer);
  const { name, port } = entry;
  let ready;
  const stream = new ReadableStream(
    {
      start(controller) {
        port.onmessage = ({ data }) => {
          if (data.type === "chunk") controller.enqueue(data.bytes);
          if (data.type === "end") {
            controller.close();
            port.close();
          }
          if (data.type === "abort") {
            controller.error(new Error("Transfer stopped"));
            port.close();
          }
          ready?.();
        };
      },
      pull() {
        return new Promise((resolve) => {
          ready = resolve;
          port.postMessage("pull");
        });
      },
      cancel() {
        port.postMessage("canceled");
        port.close();
        ready?.();
      },
    },
    { highWaterMark: 0 },
  );
  const encoded = encodeURIComponent(name.toWellFormed()).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16)}`,
  );
  event.respondWith(
    new Response(stream, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''${encoded}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    }),
  );
});
