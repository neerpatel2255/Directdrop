import { formatCode, roomCode } from "@directdrop/shared";
import type { ClientMessage, ServerMessage } from "@directdrop/shared";
import { updateApp, useApp } from "../store/app";
import { Peer } from "./peer";
import { Signaling } from "./signaling";

type RoomMessage = Extract<
  ServerMessage,
  { type: "room_created" | "room_joined" | "room_resumed" }
>;
type ReadyHandler = (
  control: RTCDataChannel,
  data: RTCDataChannel,
  maxMessageSize: number,
) => void;

const tokenKey = (code: string) => `directdrop-room-${code}`;
const onRender = import.meta.env.VITE_DEPLOY_TARGET === "render";

function storedToken(code: string, token?: string | null) {
  try {
    if (token === undefined) return sessionStorage.getItem(tokenKey(code));
    if (token === null) sessionStorage.removeItem(tokenKey(code));
    else sessionStorage.setItem(tokenKey(code), token);
  } catch {
    // Pairing still works when a browser disables tab storage.
  }
}

class Session {
  private signaling?: Signaling;
  private pending?: ClientMessage;
  private pendingTimer?: number;
  private warmupTimer?: number;
  private restoring?: string;
  private room?: RoomMessage;
  private peer?: Peer;
  private other?: string;
  private unsent: ClientMessage[] = [];
  private onReady?: ReadyHandler;
  private onDisconnect?: () => void;

  transferHandlers(ready: ReadyHandler, disconnect: () => void) {
    this.onReady = ready;
    this.onDisconnect = disconnect;
  }

  create() {
    this.request({ type: "create_room" });
  }

  join(value: string, restore = false) {
    const code = parseRoom(value);
    if (!code) {
      updateApp({
        error: "Enter the 10-character room code or paste the full share link.",
      });
      return;
    }
    const token = restore ? storedToken(code) : undefined;
    this.request(
      token
        ? { type: "resume_room", code, token, refresh: true }
        : { type: "join_room", code },
    );
  }

  discover(enabled: boolean) {
    updateApp({
      discovery: enabled,
      devices: enabled ? useApp.getState().devices : [],
      invite: undefined,
    });
    this.ensureSignaling();
    this.signaling?.send({ type: "discover", enabled });
  }

  invite(to: string) {
    if (!this.signaling?.send({ type: "invite", to }))
      updateApp({
        error: "Nearby discovery is reconnecting. Try again shortly.",
      });
  }

  answerInvite(inviteId: string, accept: boolean) {
    updateApp({ invite: undefined });
    if (!this.signaling?.send({ type: "invite_reply", inviteId, accept })) {
      updateApp({
        error:
          "The invitation connection was interrupted. Ask the sender to try again.",
      });
    }
  }

  leave({ navigate = true, preserveRoom = false } = {}) {
    if (!preserveRoom) {
      if (this.room) storedToken(this.room.code, null);
      this.signaling?.send({ type: "leave_room" });
    }
    this.signaling?.stop(preserveRoom ? 4001 : 1000);
    this.signaling = undefined;
    this.room = undefined;
    this.clearPending();
    this.resetPeer();
    updateApp({
      status: "home",
      signaling: "offline",
      code: "",
      route: "",
      verification: "",
      error: "",
      notice: "",
      devices: [],
      discovery: false,
      invite: undefined,
      inviting: false,
    });
    if (navigate && location.pathname !== "/") history.pushState(null, "", "/");
  }

  retry() {
    const current = this.room;
    this.leave({ navigate: false });
    if (!current || current.initiator) this.create();
    else this.join(current.code);
  }

  private request(message: ClientMessage) {
    if (typeof RTCPeerConnection === "undefined" || !window.isSecureContext) {
      updateApp({
        error:
          "Use a current browser over HTTPS. Local development works on localhost.",
      });
      return;
    }
    if (this.pendingTimer !== undefined) return;
    updateApp({ status: "pairing", error: "", notice: "" });
    this.pending = message;
    this.restoring =
      message.type === "resume_room" && message.refresh
        ? message.code
        : undefined;
    if (onRender) {
      this.warmupTimer = window.setTimeout(() => {
        if (this.pending)
          updateApp({
            notice:
              "The free server is waking up. This can take about a minute.",
          });
      }, 6000);
    }
    this.pendingTimer = window.setTimeout(
      () => {
        this.clearPending();
        this.signaling?.stop();
        this.signaling = undefined;
        updateApp({
          status: "home",
          signaling: "offline",
          error: "Could not reach the pairing server. Try again.",
          notice: "",
        });
      },
      onRender ? 75_000 : 12_000,
    );
    this.ensureSignaling();
    if (this.signaling?.send(message)) this.pending = undefined;
  }

  private clearPending() {
    this.pending = undefined;
    this.restoring = undefined;
    window.clearTimeout(this.pendingTimer);
    window.clearTimeout(this.warmupTimer);
    this.pendingTimer = undefined;
    this.warmupTimer = undefined;
  }

