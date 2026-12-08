import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { MAX_SIGNAL_BYTES, clientMessage } from "@directdrop/shared";
import type { NearbyDevice, ServerMessage } from "@directdrop/shared";
import { WebSocket, WebSocketServer } from "ws";
import { Rooms } from "./rooms";
import type { Member } from "./rooms";
import { RateLimit } from "./rate-limit";
import { turnCredentials } from "./turn-credentials";
import { log } from "./logger";
import { webHandler } from "./web";

const split = (value = "") =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
const positive = (value: string | undefined, fallback: number) => {
  const result = Number(value);
  return Number.isSafeInteger(result) && result > 0 ? result : fallback;
};

interface Options {
  origins: string[];
  idleMs: number;
  maxConnections: number;
  actionLimit: number;
  trustProxy: boolean;
  render: boolean;
  webRoot?: string;
  turnUrls: string[];
  turnSecret: string;
  turnTtl: number;
  stunUrls: string[];
}

interface Connection {
  socket: WebSocket;
  ip: string;
  device: NearbyDevice;
  alive: boolean;
  visible: boolean;
  room?: { code: string; member: Member };
}

const errors: Record<string, string> = {
  ROOM_NOT_FOUND:
    "That room was not found. Ask the sender for their current code.",
  ROOM_EXPIRED: "That room expired. Ask the sender to create a new link.",
  ROOM_FULL: "Two devices are already using this room.",
  ROOM_ACTIVE: "Leave your current room before opening another.",
  SESSION_LOST: "This room is no longer available through signaling.",
  RATE_LIMITED: "Too many attempts. Try again in a minute.",
  DEVICE_UNAVAILABLE:
    "That device is no longer available. Try again or share a link.",
};

const deviceNames = [
  "Blue Finch",
  "Coral Kite",
  "Silver Heron",
  "Green Swift",
  "Golden Wren",
  "Violet Jay",
];

