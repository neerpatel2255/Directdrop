import { updateApp, updateFile, useApp } from "../../store/app";
import type { FileRow } from "../../store/app";
import { session } from "../session";
import { Receiver } from "./receiver";
import { Sender } from "./sender";
import { openSink, prepareDownloads } from "./sink";
import {
  LOW_WATER,
  MAX_SEND_BYTES,
  controlMessage,
  progressReporter,
  sanitizeName,
} from "./protocol";
import type { ControlMessage, FileOffer } from "./protocol";

interface Outbound {
  id: number;
  key: string;
  file: File;
  sender?: Sender;
}

interface Inbound {
  offer: FileOffer;
  key: string;
  abort: AbortController;
  receiver?: Receiver;
}

const errors = {
  disk: "Could not write or save the file. Check your available storage and try again.",
  hash: "The file did not pass verification. Ask the sender to send it again.",
  protocol: "The device sent unexpected file data. Try the transfer again.",
  read: "Could not read the selected file. Add it again and retry.",
};

class Transfers {
  private files = new Map<string, File>();
  private batch: string[] = [];
  private control?: RTCDataChannel;
  private data?: RTCDataChannel;
  private max = 0;
  private nextId = 0;
  private highestOffer = -1;
  private outbound?: Outbound;
  private inbound?: Inbound;

  constructor() {
    session.transferHandlers(
      (control, data, max) => this.connect(control, data, max),
      () => this.disconnect(),
    );
  }

  add(files: File[]) {
    const selectedBytes = useApp
      .getState()
      .files.reduce(
        (bytes, row) =>
          row.state === "queued" || row.state === "scheduled"
            ? bytes + row.size
            : bytes,
        0,
      );
    let remaining = MAX_SEND_BYTES - selectedBytes;
    const added: FileRow[] = [];
    for (const file of files) {
      if (file.size > remaining) continue;
      remaining -= file.size;
      const key = crypto.randomUUID();
      this.files.set(key, file);
      added.push({
        key,
        name: sanitizeName(file.name),
        size: file.size,
        state: "queued",
        bytes: 0,
        speed: 0,
      });
    }
    updateApp((state) => ({
      files: [...state.files, ...added],
      error:
        added.length < files.length
          ? "Keep each send at 512 MB or less. Choose smaller files or send them in separate batches."
          : "",
    }));
  }

  remove(key: string) {
    if (this.outbound?.key === key) return;
    this.files.delete(key);
    updateApp((state) => ({
      files: state.files.filter((file) => file.key !== key),
    }));
  }

  sendBatch() {
    if (
      !this.control ||
      this.outbound ||
      this.batch.length ||
      !useApp.getState().verification
    )
      return;
    const queued = useApp
      .getState()
      .files.filter((row) => row.state === "queued");
    if (queued.reduce((total, row) => total + row.size, 0) > MAX_SEND_BYTES) {
      updateApp({ error: "Remove files until the total is 512 MB or less." });
      return;
    }
    const batch = new Set(queued.map((row) => row.key));
    this.batch = [...batch];
    updateApp((state) => ({
      files: state.files.map((row) =>
        row.state === "queued" && batch.has(row.key)
          ? { ...row, state: "scheduled" }
          : row,
      ),
    }));
    this.next();
  }

  async accept(pickLocation: boolean) {
    const current = this.inbound;
    if (
      !current ||
      current.receiver ||
      useApp.getState().accepting ||
      !useApp.getState().verification
    )
      return;
    const { offer, key, abort } = current;
    updateApp({ accepting: true, error: "" });
    let sink: Awaited<ReturnType<typeof openSink>> | undefined;
    try {
      sink = await openSink(offer.name, offer.size, abort.signal, pickLocation);
      if (this.inbound !== current || abort.signal.aborted) {
        await sink.abort();
        return;
      }
      const progress = progressReporter((bytes, speed) =>
        updateFile("incoming", key, { bytes, speed }),
      );
      current.receiver = new Receiver(
        offer,
        sink,
        (through, bytes) => {
          progress(bytes);
          this.send({ type: "file_credit", id: offer.id, through });
        },
        (error) => {
          if (this.inbound !== current) return;
          this.inbound = undefined;
          if (error) {
            updateFile("incoming", key, {
              state: "failed",
              detail: errors[error],
            });
            this.send({
              type: "file_error",
              id: offer.id,
              by: "receiver",
              reason: error,
            });
          } else {
            updateFile("incoming", key, {
              state: "complete",
              bytes: offer.size,
            });
            this.send({ type: "file_ack", id: offer.id });
          }
        },
      );
      updateFile("incoming", key, { state: "receiving", detail: undefined });
      this.send({ type: "file_accept", id: offer.id });
    } catch (error) {
      await sink?.abort().catch(() => {});
      if (this.inbound !== current) return;
      if (error instanceof DOMException && error.name === "AbortError") {
        updateFile("incoming", key, {
          detail: "No save location selected. You can accept again or decline.",
        });
      } else {
        updateFile("incoming", key, {
          detail:
            "This browser could not open a download. Try a different save option or free some storage.",
        });
      }
    } finally {
      if (this.inbound === current) updateApp({ accepting: false });
    }
  }

  decline() {
    const current = this.inbound;
    if (!current || current.receiver) return;
    this.finishIncoming("declined");
    this.send({ type: "file_decline", id: current.offer.id });
  }

  cancel(key: string) {
    const outgoing = this.outbound;
    const incoming = this.inbound;
    if (outgoing?.key === key) {
      this.send({ type: "file_cancel", id: outgoing.id, by: "sender" });
      this.finishOutgoing("canceled");
    } else if (incoming?.key === key) {
      this.finishIncoming("canceled");
      this.send({ type: "file_cancel", id: incoming.offer.id, by: "receiver" });
    }
  }

