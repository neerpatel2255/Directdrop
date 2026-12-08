import { CircleAlert, LockKeyhole, Moon, Send, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Guide } from "./components/Guide";
import { Modal } from "./components/Modal";
import { Nearby } from "./components/Nearby";
import { Transfers } from "./components/Transfers";
import { session } from "./lib/session";
import { transfers } from "./lib/transfer/queue";
import { prepareDownloads } from "./lib/transfer/sink";
import { Home } from "./pages/Home";
import { Room } from "./pages/Room";
import { updateApp, useApp } from "./store/app";
import "./styles.css";

const routeCode = () => location.pathname.match(/^\/r\/([^/]+)\/?$/i)?.[1];

function App() {
  const [receive, setReceive] = useState(() => Boolean(routeCode()));
  const [privacy, setPrivacy] = useState(false);
  const [dark, setDark] = useState(
    () =>
      localStorage.getItem("directdrop-theme") === "dark" ||
      (localStorage.getItem("directdrop-theme") === null &&
        matchMedia("(prefers-color-scheme: dark)").matches),
  );
  const { status, error, notice, invite } = useApp();
  const inRoom = status !== "home" && status !== "pairing";

  useEffect(() => {
    if (inRoom) prepareDownloads();
  }, [inRoom]);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);

  useEffect(() => {
    const visitor = () => {
      const code = routeCode();
      if (code) {
        setReceive(true);
        session.join(code, true);
      }
    };
    const historyChanged = () => {
      session.leave({ navigate: false });
      visitor();
    };
    const leaving = () =>
      session.leave({ navigate: false, preserveRoom: true });
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) visitor();
    };
    visitor();
    window.addEventListener("pageshow", restored);
    window.addEventListener("popstate", historyChanged);
    window.addEventListener("pagehide", leaving);
    return () => {
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("popstate", historyChanged);
      window.removeEventListener("pagehide", leaving);
    };
  }, []);

  return (
    <div className="site-shell">
      <header className="site-header">
        <div className="site-width header-inner">
          <a
            className="brand"
            href="/"
            onClick={(event) => {
              if (
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              event.preventDefault();
              session.leave();
              setReceive(false);
            }}
          >
            <span className="brand-icon">
              <Send size={20} strokeWidth={1.9} />
            </span>
            DirectDrop
          </a>
          <nav aria-label="Site">
            <a className="nav-link" href="#how-it-works">
              How it works
            </a>
            <button
              className="icon-button theme-button"
              aria-label={dark ? "Use light theme" : "Use dark theme"}
              title={dark ? "Use light theme" : "Use dark theme"}
              onClick={() => {
                localStorage.setItem(
                  "directdrop-theme",
                  dark ? "light" : "dark",
                );
                setDark(!dark);
              }}
            >
              {dark ? <Sun size={20} /> : <Moon size={20} />}
            </button>
          </nav>
        </div>
      </header>
      <main className="site-width">
        <section className="intro" aria-labelledby="main-heading">
          <h1 id="main-heading">
            {inRoom
              ? "Your transfer room"
              : receive
                ? "Receive files directly."
                : "Send files directly."}
          </h1>
          <p>
            {inRoom
              ? "Keep this tab open and your screen on until the transfer finishes."
              : receive
                ? "Join with the sender’s room code or link, then choose which files to save."
                : "Share files from one device to another. No uploads, no account."}
          </p>
        </section>
        <div className="layout">
          <div className="work-column">
            {error && (
              <div className="message error" role="alert">
                <CircleAlert size={19} aria-hidden="true" />
                {error}
              </div>
            )}
            {notice && (
              <div className="message" role="status">
                {notice}
              </div>
            )}
            {inRoom ? (
              <Room>
                <Transfers hideOffer={privacy} />
              </Room>
            ) : (
              <Home
                receive={receive}
                setReceive={(value) => {
                  setReceive(value);
                  updateApp({ error: "" });
                }}
                add={(files) => transfers.add(files)}
                remove={(key) => transfers.remove(key)}
              />
            )}
            {!inRoom && <Nearby />}
          </div>
          <Guide />
        </div>
      </main>
      <footer className="site-width site-footer">
        <span>DirectDrop</span>
        <button className="text-button" onClick={() => setPrivacy(true)}>
          <LockKeyhole size={15} /> Privacy
        </button>
      </footer>
      {privacy && (
        <Modal title="Transfer privacy" onDismiss={() => setPrivacy(false)}>
          <p>
            File names and contents travel through your encrypted device
            connection. The pairing server helps devices find each other. When a
            relay is needed, it forwards the encrypted traffic.
          </p>
          <p>
            Compare the six-digit verification code with the other device before
            accepting a file.
          </p>
          <div className="button-row">
            <button
              className="button primary"
              onClick={() => setPrivacy(false)}
            >
              Close
            </button>
          </div>
        </Modal>
      )}
      {invite && !privacy && (
        <Modal
          title="Nearby transfer invitation"
          onDismiss={() => session.answerInvite(invite.inviteId, false)}
        >
          <p>{invite.from.name} wants to connect to your device.</p>
          <div className="button-row">
            <button
              className="button secondary"
              onClick={() => session.answerInvite(invite.inviteId, false)}
            >
              Decline invitation
            </button>
            <button
              className="button primary"
              onClick={() => session.answerInvite(invite.inviteId, true)}
            >
              Accept invitation
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
