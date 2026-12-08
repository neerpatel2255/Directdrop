import { serverMessage, SOCKET_PING_MS } from "@directdrop/shared";
import type { ClientMessage, ServerMessage } from "@directdrop/shared";

const defaultUrl = () =>
  `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`;

export class Signaling {
  private socket?: WebSocket;
  private closed = false;
  private delay = 500;
  private retry?: number;
  private keepalive?: number;
  private lastReply = 0;

  constructor(
    private onMessage: (message: ServerMessage) => void,
    private onState: (state: "connecting" | "online" | "offline") => void,
  ) {}

  start() {
    if (this.socket || this.retry || this.closed) return;
    this.onState("connecting");
    const endpoint = import.meta.env.VITE_SIGNALING_URL || defaultUrl();
    if (location.protocol === "https:" && !endpoint.startsWith("wss:")) {
      this.onState("offline");
      return;
    }
    try {
      const socket = new WebSocket(endpoint);
      this.socket = socket;
      socket.onopen = () => {
        this.delay = 500;
        this.lastReply = Date.now();
        this.keepalive = window.setInterval(() => {
          if (Date.now() - this.lastReply > SOCKET_PING_MS * 2.5)
            socket.close(4000, "Heartbeat timeout");
          else this.send({ type: "ping" });
        }, SOCKET_PING_MS);
        this.onState("online");
      };
      socket.onmessage = (event) => {
        try {
          const result = serverMessage.safeParse(JSON.parse(event.data));
          if (!result.success) return;
          this.lastReply = Date.now();
          this.onMessage(result.data);
        } catch {
          socket.close(4000, "Invalid signaling response");
        }
      };
      socket.onclose = () => {
        if (this.socket !== socket) return;
        this.socket = undefined;
        window.clearInterval(this.keepalive);
        this.scheduleRetry();
      };
    } catch {
      this.scheduleRetry();
    }
  }

  send(message: ClientMessage) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  stop(code = 1000) {
    this.closed = true;
    window.clearTimeout(this.retry);
    window.clearInterval(this.keepalive);
    const socket = this.socket;
    this.socket = undefined;
    socket?.close(code, "Page left");
  }

  private scheduleRetry() {
    if (this.closed) return;
    this.onState("offline");
    this.retry = window.setTimeout(() => {
      this.retry = undefined;
      this.start();
    }, this.delay);
    this.delay = Math.min(this.delay * 2, 30_000);
  }
}
