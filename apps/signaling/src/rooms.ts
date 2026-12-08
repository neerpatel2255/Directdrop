import { randomBytes, randomUUID } from "node:crypto";
import { ROOM_ALPHABET, ROOM_LENGTH } from "@directdrop/shared";
import type WebSocket from "ws";

export interface Member {
  id: string;
  token: string;
  initiator: boolean;
  socket?: WebSocket;
  detachedAt?: number;
}

interface Room {
  code: string;
  expiresAt: number;
  members: Member[];
}

export function generateCode(): string {
  return Array.from(
    randomBytes(ROOM_LENGTH),
    (byte) => ROOM_ALPHABET[byte & 31],
  ).join("");
}

export class Rooms {
  private rooms = new Map<string, Room>();
  private expired = new Map<string, number>();

  constructor(
    private idleMs: number,
    private resumeMs = 45_000,
  ) {}

  create(socket: WebSocket, now = Date.now()) {
    let code: string;
    do code = generateCode();
    while (this.rooms.has(code) || this.expired.has(code));
    const member = this.member(socket, true);
    this.rooms.set(code, {
      code,
      expiresAt: now + this.idleMs,
      members: [member],
    });
    return { code, member };
  }

  join(code: string, socket: WebSocket, now = Date.now()) {
    const room = this.rooms.get(code);
    if (!room)
      return this.expired.has(code) ? "ROOM_EXPIRED" : "ROOM_NOT_FOUND";
    if (room.members.length === 1 && room.expiresAt <= now)
      return "ROOM_EXPIRED";
    if (room.members.length === 2) return "ROOM_FULL";
    const member = this.member(socket, !room.members[0].initiator);
    room.members.push(member);
    return { code, member, other: room.members[0] };
  }

  resume(
    code: string,
    token: string,
    socket: WebSocket,
    refresh = false,
    now = Date.now(),
  ) {
    const room = this.rooms.get(code);
    if (!room || (room.members.length === 1 && room.expiresAt <= now)) return;
    const member = room.members.find((entry) => entry.token === token);
    if (
      !member ||
      (member.detachedAt !== undefined &&
        now - member.detachedAt >= this.resumeMs)
    )
      return;
    member.socket?.close(1000, "Session resumed");
    member.socket = socket;
    member.detachedAt = undefined;
    if (refresh) member.id = randomUUID();
    return {
      code,
      member,
      other: room.members.find((entry) => entry !== member),
    };
  }

  other(code: string, member: Member) {
    return this.rooms.get(code)?.members.find((entry) => entry !== member);
  }

  leave(code: string, member: Member, now = Date.now()) {
    const room = this.rooms.get(code);
    if (!room?.members.includes(member)) return;
    room.members = room.members.filter((entry) => entry !== member);
    if (!room.members.length) this.rooms.delete(code);
    else room.expiresAt = now + this.idleMs;
    return room.members[0];
  }

  sweep(
    now: number,
    onRemove: (code: string, member: Member, other?: Member) => void,
  ) {
    for (const [code, room] of this.rooms) {
      if (room.members.length === 1 && room.expiresAt <= now) {
        this.expired.set(code, now + this.idleMs);
        this.rooms.delete(code);
        onRemove(code, room.members[0]);
        continue;
      }
      for (const member of room.members) {
        if (
          member.detachedAt !== undefined &&
          now - member.detachedAt >= this.resumeMs
        ) {
          onRemove(code, member, this.leave(code, member, now));
        }
      }
    }
    for (const [code, until] of this.expired)
      if (until <= now) this.expired.delete(code);
  }

  private member(socket: WebSocket, initiator: boolean): Member {
    return { id: randomUUID(), token: randomUUID(), initiator, socket };
  }
}
