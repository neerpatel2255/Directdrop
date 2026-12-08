import { Check, File, X } from "lucide-react";
import { formatBytes, formatEta } from "../lib/format";
import type { FileRow, FileState } from "../store/app";

const stateLabel: Record<FileState, string> = {
  queued: "Ready to send",
  scheduled: "In queue",
  offered: "Waiting for approval",
  sending: "Sending",
  receiving: "Receiving",
  complete: "Verified",
  declined: "Declined",
  canceled: "Canceled",
  failed: "Failed",
};

export function FileList({
  rows,
  onRemove,
  onCancel,
}: {
  rows: FileRow[];
  onRemove?: (key: string) => void;
  onCancel?: (key: string) => void;
}) {
  return (
    <ul className="file-list">
      {rows.map((row) => {
        const active = row.state === "sending" || row.state === "receiving";
        const percent = row.size
          ? Math.min(100, Math.floor((row.bytes / row.size) * 100))
          : 0;
        return (
          <li key={row.key} className="file-row">
            <span className="file-icon">
              <File size={19} aria-hidden="true" />
            </span>
            <div className="file-info">
              <strong title={row.name}>{row.name}</strong>
              <div className="file-meta">
                <span>{formatBytes(row.size)}</span>
                {row.state !== "queued" && <span>{stateLabel[row.state]}</span>}
                {active && row.speed > 0 && (
                  <span>{formatBytes(row.speed)}/s</span>
                )}
                {active && row.speed > 0 && row.bytes < row.size && (
                  <span>{formatEta((row.size - row.bytes) / row.speed)}</span>
                )}
              </div>
              {active && (
                <progress
                  aria-label={`Transfer progress for ${row.name}`}
                  max={100}
                  value={percent}
                />
              )}
              {row.detail && <div className="file-detail">{row.detail}</div>}
            </div>
            {row.state === "complete" && (
              <Check className="success-icon" size={19} aria-hidden="true" />
            )}
            {(row.state === "queued" || row.state === "scheduled") &&
              onRemove && (
                <button
                  className="icon-button"
                  aria-label={`Remove ${row.name}`}
                  onClick={() => onRemove(row.key)}
                >
                  <X size={18} />
                </button>
              )}
            {(active || row.state === "offered") && onCancel && (
              <button
                className="icon-button"
                aria-label={`Cancel ${row.name}`}
                onClick={() => onCancel(row.key)}
              >
                <X size={18} />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
