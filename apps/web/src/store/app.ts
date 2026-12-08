import { create } from "zustand";
import type { NearbyDevice } from "@directdrop/shared";

export type ConnectionState =
  "home" | "pairing" | "waiting" | "connecting" | "connected" | "disconnected";
export type FileState =
  | "queued"
  | "scheduled"
  | "offered"
  | "sending"
  | "receiving"
  | "complete"
  | "declined"
  | "canceled"
  | "failed";
export interface FileRow {
  key: string;
  name: string;
  size: number;
  state: FileState;
  bytes: number;
  speed: number;
  detail?: string;
}

interface AppState {
  status: ConnectionState;
  signaling: "offline" | "connecting" | "online";
  code: string;
  verification: string;
  route: "direct" | "relay" | "";
  error: string;
  notice: string;
  files: FileRow[];
  incoming: FileRow[];
  discovery: boolean;
  devices: NearbyDevice[];
  invite?: { inviteId: string; from: NearbyDevice };
  inviting: boolean;
  accepting: boolean;
}

export const useApp = create<AppState>(() => ({
  status: "home",
  signaling: "offline",
  code: "",
  verification: "",
  route: "",
  error: "",
  notice: "",
  files: [],
  incoming: [],
  discovery: false,
  devices: [],
  inviting: false,
  accepting: false,
}));

export const updateApp = useApp.setState;

export function updateFile(
  direction: "files" | "incoming",
  key: string,
  patch: Partial<FileRow>,
) {
  updateApp((state) => ({
    [direction]: state[direction].map((row) =>
      row.key === key ? { ...row, ...patch } : row,
    ),
  }));
}
