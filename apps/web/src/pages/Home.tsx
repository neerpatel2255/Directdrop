import { ArrowDownToLine, ArrowRight, Files, Link2, Send } from "lucide-react";
import { useState } from "react";
import { DropZone } from "../components/DropZone";
import { FileList } from "../components/FileList";
import { formatBytes } from "../lib/format";
import { session } from "../lib/session";
import { useApp } from "../store/app";

export function Home({
  receive,
  setReceive,
  add,
  remove,
}: {
  receive: boolean;
  setReceive: (value: boolean) => void;
  add: (files: File[]) => void;
  remove: (key: string) => void;
}) {
  const [code, setCode] = useState("");
  const { files, status } = useApp();
  const selected = files.filter((file) => file.state === "queued");
  const busy = status === "pairing";

  return (
    <section className="work-panel" aria-label="File sharing">
      <div className="mode-picker" aria-label="Transfer mode">
        <button aria-pressed={!receive} onClick={() => setReceive(false)}>
          <Send size={17} /> Send files
        </button>
        <button aria-pressed={receive} onClick={() => setReceive(true)}>
          <ArrowDownToLine size={19} /> Receive files
        </button>
      </div>
      {receive ? (
        <form
          className="join-form"
          onSubmit={(event) => {
            event.preventDefault();
            session.join(code);
          }}
        >
          <span className="drop-symbol">
            <Link2 size={28} aria-hidden="true" />
          </span>
          <h2>Join a transfer</h2>
          <p>Enter the room code or share link from the sender.</p>
          <label htmlFor="room-input">Room code or link</label>
          <input
            id="room-input"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="ABC-DEF-GHJK"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            required
          />
          <button className="button primary" type="submit" disabled={busy}>
            {busy ? "Joining…" : "Join room"}
            <ArrowRight size={18} />
          </button>
        </form>
      ) : (
        <>
          <DropZone onFiles={add} compact={selected.length > 0} />
          {selected.length > 0 && (
            <>
              <div className="list-heading">
                <h2>Files to send</h2>
                <span>
                  {selected.length} {selected.length === 1 ? "file" : "files"} ·{" "}
                  {formatBytes(
                    selected.reduce((size, file) => size + file.size, 0),
                  )}{" "}
                  of 512 MB
                </span>
              </div>
              <FileList rows={selected} onRemove={remove} />
            </>
          )}
          <div className="panel-foot">
            {selected.length ? (
              <span>Pair once to send all your selected files.</span>
            ) : (
              <span>
                <Files size={16} /> Share documents, photos, videos, and more.
              </span>
            )}
            <button
              className={`button ${selected.length ? "primary" : "quiet"}`}
              onClick={() => session.create()}
              disabled={busy}
            >
              {busy
                ? "Creating…"
                : selected.length
                  ? "Create share link"
                  : "Create a link"}
              <ArrowRight size={17} />
            </button>
          </div>
        </>
      )}
    </section>
  );
}
