import { createHmac } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { ServerMessage } from "@directdrop/shared";
import { ROOM_ALPHABET } from "@directdrop/shared";
import { afterEach, expect, test } from "vitest";
import WebSocket from "ws";
import { createSignaling } from "./server";
import { generateCode, Rooms } from "./rooms";
import { RateLimit } from "./rate-limit";
import { turnCredentials } from "./turn-credentials";

const origin = "https://directdrop.test";
let server: ReturnType<typeof createSignaling> | undefined;
let cleanupRoot: string | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (cleanupRoot) await rm(cleanupRoot, { recursive: true, force: true });
  cleanupRoot = undefined;
});

async function listen(idleMs = 600_000) {
  const current = createSignaling({ origins: [origin], idleMs });
  server = current;
  await new Promise<void>((resolve) =>
    current.http.listen(0, "127.0.0.1", resolve),
  );
  return `ws://127.0.0.1:${(current.http.address() as AddressInfo).port}/ws`;
}

async function connect(url: string) {
  const socket = new WebSocket(url, { origin });
  const inbox: ServerMessage[] = [];
  let notify: (() => void) | undefined;
  socket.on("message", (value) => {
    inbox.push(JSON.parse(value.toString()) as ServerMessage);
    notify?.();
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return {
    socket,
    send: (value: unknown) => socket.send(JSON.stringify(value)),
    async next() {
      if (!inbox.length)
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      notify = undefined;
      return inbox.shift();
    },
  };
}

test("room codes have 50 bits and use the configured alphabet", () => {
  expect(ROOM_ALPHABET.length).toBe(32);
  const codes = Array.from({ length: 1000 }, generateCode);
  expect(new Set(codes).size).toBe(1000);
  expect(codes.every((code) => /^[A-HJ-NP-Z2-9]{10}$/.test(code))).toBe(true);
});

test("idle rooms expire, keep a short tombstone, and empty rooms are deleted", () => {
  const rooms = new Rooms(100);
  const socket = {} as WebSocket;
  const room = rooms.create(socket, 0);
  expect(rooms.join(room.code, socket, 100)).toBe("ROOM_EXPIRED");
  rooms.sweep(100, () => {});
  expect(rooms.join(room.code, socket, 101)).toBe("ROOM_EXPIRED");
  rooms.sweep(200, () => {});
  expect(rooms.join(room.code, socket, 200)).toBe("ROOM_NOT_FOUND");
  const second = rooms.create(socket, 0);
  rooms.leave(second.code, second.member, 1);
  expect(rooms.join(second.code, socket, 2)).toBe("ROOM_NOT_FOUND");
});

test("rate limits reset at the time boundary", () => {
  const limiter = new RateLimit(2, 100);
  expect(limiter.hit("a", 0)).toBe(true);
  expect(limiter.hit("a", 99)).toBe(true);
  expect(limiter.hit("a", 99)).toBe(false);
  expect(limiter.hit("b", 99)).toBe(true);
  expect(limiter.hit("a", 100)).toBe(true);
});

test("TURN credentials encode expiration and use coturn's HMAC format", () => {
  const result = turnCredentials("test-secret", 3600, 1_000_000);
  expect(result.username.split(":")[0]).toBe("4600");
  expect(result.credential).toBe(
    createHmac("sha1", "test-secret").update(result.username).digest("base64"),
  );
});

test("real sockets create, join, relay, resume and leave a two-peer room", async () => {
  const url = await listen();
  const host = await connect(url);
  const guest = await connect(url);
  const other = await connect(url);
  host.send({ type: "create_room" });
  const created = await host.next();
  if (created?.type !== "room_created") throw new Error("Expected room");
  guest.send({ type: "join_room", code: created.code.toLowerCase() });
  const joined = await guest.next();
  if (joined?.type !== "room_joined") throw new Error("Expected join");
  expect(await host.next()).toMatchObject({
    type: "peer_joined",
    peerId: joined.peerId,
  });
  other.send({ type: "join_room", code: created.code });
  expect(await other.next()).toMatchObject({ code: "ROOM_FULL" });
  const candidate = { candidate: "candidate", sdpMLineIndex: 0 };
  guest.send({ type: "signal", to: created.peerId, data: candidate });
  expect(await host.next()).toEqual({
    type: "signal",
    from: joined.peerId,
    data: candidate,
  });
  const closed = new Promise((resolve) => guest.socket.once("close", resolve));
  guest.socket.terminate();
  await closed;
  const resumed = await connect(url);
  resumed.send({ type: "resume_room", code: joined.code, token: joined.token });
  expect(await resumed.next()).toMatchObject({
    type: "room_resumed",
    peerId: joined.peerId,
  });
  const reloaded = await connect(url);
  reloaded.send({
    type: "resume_room",
    code: joined.code,
    token: joined.token,
    refresh: true,
  });
  const refreshed = await reloaded.next();
  if (refreshed?.type !== "room_resumed")
    throw new Error("Expected room restoration");
  expect(refreshed.peerId).not.toBe(joined.peerId);
  expect(await host.next()).toMatchObject({
    type: "peer_joined",
    peerId: refreshed.peerId,
  });
  reloaded.send({ type: "leave_room" });
  expect(await host.next()).toMatchObject({
    type: "peer_left",
    peerId: refreshed.peerId,
  });
});

test("expired room returns a friendly error through the socket", async () => {
  const url = await listen(30);
  const host = await connect(url);
  host.send({ type: "create_room" });
  const created = await host.next();
  if (created?.type !== "room_created") throw new Error("Expected room");
  expect(await host.next()).toMatchObject({ code: "ROOM_EXPIRED" });
  const guest = await connect(url);
  guest.send({ type: "join_room", code: created.code });
  expect(await guest.next()).toMatchObject({ code: "ROOM_EXPIRED" });
});

test.each([
  ["invalid JSON", "{", 1008],
  ["extra fields", '{"type":"ping","extra":true}', 1008],
  ["oversized message", "a".repeat(16_385), 1009],
])("%s closes the socket", async (_label, payload, expected) => {
  const { socket } = await connect(await listen());
  const code = new Promise((resolve) => socket.once("close", resolve));
  socket.send(payload);
  expect(await code).toBe(expected);
});

test("failed room joins trigger an IP limit", async () => {
  const connection = await connect(await listen());
  for (let index = 0; index < 10; index++) {
    connection.send({ type: "join_room", code: "ABCDEFG234" });
    expect(await connection.next()).toMatchObject({ code: "ROOM_NOT_FOUND" });
  }
  connection.send({ type: "join_room", code: "ABCDEFG234" });
  expect(await connection.next()).toMatchObject({ code: "RATE_LIMITED" });
});

test("Render serves the built site, room links, and WebSockets from one service", async () => {
  const root = await mkdtemp(join(tmpdir(), "directdrop-render-"));
  cleanupRoot = root;
  await mkdir(join(root, "assets"));
  await Promise.all([
    writeFile(join(root, "index.html"), "<title>DirectDrop</title>"),
    writeFile(join(root, "sw.js"), "/* download service worker */"),
    writeFile(join(root, "assets", "index-test.js"), "/* browser bundle */"),
  ]);
  const hosted = createSignaling({
    origins: [origin],
    render: true,
    webRoot: root,
  });
  server = hosted;
  await new Promise<void>((resolve) =>
    hosted.http.listen(0, "127.0.0.1", resolve),
  );
  const url = `http://127.0.0.1:${(hosted.http.address() as AddressInfo).port}`;
  const room = await fetch(`${url}/r/ABC-DEF-GHJK`);
  expect(await room.text()).toContain("<title>DirectDrop</title>");
  expect(room.headers.get("content-security-policy")).toContain(
    "wss://directdrop.test",
  );
  expect(room.headers.get("cache-control")).toBe("no-cache");
  const worker = await fetch(`${url}/sw.js`);
  expect(worker.headers.get("content-type")).toContain("text/javascript");
  expect(worker.headers.get("cache-control")).toBe("no-cache");
  const bundle = await fetch(`${url}/assets/index-test.js`, { method: "HEAD" });
  expect(bundle.status).toBe(200);
  expect(bundle.headers.get("cache-control")).toContain("immutable");
  expect((await fetch(`${url}/assets/missing.js`)).status).toBe(404);
  expect((await fetch(`${url}/_download/unknown`)).status).toBe(404);
  expect((await fetch(`${url}/`, { method: "POST" })).status).toBe(405);
  expect(await (await fetch(`${url}/healthz`)).json()).toEqual({
    status: "ok",
  });
  const browser = await connect(`${url.replace("http:", "ws:")}/ws`);
  browser.send({ type: "create_room" });
  expect(await browser.next()).toMatchObject({ type: "room_created" });
});
