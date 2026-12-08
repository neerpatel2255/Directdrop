import { createSHA256 } from "hash-wasm";
import { makeFrame } from "../transfer/protocol";

export type HashRequest =
  | {
      type: "read";
      file: File;
      offset: number;
      count: number;
      chunkSize: number;
      fileIndex: number;
      chunkIndex: number;
    }
  | { type: "update"; bytes: ArrayBuffer }
  | { type: "digest" };

export interface HashResponse {
  requestId: number;
  frames?: ArrayBuffer[];
  sha256?: string;
  error?: string;
}

const hash = createSHA256();
const worker = self as unknown as DedicatedWorkerGlobalScope;
let chain = Promise.resolve();

worker.onmessage = ({
  data,
}: MessageEvent<HashRequest & { requestId: number }>) => {
  chain = chain
    .then(async () => {
      const hasher = await hash;
      const response: HashResponse = { requestId: data.requestId };
      if (data.type === "read") {
        const bytes = new Uint8Array(
          await data.file
            .slice(data.offset, data.offset + data.count * data.chunkSize)
            .arrayBuffer(),
        );
        hasher.update(bytes);
        const frames: ArrayBuffer[] = [];
        for (let offset = 0; offset < bytes.length; offset += data.chunkSize) {
          frames.push(
            makeFrame(
              data.fileIndex,
              data.chunkIndex + frames.length,
              bytes.subarray(offset, offset + data.chunkSize),
            ),
          );
        }
        response.frames = frames;
        worker.postMessage(response, frames);
      } else if (data.type === "update") {
        hasher.update(new Uint8Array(data.bytes));
        worker.postMessage(response);
      } else {
        response.sha256 = hasher.digest("hex");
        worker.postMessage(response);
      }
    })
    .catch(() => {
      worker.postMessage({
        requestId: data.requestId,
        error: "Could not read or hash the file.",
      } satisfies HashResponse);
    });
};
