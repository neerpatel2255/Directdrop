import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Link2,
  LockKeyhole,
  QrCode,
  Radio,
  Wifi,
} from "lucide-react";
import { useEffect, useState } from "react";
import { session } from "../lib/session";
import { useApp } from "../store/app";
import type { ReactNode } from "react";

const statuses = {
  home: "",
  pairing: "",
  waiting: "Waiting for another device",
  connecting: "Connecting devices…",
  connected: "Connected",
  disconnected: "Connection interrupted",
};

export function Room({ children }: { children?: ReactNode }) {
  const { code, status, route, verification, signaling } = useApp();
  const [qr, setQr] = useState("");
  const [qrOpened, setQrOpened] = useState(false);
  const [copy, setCopy] = useState("");
  const link = `${location.origin}/r/${code}`;

  useEffect(() => {
    if (!qrOpened) return;
    let current = true;
    void import("qrcode")
      .then(({ default: qrcode }) =>
        qrcode.toDataURL(link, { margin: 2, width: 200 }),
      )
      .then((result) => {
        if (current) setQr(result);
      })
      .catch(() => {
        if (current) setQr("error");
      });
    return () => {
      current = false;
    };
  }, [qrOpened, link]);

  async function copyValue(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopy(`${label} copied.`);
    } catch {
      setCopy(
        "Clipboard unavailable. Select and copy the room code or link below.",
      );
    }
  }

  return (
    <section className="work-panel room-panel" aria-label="Transfer room">
      <div className="room-top">
        <button className="text-button" onClick={() => session.leave()}>
          <ArrowLeft size={17} /> Leave room
        </button>
        <span className={`status-badge ${status}`} role="status">
          <span className="status-dot" />
          {statuses[status]}
        </span>
      </div>
      {status !== "connected" && (
        <>
          <div className="room-main">
            <span className="drop-symbol">
              <Link2 size={30} />
            </span>
            <h2>
              {status === "disconnected"
                ? "Reconnect your devices"
                : "Share this room"}
            </h2>
            <p>
              Send the link or room code to the device receiving your files.
            </p>
            <button
              className="room-code"
              onClick={() => {
                void copyValue(code, "Room code");
              }}
              aria-label={`Copy room code ${code}`}
            >
              <span>{code}</span>
              <Copy size={19} />
            </button>
            <div className="button-row centered">
              <button
                className="button primary"
                onClick={() => {
                  void copyValue(link, "Share link");
                }}
              >
                <Copy size={17} /> Copy link
              </button>
              <button
                className="button secondary"
                aria-expanded={qrOpened}
                onClick={() => setQrOpened(!qrOpened)}
              >
                <QrCode size={18} />{" "}
                {qrOpened ? "Hide QR code" : "Show QR code"}
              </button>
            </div>
            {qrOpened && (
              <div className="qr-area">
                {qr && qr !== "error" ? (
                  <img
                    src={qr}
                    width={200}
                    height={200}
                    alt="Scan to open this transfer room"
                  />
                ) : (
                  <p>
                    {qr === "error"
                      ? "Could not make a QR code. Use the share link."
                      : "Making QR code…"}
                  </p>
                )}
              </div>
            )}
            <span className="copy-status" role="status">
              {copy}
            </span>
            <input
              className="room-link"
              aria-label="Share link"
              value={link}
              readOnly
              onFocus={(event) => event.target.select()}
            />
          </div>
          {status === "disconnected" && (
            <div className="panel-foot">
              <span>Create a fresh connection.</span>
              <button
                className="button primary"
                onClick={() => session.retry()}
              >
                Retry <ArrowRight size={18} />
              </button>
            </div>
          )}
        </>
      )}
      {status === "connected" && (
        <div className="connection-info">
          <div className="verification">
            <LockKeyhole size={21} aria-hidden="true" />
            <div>
              <span>Does this code match on both devices?</span>
              <strong>{verification || "Checking…"}</strong>
            </div>
          </div>
          {route && (
            <span className="route-badge">
              {route === "relay" ? <Radio size={16} /> : <Wifi size={16} />}
              {route === "relay" ? "Relayed (slower)" : "Direct connection"}
            </span>
          )}
        </div>
      )}
      {signaling === "offline" && status === "connected" && (
        <p className="room-notice" role="status">
          Pairing server is reconnecting. Keep both devices connected.
        </p>
      )}
      {children}
    </section>
  );
}
