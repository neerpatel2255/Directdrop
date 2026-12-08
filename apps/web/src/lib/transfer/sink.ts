import { BLOB_LIMIT } from "./protocol";

export interface Sink {
  write: (bytes: Uint8Array<ArrayBuffer>) => Promise<void>;
  close: () => Promise<void>;
  abort: () => Promise<void>;
}

declare global {
  interface Window {
    showSaveFilePicker?: (options: {
      suggestedName: string;
    }) => Promise<FileSystemFileHandle>;
  }
}

let registration: Promise<ServiceWorkerRegistration> | undefined;

export function prepareDownloads() {
  if ("serviceWorker" in navigator && !registration) {
    registration = navigator.serviceWorker.register("/sw.js");
    void registration.catch(() => {
      registration = undefined;
    });
  }
}

function download(href: string, name: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

function blobSink(name: string): Sink {
  let chunks: Uint8Array<ArrayBuffer>[] = [];
  return {
    async write(bytes) {
      chunks.push(bytes);
    },
    async close() {
      const url = URL.createObjectURL(
        new Blob(chunks, { type: "application/octet-stream" }),
      );
      chunks = [];
      download(url, name);
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    },
    async abort() {
      chunks = [];
    },
  };
}

async function nativeSink(name: string): Promise<Sink> {
  const handle = await window.showSaveFilePicker!({ suggestedName: name });
  const writable = await handle.createWritable();
  return {
    write: (bytes) => writable.write(bytes),
    close: () => writable.close(),
    abort: () => writable.abort(),
  };
}

function controlledWorker(signal: AbortSignal) {
  const manager = navigator.serviceWorker;
  if (manager.controller) return Promise.resolve(manager.controller);
  return new Promise<ServiceWorker>((resolve, reject) => {
    const clean = () => {
      manager.removeEventListener("controllerchange", ready);
      signal.removeEventListener("abort", abort);
      window.clearTimeout(timer);
    };
    const ready = () => {
      if (!manager.controller) return;
      clean();
      resolve(manager.controller);
    };
    const abort = () => {
      clean();
      reject(new Error("Download service is unavailable."));
    };
    const timer = window.setTimeout(abort, 2500);
    manager.addEventListener("controllerchange", ready);
    signal.addEventListener("abort", abort, { once: true });
    ready();
  });
}

async function workerSink(name: string, signal: AbortSignal): Promise<Sink> {
  prepareDownloads();
  if (!registration) throw new Error("Streamed downloads are unavailable.");
  await registration;
  signal.throwIfAborted();
  const worker = await controlledWorker(signal);
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const { port1, port2 } = new MessageChannel();
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.title = "File download";
  frame.src = `/_download/${id}`;
  let requested = false;
  let ended = false;
  let waiter: (() => void) | undefined;
  const wake = () => {
    waiter?.();
    waiter = undefined;
  };
  const finish = (type: "end" | "abort") => {
    if (ended) return;
    ended = true;
    signal.removeEventListener("abort", abort);
    port1.postMessage({ type });
    port1.close();
    if (type === "abort") frame.remove();
    else window.setTimeout(() => frame.remove(), 1000);
    wake();
  };
  const abort = () => finish("abort");
  signal.addEventListener("abort", abort, { once: true });
  port1.onmessage = ({ data }) => {
    if (data === "ready") document.body.append(frame);
    if (data === "pull") {
      requested = true;
      wake();
    }
    if (data === "canceled") finish("abort");
  };
  worker.postMessage({ type: "download", id, name }, [port2]);
  const available = async () => {
    if (!requested && !ended)
      await new Promise<void>((resolve) => {
        waiter = resolve;
      });
    if (ended) throw new Error("Download canceled.");
  };
  const timer = window.setTimeout(abort, 6000);
  try {
    await available();
  } finally {
    window.clearTimeout(timer);
  }
  return {
    async write(bytes) {
      await available();
      requested = false;
      port1.postMessage({ type: "chunk", bytes }, [bytes.buffer]);
    },
    async close() {
      await available();
      finish("end");
    },
    async abort() {
      abort();
    },
  };
}

async function privateDiskSink(name: string): Promise<Sink> {
  if (!navigator.storage?.getDirectory)
    throw new Error("Local disk storage is unavailable.");
  const directory = await navigator.storage.getDirectory();
  const temp = `directdrop-${crypto.randomUUID()}`;
  const handle = await directory.getFileHandle(temp, { create: true });
  let writable: FileSystemWritableFileStream;
  try {
    writable = await handle.createWritable();
  } catch (error) {
    await directory.removeEntry(temp).catch(() => {});
    throw error;
  }
  const remove = () => directory.removeEntry(temp).catch(() => {});
  return {
    write: (bytes) => writable.write(bytes),
    async close() {
      await writable.close();
      const url = URL.createObjectURL(await handle.getFile());
      download(url, name);
      window.setTimeout(() => {
        URL.revokeObjectURL(url);
        void remove();
      }, 120_000);
    },
    async abort() {
      await writable.abort().catch(() => {});
      await remove();
    },
  };
}

export async function openSink(
  name: string,
  size: number,
  signal: AbortSignal,
  pickLocation: boolean,
): Promise<Sink> {
  if (pickLocation && window.showSaveFilePicker) return nativeSink(name);
  if (size <= BLOB_LIMIT) return blobSink(name);
  try {
    return await workerSink(name, signal);
  } catch {
    signal.throwIfAborted();
    return privateDiskSink(name);
  }
}
