import { z } from "zod";

export const MAX_SIGNAL_BYTES = 16 * 1024;
export const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_LENGTH = 10;
export const SOCKET_PING_MS = 20_000;

export function normalizeCode(value: string): string {
  return value.replace(/[\s-]/g, "").toUpperCase();
}

export function formatCode(value: string): string {
  const code = normalizeCode(value);
  return [code.slice(0, 3), code.slice(3, 6), code.slice(6)]
    .filter(Boolean)
    .join("-");
}

export const roomCode = z
  .string()
  .max(32)
  .transform(normalizeCode)
  .pipe(z.string().regex(new RegExp(`^[${ROOM_ALPHABET}]{${ROOM_LENGTH}}$`)));

const id = z.string().uuid();
const sdp = z
  .object({
    type: z.enum(["offer", "answer"]),
    sdp: z.string().min(1).max(15_000),
  })
  .strict();
const candidate = z
  .object({
    candidate: z.string().max(2048),
    sdpMid: z.string().max(64).nullable().optional(),
    sdpMLineIndex: z.number().int().min(0).max(255).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
  })
  .strict();
export const signalData = z.union([sdp, candidate]);

export const clientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("create_room") }).strict(),
  z.object({ type: z.literal("join_room"), code: roomCode }).strict(),
  z
    .object({
      type: z.literal("resume_room"),
      code: roomCode,
      token: id,
      refresh: z.boolean().optional(),
    })
    .strict(),
  z.object({ type: z.literal("leave_room") }).strict(),
  z.object({ type: z.literal("signal"), to: id, data: signalData }).strict(),
  z.object({ type: z.literal("ping") }).strict(),
  z.object({ type: z.literal("discover"), enabled: z.boolean() }).strict(),
  z.object({ type: z.literal("invite"), to: id }).strict(),
  z
    .object({
      type: z.literal("invite_reply"),
      inviteId: id,
      accept: z.boolean(),
    })
    .strict(),
]);

const iceServer = z.object({
  urls: z.union([z.string(), z.array(z.string()).min(1)]),
  username: z.string().optional(),
  credential: z.string().optional(),
});
const room = {
  code: roomCode,
  peerId: id,
  token: id,
  initiator: z.boolean(),
  iceServers: z.array(iceServer),
  otherPeerId: id.optional(),
};
const device = z.object({ id, name: z.string().max(48) });
export const serverMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("room_created"), ...room }),
  z.object({ type: z.literal("room_joined"), ...room }),
  z.object({ type: z.literal("room_resumed"), ...room }),
  z.object({ type: z.literal("peer_joined"), peerId: id }),
  z.object({ type: z.literal("peer_left"), peerId: id }),
  z.object({ type: z.literal("signal"), from: id, data: signalData }),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string() }),
  z.object({ type: z.literal("pong") }),
  z.object({ type: z.literal("devices"), devices: z.array(device) }),
  z.object({ type: z.literal("invited"), inviteId: id, from: device }),
  z.object({ type: z.literal("invite_declined") }),
  z.object({ type: z.literal("invite_pending") }),
]);

export type ClientMessage = z.infer<typeof clientMessage>;
export type ServerMessage = z.infer<typeof serverMessage>;
export type SignalData = z.infer<typeof signalData>;
export type NearbyDevice = z.infer<typeof device>;
