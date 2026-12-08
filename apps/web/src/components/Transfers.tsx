import { ArrowRight, HardDrive } from "lucide-react";
import { useEffect } from "react";
import { formatBytes } from "../lib/format";
import { BLOB_LIMIT } from "../lib/transfer/protocol";
import { transfers } from "../lib/transfer/queue";
import { useApp } from "../store/app";
import { DropZone } from "./DropZone";
import { FileList } from "./FileList";
import { Modal } from "./Modal";

function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;
    let lock: WakeLockSentinel | undefined;
    let disposed = false;
    let requesting = false;
    async function hold() {
      if (
        disposed ||
        requesting ||
        document.visibilityState !== "visible" ||
        (lock && !lock.released)
      )
        return;
      requesting = true;
      try {
        const granted = await navigator.wakeLock.request("screen");
        if (disposed) await granted.release();
        else lock = granted;
      } catch {
        // A browser or OS can decline a wake lock.
      } finally {
        requesting = false;
      }
    }
    void hold();
    document.addEventListener("visibilitychange", hold);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", hold);
      void lock?.release().catch(() => {});
    };
  }, [active]);
}

export function Transfers({ hideOffer }: { hideOffer: boolean }) {
  const { files, incoming, status, verification, accepting } = useApp();
  const connected = status === "connected";
  const queued = files.filter((row) => row.state === "queued");
  const outgoingCount = queued.length;
  const offer = incoming.find((row) => row.state === "offered");
  const running =
    files.some((row) => row.state === "sending") ||
    incoming.some((row) => row.state === "receiving");
  const outgoingProgress = files.some(
    (row) =>
      row.state === "scheduled" ||
      row.state === "sending" ||
      row.state === "offered",
  );
  const received = incoming.filter((row) => row.state !== "offered");
  useWakeLock(running);

  return (
    <>
      {(connected || !!files.length) && (
        <div className="transfer-section">
          <div className="list-heading">
            <h2>Send files</h2>
            {outgoingCount > 0 && (
              <span>
                {formatBytes(
                  queued.reduce((total, row) => total + row.size, 0),
                )}{" "}
                of 512 MB selected
              </span>
            )}
          </div>
          <DropZone
            onFiles={(files) => transfers.add(files)}
            compact={files.length > 0 || received.length > 0}
          />
          {!!files.length && (
            <FileList
              rows={files}
              onRemove={(key) => transfers.remove(key)}
              onCancel={(key) => transfers.cancel(key)}
            />
          )}
          {outgoingCount > 0 && connected && (
            <div className="panel-foot">
              <span>
                {outgoingProgress
                  ? "Finish the current send to start the next one."
                  : "The receiver reviews each file before it starts."}
              </span>
              <button
                className="button primary"
                disabled={!verification || outgoingProgress}
                onClick={() => transfers.sendBatch()}
              >
                {outgoingProgress
                  ? "Send next batch"
                  : outgoingCount === 1
                    ? "Send file"
                    : `Send ${outgoingCount} files`}{" "}
                <ArrowRight size={17} />
              </button>
            </div>
          )}
        </div>
      )}
      {!!received.length && (
        <div className="transfer-section">
          <div className="list-heading">
            <h2>Received files</h2>
          </div>
          <FileList rows={received} onCancel={(key) => transfers.cancel(key)} />
        </div>
      )}
      {offer && !hideOffer && (
        <Modal
          key={offer.key}
          title="Incoming file"
          onDismiss={() => transfers.decline()}
        >
          <div className="offer-file">
            <HardDrive size={23} aria-hidden="true" />
            <div>
              <strong>{offer.name}</strong>
              <p>{formatBytes(offer.size)}</p>
            </div>
          </div>
          <p>
            Compare this verification code on both devices{" "}
            <strong>{verification || "Checking…"}</strong>
          </p>
          {offer.size > BLOB_LIMIT && (
            <p>
              Keep your screen on. Make sure your device has enough space for
              this download.
            </p>
          )}
          {offer.detail && (
            <p className="message error" role="alert">
              {offer.detail}
            </p>
          )}
          <div className="button-row">
            <button
              className="button secondary"
              onClick={() => transfers.decline()}
            >
              Decline
            </button>
            {window.showSaveFilePicker && (
              <button
                className="button secondary"
                disabled={accepting || !verification}
                onClick={() => {
                  void transfers.accept(true);
                }}
              >
                Choose save location
              </button>
            )}
            <button
              className="button primary"
              disabled={accepting || !verification}
              onClick={() => {
                void transfers.accept(false);
              }}
            >
              {accepting ? "Preparing…" : "Accept"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