  private connect(control: RTCDataChannel, data: RTCDataChannel, max: number) {
    this.control = control;
    this.data = data;
    this.max = max;
    this.nextId = 0;
    this.highestOffer = -1;
    data.bufferedAmountLowThreshold = LOW_WATER;
    prepareDownloads();
    control.onmessage = ({ data: raw }) => {
      if (typeof raw !== "string" || raw.length > 4096) return;
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        return;
      }
      const result = controlMessage.safeParse(value);
      if (result.success) this.handle(result.data);
    };
    data.onmessage = ({ data: frame }) => {
      if (frame instanceof ArrayBuffer) this.inbound?.receiver?.receive(frame);
    };
  }

  private disconnect() {
    if (this.control) this.control.onmessage = null;
    if (this.data) this.data.onmessage = null;
    this.control = undefined;
    this.data = undefined;
    this.batch = [];
    updateApp((state) => ({
      files: state.files.map((row) =>
        row.state === "scheduled" ? { ...row, state: "queued" } : row,
      ),
    }));
    this.finishOutgoing(
      "failed",
      "The other device disconnected. Add the file again to retry.",
    );
    this.finishIncoming(
      "failed",
      "The other device disconnected before the file was saved.",
    );
  }

  private send(message: ControlMessage) {
    if (this.control?.readyState !== "open") return;
    try {
      this.control.send(JSON.stringify(message));
    } catch {
      /* Connection state updates separately. */
    }
  }

  private next() {
    if (this.outbound || !this.control) return;
    while (this.batch.length) {
      const key = this.batch.shift()!;
      const file = this.files.get(key);
      if (!file) continue;
      const id = this.nextId++;
      this.outbound = { id, key, file };
      updateFile("files", key, { state: "offered" });
      this.send({
        type: "file_offer",
        id,
        name: sanitizeName(file.name),
        size: file.size,
        mime: file.type.slice(0, 120),
      });
      break;
    }
  }

  private handle(message: ControlMessage) {
    const outgoing = this.outbound;
    const incoming = this.inbound;
    switch (message.type) {
      case "file_offer": {
        if (incoming || message.id <= this.highestOffer) return;
        this.highestOffer = message.id;
        if (message.size > MAX_SEND_BYTES) {
          this.send({ type: "file_decline", id: message.id });
          updateApp({
            error: "The other device offered a file larger than 512 MB.",
          });
          return;
        }
        const offer = { ...message, name: sanitizeName(message.name) };
        const key = crypto.randomUUID();
        this.inbound = { offer, key, abort: new AbortController() };
        updateApp((state) => ({
          accepting: false,
          incoming: [
            ...state.incoming,
            {
              key,
              name: offer.name,
              size: offer.size,
              state: "offered",
              bytes: 0,
              speed: 0,
            },
          ],
        }));
        break;
      }
      case "file_accept":
        if (outgoing?.id === message.id && !outgoing.sender)
          void this.startOutgoing(outgoing);
        break;
      case "file_decline":
        if (outgoing?.id === message.id && !outgoing.sender)
          this.finishOutgoing("declined");
        break;
      case "file_credit":
        if (outgoing?.id === message.id)
          outgoing.sender?.credit(message.through);
        break;
      case "file_complete":
        if (incoming?.offer.id === message.id)
          incoming.receiver?.complete(message.sha256);
        break;
      case "file_ack":
        if (outgoing?.id === message.id && outgoing.sender)
          this.finishOutgoing("complete");
        break;
      case "file_cancel":
        if (message.by === "receiver" && outgoing?.id === message.id)
          this.finishOutgoing("canceled");
        if (message.by === "sender" && incoming?.offer.id === message.id)
          this.finishIncoming("canceled");
        break;
      case "file_error":
        if (message.by === "receiver" && outgoing?.id === message.id)
          this.finishOutgoing("failed", errors[message.reason]);
        if (message.by === "sender" && incoming?.offer.id === message.id)
          this.finishIncoming("failed", errors[message.reason]);
        break;
      case "ping":
        break;
    }
  }

  private async startOutgoing(outgoing: Outbound) {
    if (!this.data) return;
    const { id, key, file } = outgoing;
    try {
      const progress = progressReporter((bytes, speed) =>
        updateFile("files", key, { bytes, speed }),
      );
      outgoing.sender = new Sender(file, id, this.data, this.max, progress);
      updateFile("files", key, { state: "sending" });
      const sha256 = await outgoing.sender.run();
      if (this.outbound === outgoing)
        this.send({ type: "file_complete", id, sha256 });
    } catch {
      if (this.outbound !== outgoing) return;
      this.send({ type: "file_error", id, by: "sender", reason: "read" });
      this.finishOutgoing("failed", errors.read);
    }
  }

  private finishOutgoing(
    state: "complete" | "declined" | "canceled" | "failed",
    detail?: string,
  ) {
    const outgoing = this.outbound;
    if (!outgoing) return;
    this.outbound = undefined;
    outgoing.sender?.close();
    this.files.delete(outgoing.key);
    updateFile("files", outgoing.key, {
      state,
      detail,
      ...(state === "complete" ? { bytes: outgoing.file.size } : {}),
    });
    this.next();
  }

  private finishIncoming(
    state: "declined" | "canceled" | "failed",
    detail?: string,
  ) {
    const incoming = this.inbound;
    if (!incoming) return;
    this.inbound = undefined;
    incoming.abort.abort();
    incoming.receiver?.close();
    updateFile("incoming", incoming.key, { state, detail });
    updateApp({ accepting: false });
  }
}

export const transfers = new Transfers();
