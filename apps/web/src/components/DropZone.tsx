import { FileUp, Files, Plus } from "lucide-react";
import { useRef, useState } from "react";

interface Props {
  compact?: boolean;
  onFiles: (files: File[]) => void;
}

export function DropZone({ compact, onFiles }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const depth = useRef(0);
  const [dragging, setDragging] = useState(false);
  return (
    <div
      className={`drop-zone${compact ? " compact" : ""}${dragging ? " dragging" : ""}`}
      onDragEnter={(event) => {
        event.preventDefault();
        if (!event.dataTransfer.types.includes("Files")) return;
        depth.current++;
        setDragging(true);
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setDragging(false);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        event.preventDefault();
        depth.current = 0;
        setDragging(false);
        onFiles(Array.from(event.dataTransfer.files));
      }}
    >
      <input
        ref={input}
        type="file"
        multiple
        hidden
        data-testid="file-input"
        onChange={(event) => {
          onFiles(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      {compact ? (
        <button
          className="button secondary"
          onClick={() => input.current?.click()}
        >
          <Plus size={18} /> Add files
        </button>
      ) : (
        <>
          <span className="drop-symbol" aria-hidden="true">
            <Files size={31} strokeWidth={1.7} />
          </span>
          <h2>{dragging ? "Drop to add files" : "Choose files to send"}</h2>
          <p>
            Choose multiple files, up to 512 MB total.
            <span className="drag-hint"> You can also drag them here.</span>
          </p>
          <button
            className="button primary"
            onClick={() => input.current?.click()}
          >
            <FileUp size={18} /> Choose files
          </button>
        </>
      )}
    </div>
  );
}
