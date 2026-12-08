import type { HashRequest, HashResponse } from "../workers/hash.worker";

export class TransferHash {
  private worker = new Worker(
    new URL("../workers/hash.worker.ts", import.meta.url),
    { type: "module" },
  );
  private pending = new Map<
    number,
    { resolve: (data: HashResponse) => void; reject: (error: Error) => void }
  >();
  private requestId = 0;
  private closed = false;

  constructor() {
    this.worker.onmessage = ({ data }: MessageEvent<HashResponse>) => {
      const request = this.pending.get(data.requestId);
      this.pending.delete(data.requestId);
      if (data.error) request?.reject(new Error(data.error));
      else request?.resolve(data);
    };
    this.worker.onerror = (event) => {
      event.preventDefault();
      this.close(new Error("File verification worker is unavailable."));
    };
  }

  request(message: HashRequest, transfer: Transferable[] = []) {
    if (this.closed)
      return Promise.reject(new Error("File verification worker is closed."));
    const requestId = this.requestId++;
    return new Promise<HashResponse>((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.worker.postMessage({ ...message, requestId }, transfer);
    });
  }

  close(reason = new Error("Transfer stopped.")) {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    for (const request of this.pending.values()) request.reject(reason);
    this.pending.clear();
  }
}
