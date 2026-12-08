import { expect, test } from "vitest";
import {
  HIGH_WATER,
  makeFrame,
  progressReporter,
  readFrame,
  sanitizeName,
  waitForBuffer,
} from "./protocol";

test("transfer frame layout is little-endian and round-trips payload", () => {
  const frame = makeFrame(0x01020304, 9, Uint8Array.of(10, 20));
  expect([...new Uint8Array(frame)]).toEqual([4, 3, 2, 1, 9, 0, 0, 0, 10, 20]);
  expect(readFrame(frame)).toEqual({
    fileIndex: 0x01020304,
    chunkIndex: 9,
    payload: Uint8Array.of(10, 20),
  });
  expect(() => readFrame(new ArrayBuffer(8))).toThrow();
});

test("download names remove paths, reserved names, controls and overrides", () => {
  expect(sanitizeName("../../example.exe")).toBe("example.exe");
  expect(sanitizeName("<example>\u202E.txt")).toBe("example.txt");
  expect(sanitizeName("NUL.txt")).toBe("_NUL.txt");
  expect(sanitizeName("資料-🗂️.zip")).toBe("資料-🗂️.zip");
  expect(sanitizeName("a".repeat(240))).toHaveLength(200);
  expect(sanitizeName("../")).toBe("download");
});

test("backpressure waits for the low-water event and can be canceled", async () => {
  const channel = Object.assign(new EventTarget(), {
    bufferedAmount: HIGH_WATER + 1,
    readyState: "open",
  }) as unknown as RTCDataChannel;
  const abort = new AbortController();
  let finished = false;
  const waiting = waitForBuffer(channel, abort.signal).then(() => {
    finished = true;
  });
  await Promise.resolve();
  expect(finished).toBe(false);
  channel.dispatchEvent(new Event("bufferedamountlow"));
  await waiting;
  expect(finished).toBe(true);
  const canceled = waitForBuffer(channel, abort.signal);
  abort.abort();
  await expect(canceled).rejects.toMatchObject({ name: "AbortError" });
});

test("progress notifications are throttled and report completion", () => {
  const points: number[] = [];
  const report = progressReporter((bytes) => points.push(bytes), 0);
  report(5, false, 95);
  report(10, false, 100);
  report(15, false, 190);
  report(20, true, 195);
  expect(points).toEqual([10, 20]);
});
