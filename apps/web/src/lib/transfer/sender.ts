import { TransferHash } from "./hash";
import {
  FRAME_BATCH,
  FRAME_BYTES,
  HEADER_BYTES,
  WINDOW_FRAMES,
  waitForBuffer,
} from "./protocol";

export class Sender {
  private hash?: TransferHash;
  private abort = new AbortController();
  private credited = 0;
  private sent = 0;
  private wake?: () => void;
  private chunkSize: number;

  constructor(
    private file: File,
    private id: number,
    private channel: RTCDataChannel,
    maxMessageSize: number,
    private progress: (bytes: number, final?: boolean) => void,
  ) {
    this.chunkSize = Math.max(
      1,
      Math.min(maxMessageSize || FRAME_BYTES, FRAME_BYTES) - HEADER_BYTES,
    );
  }

  credit(through: number) {
    if (through <= this.credited || through > this.sent) return;
    this.credited = through;
    this.wake?.();
  }

  async run() {
    const { signal } = this.abort;
    const hash = new TransferHash();
    this.hash = hash;
    let bytes = 0;
    try {
      while (bytes < this.file.size) {
        signal.throwIfAborted();
        if (this.sent - this.credited >= WINDOW_FRAMES) {
          await new Promise<void>((resolve) => {
            this.wake = resolve;
          });
          this.wake = undefined;
        }
        signal.throwIfAborted();
        const count = Math.min(
          FRAME_BATCH,
          WINDOW_FRAMES - this.sent + this.credited,
        );
        const { frames } = await hash.request({
          type: "read",
          file: this.file,
          offset: bytes,
          count,
          chunkSize: this.chunkSize,
          fileIndex: this.id,
          chunkIndex: this.sent,
        });
        if (!frames?.length) throw new Error("The file could not be read.");
        for (const frame of frames) {
          await waitForBuffer(this.channel, signal);
          signal.throwIfAborted();
          this.channel.send(frame);
          this.sent++;
          bytes += frame.byteLength - HEADER_BYTES;
        }
        this.progress(bytes);
      }
      this.progress(bytes, true);
      const { sha256 } = await hash.request({ type: "digest" });
      if (!sha256) throw new Error("The file could not be verified.");
      return sha256;
    } finally {
      hash.close();
    }
  }

  close() {
    this.abort.abort();
    this.hash?.close();
    this.wake?.();
  }
}
