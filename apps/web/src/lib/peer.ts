import type { SignalData } from "@directdrop/shared";
import { verificationCode } from "./crypto";

export interface PeerEvents {
  signal: (data: SignalData) => void;
  ready: (
    control: RTCDataChannel,
    data: RTCDataChannel,
    maxMessageSize: number,
  ) => void;
  verification: (code: string) => void;
  route: (route: "direct" | "relay") => void;
  failed: () => void;
}

export class Peer {
  private pc: RTCPeerConnection;
  private control: RTCDataChannel;
  private data: RTCDataChannel;
  private closed = false;
  private ready = false;
  private makingOffer = false;
  private ignoreOffer = false;
  private settingAnswer = false;
  private canOffer: boolean;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private signals = Promise.resolve();
  private repair?: number;
  private fail?: number;
  private stats?: number;

  constructor(
    iceServers: RTCIceServer[],
    private polite: boolean,
    private events: PeerEvents,
  ) {
    this.canOffer = !polite;
    this.pc = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy:
        import.meta.env.VITE_ICE_TRANSPORT_POLICY === "relay" ? "relay" : "all",
    });
    this.control = this.pc.createDataChannel("control", {
      negotiated: true,
      id: 0,
    });
    this.data = this.pc.createDataChannel("data", { negotiated: true, id: 1 });
    this.data.binaryType = "arraybuffer";

    this.control.onopen = this.data.onopen = () => this.onOpen();
    this.control.onclose = this.data.onclose = () => {
      if (!this.closed) this.events.failed();
    };
    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed)
        this.events.signal(candidate.toJSON() as SignalData);
    };
    this.pc.onnegotiationneeded = () => {
      if (this.canOffer)
        this.enqueue(async () => {
          try {
            this.makingOffer = true;
            await this.pc.setLocalDescription();
            this.sendDescription();
          } finally {
            this.makingOffer = false;
          }
        });
    };
    this.pc.onconnectionstatechange = () => this.connectionChanged();
    this.fail = window.setTimeout(() => this.events.failed(), 25_000);
  }

  receive(data: SignalData) {
    this.enqueue(async () => {
      if ("sdp" in data) {
        const ready =
          !this.makingOffer &&
          (this.pc.signalingState === "stable" || this.settingAnswer);
        this.ignoreOffer = !this.polite && data.type === "offer" && !ready;
        if (this.ignoreOffer) return;
        this.settingAnswer = data.type === "answer";
        await this.pc.setRemoteDescription(data);
        this.settingAnswer = false;
        this.canOffer = true;
        if (data.type === "offer") {
          await this.pc.setLocalDescription();
          this.sendDescription();
        }
        for (const candidate of this.pendingCandidates.splice(0))
          await this.pc.addIceCandidate(candidate);
      } else if (!this.ignoreOffer) {
        if (!this.pc.remoteDescription) this.pendingCandidates.push(data);
        else await this.pc.addIceCandidate(data);
      }
    });
  }

  restart(iceServers?: RTCIceServer[]) {
    if (this.closed) return;
    if (iceServers)
      this.pc.setConfiguration({ ...this.pc.getConfiguration(), iceServers });
    this.canOffer = true;
    this.pc.restartIce();
  }

  close() {
    this.closed = true;
    window.clearTimeout(this.repair);
    window.clearTimeout(this.fail);
    window.clearInterval(this.stats);
    this.control.close();
    this.data.close();
    this.pc.close();
  }

  private enqueue(operation: () => Promise<void>) {
    this.signals = this.signals
      .then(async () => {
        if (!this.closed) await operation();
      })
      .catch(() => {
        if (!this.closed) this.events.failed();
      });
  }

  private sendDescription() {
    const local = this.pc.localDescription;
    if (
      this.closed ||
      !local ||
      (local.type !== "offer" && local.type !== "answer")
    )
      return;
    this.events.signal({ type: local.type, sdp: local.sdp });
  }

  private onOpen() {
    if (
      this.closed ||
      this.ready ||
      this.control.readyState !== "open" ||
      this.data.readyState !== "open"
    )
      return;
    this.ready = true;
    window.clearTimeout(this.fail);
    this.events.ready(
      this.control,
      this.data,
      this.pc.sctp?.maxMessageSize || 65_536,
    );
    const local = this.pc.localDescription?.sdp;
    const remote = this.pc.remoteDescription?.sdp;
    if (local && remote) {
      void verificationCode(local, remote)
        .then((code) => {
          if (!this.closed) this.events.verification(code);
        })
        .catch(() => {
          if (!this.closed) this.events.failed();
        });
    }
    void this.readRoute();
    this.stats = window.setInterval(() => {
      void this.readRoute();
    }, 3000);
  }

  private connectionChanged() {
    if (this.closed) return;
    const state = this.pc.connectionState;
    if (state === "connected") {
      window.clearTimeout(this.repair);
      this.repair = undefined;
      if (this.ready) window.clearTimeout(this.fail);
    } else if (state === "failed" || state === "disconnected") {
      if (this.repair !== undefined) return;
      this.repair = window.setTimeout(
        () => {
          this.repair = undefined;
          this.restart();
          window.clearTimeout(this.fail);
          this.fail = window.setTimeout(() => {
            if (this.pc.connectionState !== "connected") this.events.failed();
          }, 12_000);
        },
        state === "failed" ? 0 : 2500,
      );
    }
  }

  private async readRoute() {
    try {
      const stats = await this.pc.getStats();
      let selectedId: string | undefined;
      let nominated:
        { localCandidateId: string; remoteCandidateId: string } | undefined;
      stats.forEach((report) => {
        if (report.type === "transport" && report.selectedCandidatePairId)
          selectedId = report.selectedCandidatePairId;
        if (
          report.type === "candidate-pair" &&
          report.nominated &&
          report.state === "succeeded"
        )
          nominated = report;
      });
      const route = selectedId ? stats.get(selectedId) : nominated;
      if (!route || this.closed) return;
      const local = stats.get(route.localCandidateId);
      const remote = stats.get(route.remoteCandidateId);
      if (local && remote)
        this.events.route(
          local.candidateType === "relay" || remote.candidateType === "relay"
            ? "relay"
            : "direct",
        );
    } catch {
      // A closed or changing ICE transport may not have a selected pair yet.
    }
  }
}