export function createSignaling(overrides: Partial<Options> = {}) {
  const render = overrides.render ?? process.env.RENDER === "true";
  const renderUrl = process.env.RENDER_EXTERNAL_URL;
  if (render && !renderUrl && !overrides.origins) {
    throw new Error("RENDER_EXTERNAL_URL is required for Render hosting");
  }
  const origins = split(
    process.env.ALLOWED_ORIGINS ??
      (render ? "" : "http://localhost:5173,http://127.0.0.1:5173"),
  );
  if (render && renderUrl) origins.push(renderUrl);
  const options: Options = {
    origins,
    render,
    webRoot: render
      ? fileURLToPath(new URL("../../web/dist/", import.meta.url))
      : undefined,
    idleMs: positive(process.env.ROOM_IDLE_TTL_SECONDS, 600) * 1000,
    maxConnections: positive(process.env.MAX_CONNECTIONS_PER_IP, 20),
    actionLimit: positive(process.env.ROOM_ACTIONS_PER_MINUTE, 30),
    trustProxy: process.env.TRUST_PROXY === "1",
    turnUrls: render ? [] : split(process.env.TURN_URLS),
    turnSecret: process.env.TURN_SECRET || "",
    turnTtl: positive(process.env.TURN_CREDENTIAL_TTL_SECONDS, 3600),
    stunUrls: split(process.env.STUN_URLS ?? "stun:stun.l.google.com:19302"),
    ...overrides,
  };
  options.origins = options.origins.map((value) => {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol))
      throw new Error("Invalid allowed origin");
    return url.origin;
  });
  if (options.webRoot && !existsSync(join(options.webRoot, "index.html"))) {
    throw new Error(
      "Build the DirectDrop frontend before starting the web service",
    );
  }
  if (options.turnUrls.length && !options.turnSecret)
    throw new Error("TURN_SECRET is required with TURN_URLS");

  const rooms = new Rooms(options.idleMs);
  const attempts = new RateLimit(10, 60_000);
  const actions = new RateLimit(options.actionLimit, 60_000);
  const messages = new RateLimit(180, 10_000);
  const connections = new Map<WebSocket, Connection>();
  const socketCounts = new Map<string, number>();
  const groups = new Map<string, Set<Connection>>();
  const invitations = new Map<
    string,
    { from: Connection; to: Connection; until: number }
  >();
  let nameIndex = 0;
  const iceServers = () => {
    const servers = options.stunUrls.length ? [{ urls: options.stunUrls }] : [];
    return options.turnUrls.length
      ? [
          ...servers,
          {
            urls: options.turnUrls,
            ...turnCredentials(options.turnSecret, options.turnTtl),
          },
        ]
      : servers;
  };

  const serveWeb =
    options.webRoot && webHandler(options.webRoot, options.origins);
  const http = createServer((req, res) => {
    if (serveWeb) {
      void serveWeb(req, res);
      return;
    }
    const healthy = req.url === "/healthz" && req.method === "GET";
    res.writeHead(healthy ? 200 : 404, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(healthy ? '{"status":"ok"}' : '{"status":"not_found"}');
  });
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_SIGNAL_BYTES,
    perMessageDeflate: false,
  });

  function send(socket: WebSocket | undefined, message: ServerMessage) {
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 256 * 1024) {
      socket.terminate();
      return;
    }
    socket.send(JSON.stringify(message));
  }

  function error(connection: Connection, code: string) {
    send(connection.socket, { type: "error", code, message: errors[code] });
  }

  function broadcast(ip: string) {
    const group = groups.get(ip);
    if (!group) return;
    const peers = [...group].filter((entry) => !entry.room);
    for (const entry of group) {
      send(entry.socket, {
        type: "devices",
        devices: entry.room
          ? []
          : peers.filter((peer) => peer !== entry).map((peer) => peer.device),
      });
    }
  }

  function setVisibility(connection: Connection, visible: boolean) {
    if (connection.visible === visible) return;
    connection.visible = visible;
    const group = groups.get(connection.ip) ?? new Set<Connection>();
    if (visible) group.add(connection);
    else group.delete(connection);
    if (group.size) groups.set(connection.ip, group);
    else groups.delete(connection.ip);
    broadcast(connection.ip);
  }

  function enter(
    connection: Connection,
    type: "room_created" | "room_joined" | "room_resumed",
    room: { code: string; member: Member; other?: Member },
  ) {
    connection.room = room;
    send(connection.socket, {
      type,
      code: room.code,
      peerId: room.member.id,
      token: room.member.token,
      initiator: room.member.initiator,
      iceServers: iceServers(),
      otherPeerId: room.other?.id,
    });
    if (type === "room_joined")
      send(room.other?.socket, { type: "peer_joined", peerId: room.member.id });
    broadcast(connection.ip);
  }

  function leave(connection: Connection) {
    const room = connection.room;
    if (!room || room.member.socket !== connection.socket) return;
    const other = rooms.leave(room.code, room.member);
    connection.room = undefined;
    send(other?.socket, { type: "peer_left", peerId: room.member.id });
    broadcast(connection.ip);
  }

  http.on("upgrade", (req, socket, head) => {
    // The Free web service receives public traffic through Render's edge.
    const forwarded = options.render
      ? req.headers["cf-connecting-ip"]
      : req.headers["x-directdrop-ip"];
    const proxyIp =
      (options.render || options.trustProxy) &&
      typeof forwarded === "string" &&
      isIP(forwarded)
        ? forwarded
        : undefined;
    const ip = proxyIp ?? req.socket.remoteAddress ?? "unknown";
    const count = socketCounts.get(ip) ?? 0;
    if (
      req.url !== "/ws" ||
      !options.origins.includes(req.headers.origin ?? "") ||
      count >= options.maxConnections
    ) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (websocket) => {
      const name = deviceNames[nameIndex % deviceNames.length];
      const connection: Connection = {
        socket: websocket,
        ip,
        device: {
          id: randomUUID(),
          name: `${name} ${Math.floor(nameIndex++ / deviceNames.length) + 1}`,
        },
        alive: true,
        visible: false,
      };
      connections.set(websocket, connection);
      socketCounts.set(ip, count + 1);
      websocket.on("error", () => websocket.terminate());
      websocket.on("pong", () => {
        connection.alive = true;
      });
      websocket.on("close", (code) => {
        if (connection.room?.member.socket === websocket) {
          if (code === 1000) leave(connection);
          else {
            connection.room.member.socket = undefined;
            connection.room.member.detachedAt = Date.now();
          }
        }
        setVisibility(connection, false);
        for (const [key, invite] of invitations) {
          if (invite.from === connection || invite.to === connection) {
            invitations.delete(key);
            if (invite.to === connection)
              send(invite.from.socket, { type: "invite_declined" });
          }
        }
        connections.delete(websocket);
        messages.remove(connection.device.id);
        const remaining = (socketCounts.get(ip) ?? 1) - 1;
        if (remaining) socketCounts.set(ip, remaining);
        else socketCounts.delete(ip);
      });
      websocket.on("message", (data, binary) => {
        if (!messages.hit(connection.device.id)) {
          websocket.close(1008, "Message rate exceeded");
          return;
        }
        let value: unknown;
        try {
          value = JSON.parse(data.toString());
        } catch {
          /* Invalid messages close below. */
        }
        const parsed = clientMessage.safeParse(value);
        if (binary || !parsed.success) {
          websocket.close(1008, "Invalid message");
          return;
        }
        const message = parsed.data;
        switch (message.type) {
          case "ping":
            send(websocket, { type: "pong" });
            break;
          case "create_room":
            if (connection.room) error(connection, "ROOM_ACTIVE");
            else if (!actions.hit(ip)) error(connection, "RATE_LIMITED");
            else enter(connection, "room_created", rooms.create(websocket));
            break;
          case "join_room": {
            if (connection.room) {
              error(connection, "ROOM_ACTIVE");
              break;
            }
            if (!attempts.allowed(ip)) {
              error(connection, "RATE_LIMITED");
              break;
            }
            const result = rooms.join(message.code, websocket);
            if (typeof result === "string") {
              if (result !== "ROOM_FULL") attempts.hit(ip);
              error(connection, result);
            } else enter(connection, "room_joined", result);
            break;
          }
          case "resume_room": {
            if (connection.room) {
              error(connection, "ROOM_ACTIVE");
              break;
            }
            const result = rooms.resume(
              message.code,
              message.token,
              websocket,
              message.refresh,
            );
            if (result) {
              enter(connection, "room_resumed", result);
              if (message.refresh)
                send(result.other?.socket, {
                  type: "peer_joined",
                  peerId: result.member.id,
                });
            } else error(connection, "SESSION_LOST");
            break;
          }
          case "signal": {
            if (!connection.room || connection.room.member.socket !== websocket)
              break;
            const other = rooms.other(
              connection.room.code,
              connection.room.member,
            );
            if (other?.id === message.to)
              send(other.socket, {
                type: "signal",
                from: connection.room.member.id,
                data: message.data,
              });
            break;
          }
          case "leave_room":
            leave(connection);
            break;
          case "discover":
            if (options.render && message.enabled && !proxyIp) {
              error(connection, "DEVICE_UNAVAILABLE");
              break;
            }
            if (message.enabled && !connection.visible && !actions.hit(ip))
              error(connection, "RATE_LIMITED");
            else setVisibility(connection, message.enabled);
            if (!message.enabled)
              send(websocket, { type: "devices", devices: [] });
            break;
          case "invite": {
            if (!actions.hit(ip)) {
              error(connection, "RATE_LIMITED");
              break;
            }
            const target = [...(groups.get(ip) ?? [])].find(
              (entry) => entry.device.id === message.to,
            );
            if (
              connection.room ||
              !connection.visible ||
              !target ||
              target === connection ||
              target.room ||
              [...invitations.values()].some(
                (invite) => invite.from === connection || invite.to === target,
              )
            ) {
              error(connection, "DEVICE_UNAVAILABLE");
              break;
            }
            const inviteId = randomUUID();
            invitations.set(inviteId, {
              from: connection,
              to: target,
              until: Date.now() + 30_000,
            });
            send(target.socket, {
              type: "invited",
              inviteId,
              from: connection.device,
            });
            send(websocket, { type: "invite_pending" });
            break;
          }
          case "invite_reply": {
            const invite = invitations.get(message.inviteId);
            if (!invite || invite.to !== connection) {
              error(connection, "DEVICE_UNAVAILABLE");
              break;
            }
            invitations.delete(message.inviteId);
            if (
              !message.accept ||
              invite.until <= Date.now() ||
              !invite.from.visible ||
              !connection.visible ||
              invite.from.room ||
              connection.room
            ) {
              send(invite.from.socket, { type: "invite_declined" });
              if (message.accept) error(connection, "DEVICE_UNAVAILABLE");
              break;
            }
            const created = rooms.create(invite.from.socket);
            const joined = rooms.join(created.code, websocket);
            if (typeof joined !== "string") {
              enter(invite.from, "room_created", created);
              enter(connection, "room_joined", joined);
            }
            break;
          }
        }
      });
    });
  });

  const heartbeat = setInterval(() => {
    for (const entry of connections.values()) {
      if (!entry.alive) entry.socket.terminate();
      else {
        entry.alive = false;
        entry.socket.ping();
      }
    }
  }, 20_000);
  const sweep = setInterval(
    () => {
      const now = Date.now();
      rooms.sweep(now, (_code, member, other) => {
        const connection = member.socket && connections.get(member.socket);
        if (connection) {
          connection.room = undefined;
          error(connection, "ROOM_EXPIRED");
          broadcast(connection.ip);
        }
        send(other?.socket, { type: "peer_left", peerId: member.id });
      });
      for (const [key, invite] of invitations) {
        if (invite.until <= now) {
          invitations.delete(key);
          send(invite.from.socket, { type: "invite_declined" });
        }
      }
      attempts.prune();
      actions.prune();
      messages.prune();
    },
    Math.min(options.idleMs, 1000),
  );

  function close() {
    clearInterval(heartbeat);
    clearInterval(sweep);
    for (const entry of connections.values()) entry.socket.terminate();
    wss.close();
    return new Promise<void>((resolve) => http.close(() => resolve()));
  }

  return { http, close };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = positive(process.env.PORT, 8080);
  const { http, close } = createSignaling();
  http.on("error", () => {
    log("error", "signaling_listen_failed");
    void close().then(() => {
      process.exitCode = 1;
    });
  });
  http.listen(port, "0.0.0.0", () => log("info", "signaling_ready", { port }));
  for (const event of ["SIGINT", "SIGTERM"] as const)
    process.once(event, () => {
      log("info", "signaling_stopping");
      void close();
    });
}
