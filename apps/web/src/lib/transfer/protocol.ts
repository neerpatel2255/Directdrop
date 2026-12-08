import { z } from "zod";

export const HEADER_BYTES = 8;
export const FRAME_BYTES = 64 * 1024;
export const FRAME_BATCH = 8;
export const WINDOW_FRAMES = 64;
export const HIGH_WATER = 4 * 1024 * 1024;
export const LOW_WATER = 1024 * 1024;
export const BLOB_LIMIT = 64 * 1024 * 1024;
export const MAX_SEND_BYTES = 512_000_000;
const index = z.number().int().min(0).max(0xffffffff);

export const offer = z
  .object({
    type: z.literal("file_offer"),
    id: index,
    name: z.string().min(1).max(800),
    size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    mime: z.string().max(120),
  })
  .strict();

export const controlMessage = z.discriminatedUnion("type", [
  offer,
  z.object({ type: z.literal("file_accept"), id: index }).strict(),
  z.object({ type: z.literal("file_decline"), id: index }).strict(),
  z
    .object({
      type: z.literal("file_cancel"),
      id: index,
      by: z.enum(["sender", "receiver"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("file_complete"),
      id: index,
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  z.object({ type: z.literal("file_ack"), id: index }).strict(),
  z
    .object({ type: z.literal("file_credit"), id: index, through: index })
    .strict(),
  z
    .object({
      type: z.literal("file_error"),
      id: index,
      by: z.enum(["sender", "receiver"]),
      reason: z.enum(["disk", "hash", "protocol", "read"]),
    })
    .strict(),
  z.object({ type: z.literal("ping") }).strict(),
]);

export type FileOffer = z.infer<typeof offer>;
export type ControlMessage = z.infer<typeof controlMessage>;

export function sanitizeName(input: string) {
  const forbidden = '/\\<>:"|?*';
  const cleaned = Array.from(input.normalize("NFC"))
    .filter((character) => {
      const code = character.charCodeAt(0);
      return (
        code > 31 &&
        !(code >= 127 && code <= 159) &&
        !(code >= 0x202a && code <= 0x202e) &&
        !(code >= 0x2066 && code <= 0x2069) &&
        ![0x200e, 0x200f, 0x061c].includes(code) &&
        !forbidden.includes(character)
      );
    })
    .join("")
    .replace(/^[.\s]+|[.\s]+$/gu, "");
  const name = Array.from(cleaned)
    .slice(0, 200)
    .join("")
    .replace(/[.\s]+$/u, "");
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name))
    return `_${name}`;
  return name || "download";
}

export function makeFrame(
  fileIndex: number,
  chunkIndex: number,
  payload: Uint8Array,
) {
  if (
    payload.byteLength === 0 ||
    payload.byteLength > FRAME_BYTES - HEADER_BYTES
  )
    throw new Error("Invalid chunk size");
  const frame = new ArrayBuffer(HEADER_BYTES + payload.byteLength);
  const header = new DataView(frame);
  header.setUint32(0, fileIndex, true);
  header.setUint32(4, chunkIndex, true);
  new Uint8Array(frame, HEADER_BYTES).set(payload);
  return frame;
}

export function readFrame(frame: ArrayBuffer) {
  if (frame.byteLength <= HEADER_BYTES || frame.byteLength > FRAME_BYTES)
    throw new Error("Invalid data frame");
  const header = new DataView(frame);
  return {
    fileIndex: header.getUint32(0, true),
    chunkIndex: header.getUint32(4, true),
    payload: new Uint8Array(frame, HEADER_BYTES),
  };
}

export function waitForBuffer(channel: RTCDataChannel, signal: AbortSignal) {
  signal.throwIfAborted();
  if (channel.readyState !== "open") throw new Error("Connection closed");
  if (channel.bufferedAmount <= HIGH_WATER) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const clean = () => {
      channel.removeEventListener("bufferedamountlow", low);
      channel.removeEventListener("close", closed);
      signal.removeEventListener("abort", canceled);
    };
    const low = () => {
      clean();
      resolve();
    };
    const closed = () => {
      clean();
      reject(new Error("Connection closed"));
    };
    const canceled = () => {
      clean();
      reject(signal.reason);
    };
    channel.addEventListener("bufferedamountlow", low);
    channel.addEventListener("close", closed);
    signal.addEventListener("abort", canceled);
  });
}

export function progressReporter(
  update: (bytes: number, speed: number) => void,
  start = performance.now(),
) {
  let previous = start;
  return (bytes: number, force = false, now = performance.now()) => {
    if (!force && now - previous < 100) return;
    previous = now;
    update(bytes, bytes / Math.max((now - start) / 1000, 0.001));
  };
}