  private ensureSignaling() {
    if (this.signaling) return;
    this.signaling = new Signaling(
      (message) => this.handle(message),
      (signaling) => {
        updateApp({ signaling });
        if (signaling !== "online") return;
        if (this.room)
          this.signaling?.send({
            type: "resume_room",
            code: this.room.code,
            token: this.room.token,
          });
        if (this.pending && this.signaling?.send(this.pending))
          this.pending = undefined;
        if (useApp.getState().discovery)
          this.signaling?.send({ type: "discover", enabled: true });
      },
    );
    this.signaling.start();
  }

  private handle(message: ServerMessage) {
    switch (message.type) {
      case "room_created":
      case "room_joined":
        this.enterRoom(message);
        break;
      case "room_resumed":
        if (!this.room) {
          this.enterRoom(message);
          break;
        }
        this.room = message;
        if (message.otherPeerId && this.other !== message.otherPeerId)
          this.connectPeer(message.otherPeerId);
        if (!message.otherPeerId && this.peer) this.peerLeft();
        for (const queued of this.unsent.splice(0))
          this.signaling?.send(queued);
        break;
      case "peer_joined":
        this.connectPeer(message.peerId);
        break;
      case "peer_left":
        if (this.room && (!this.other || this.other === message.peerId))
          this.peerLeft();
        break;
      case "signal":
        if (message.from === this.other) this.peer?.receive(message.data);
        break;
      case "error": {
        const restoring = this.restoring;
        this.clearPending();
        if (message.code === "SESSION_LOST" && restoring) {
          storedToken(restoring, null);
          this.request({ type: "join_room", code: restoring });
          break;
        }
        const { status } = useApp.getState();
        if (message.code === "SESSION_LOST" && status === "connected") {
          this.unsent = [];
          updateApp({
            notice:
              "Pairing server restarted. Your current transfer can continue.",
          });
          break;
        }
        if (message.code === "ROOM_EXPIRED" || message.code === "SESSION_LOST")
          this.resetPeer();
        updateApp({
          status:
            status === "pairing"
              ? "home"
              : message.code === "ROOM_EXPIRED" ||
                  message.code === "SESSION_LOST"
                ? "disconnected"
                : status,
          error: message.message,
          notice: "",
          inviting: false,
        });
        break;
      }
      case "devices":
        updateApp({ devices: message.devices });
        break;
      case "invited":
        updateApp({
          invite: { inviteId: message.inviteId, from: message.from },
        });
        break;
      case "invite_pending":
        updateApp({ inviting: true, error: "", notice: "" });
        break;
      case "invite_declined":
        updateApp({
          inviting: false,
          notice:
            "The nearby invitation ended. You can invite again or use a link.",
        });
        break;
      case "pong":
        break;
    }
  }

  private enterRoom(message: RoomMessage) {
    this.resetPeer();
    this.room = message;
    this.clearPending();
    storedToken(message.code, message.token);
    const code = formatCode(message.code);
    updateApp({
      code,
      status: "waiting",
      error: "",
      notice: "",
      inviting: false,
      invite: undefined,
    });
    if (location.pathname !== `/r/${code}`)
      history.pushState(null, "", `/r/${code}`);
    if (message.otherPeerId) this.connectPeer(message.otherPeerId);
  }

  private connectPeer(other: string) {
    if (!this.room || (this.peer && this.other === other)) return;
    this.resetPeer();
    this.other = other;
    updateApp({ status: "connecting", verification: "", route: "", error: "" });
    try {
      this.peer = new Peer(this.room.iceServers, !this.room.initiator, {
        signal: (data) => {
          const message: ClientMessage = { type: "signal", to: other, data };
          if (!this.signaling?.send(message) && this.unsent.length < 120)
            this.unsent.push(message);
        },
        ready: (control, data, maxSize) => {
          this.onReady?.(control, data, maxSize);
          updateApp({ status: "connected" });
        },
        verification: (verification) => updateApp({ verification }),
        route: (route) => updateApp({ route }),
        failed: () => {
          this.resetPeer();
          updateApp({
            status: "disconnected",
            error: onRender
              ? "The direct connection was interrupted. Retry or try another network."
              : "The device connection was interrupted. Retry to start a fresh connection.",
          });
        },
      });
    } catch {
      this.resetPeer();
      updateApp({
        status: "disconnected",
        error: "This browser could not open a secure device connection.",
      });
    }
  }

  private peerLeft() {
    this.resetPeer();
    updateApp({
      status: "waiting",
      verification: "",
      route: "",
      error: "The other device left. Share the link again to reconnect.",
    });
  }

  private resetPeer() {
    if (this.peer) this.onDisconnect?.();
    this.peer?.close();
    this.peer = undefined;
    this.other = undefined;
    this.unsent = [];
  }
}

export function parseRoom(value: string) {
  let input = value.trim();
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    input = url.pathname.match(/^\/r\/([^/]+)\/?$/i)?.[1] ?? "";
  } catch {
    // A plain room code is also accepted.
  }
  const parsed = roomCode.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export const session = new Session();
