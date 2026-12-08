import { TransferHash } from "./hash";
import { FRAME_BATCH, WINDOW_FRAMES, readFrame } from "./protocol";
import type { FileOffer } from "./protocol";
import type { Sink } from "./sink";

type ErrorKind = "disk" | "hash" | "protocol";

export class Receiver {
  private hash = new TransferHash();
  private queue: Uint8Array<ArrayBuffer>[] = [];
  private count = 0;
  private written = 0;
  private receivedBytes = 0;
  private writtenBytes = 0;
  private writing = false;
  private completing = false;
  private closed = false;
  private expectedHash?: string;

  constructor(
    private offer: FileOffer,
    private sink: Sink,
    private onCredit: (through: number, bytes: number) => void,
    private onFinish: (error?: ErrorKind) => void,
  ) {}

  receive(frame: ArrayBuffer) {
    if (this.closed) return;
    let data: ReturnType<typeof readFrame>;
    try {
      data = readFrame(frame);
    } catch {
      this.fail("protocol");
      return;
    }
    if (data.fileIndex !== this.offer.id) return;
    if (
      data.chunkIndex !== this.count ||
      this.count - this.written >= WINDOW_FRAMES ||
      this.receivedBytes + data.payload.byteLength > this.offer.size
    ) {
      this.fail("protocol");
      return;
    }
    this.count++;
    this.receivedBytes += data.payload.byteLength;
    this.queue.push(data.payload);
    if (
      this.queue.length >= FRAME_BATCH ||
      this.receivedBytes === this.offer.size
    )
      void this.drain();
  }

  complete(sha256: string) {
    this.expectedHash = sha256;
    void this.finishIfReady();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.queue = [];
    this.hash.close();
    void this.sink.abort().catch(() => {});
  }

  private fail(reason: ErrorKind) {
    if (this.closed) return;
    this.close();
    this.onFinish(reason);
  }

  private async drain() {
    if (this.writing || this.closed) return;
    this.writing = true;
    try {
      while (
        !this.closed &&
        (this.queue.length >= FRAME_BATCH ||
          (this.receivedBytes === this.offer.size && this.queue.length))
      ) {
        const parts = this.queue.splice(0, FRAME_BATCH);
        const length = parts.reduce(
          (total, bytes) => total + bytes.byteLength,
          0,
        );
        const merged = new Uint8Array(length);
        let offset = 0;
        for (const part of parts) {
          merged.set(part, offset);
          offset += part.byteLength;
        }
        const hashBytes = merged.buffer.slice(0);
        await Promise.all([
          this.sink.write(merged),
          this.hash.request({ type: "update", bytes: hashBytes }, [hashBytes]),
        ]);
        if (this.closed) return;
        this.written += parts.length;
        this.writtenBytes += length;
        this.onCredit(this.written, this.writtenBytes);
      }
    } catch {
      this.fail("disk");
    } finally {
      this.writing = false;
      void this.finishIfReady();
    }
  }

  private async finishIfReady() {
    if (
      this.closed ||
      this.completing ||
      this.writing ||
      !this.expectedHash ||
      this.writtenBytes !== this.offer.size
    )
      return;
    this.completing = true;
    try {
      const digest = await this.hash.request({ type: "digest" });
      if (this.closed) return;
      if (digest.sha256 !== this.expectedHash) {
        this.fail("hash");
        return;
      }
      await this.sink.close();
      if (this.closed) return;
      this.hash.close();
      this.closed = true;
      this.onFinish();
    } catch {
      this.fail("disk");
    }
  }
}
