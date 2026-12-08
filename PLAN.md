# PLAN.md — "DirectDrop": Peer-to-Peer File Sharing Website

> Instructions for the coding agent (Codex): Read this whole file first. Build the project **phase by phase** in the order given. After each phase, run the checks listed for that phase and **do not move on until they pass**. Do not leave TODOs, stubs, mock code or placeholder text. When something in this plan is ambiguous, choose the simplest option that satisfies the Non-Negotiables and write the decision into `docs/DECISIONS.md`.

---

## 1. Goal

A website where a user can send any file **directly from one device to another** with no sign-up, no upload to a server, no waiting. The server only helps the two devices find each other. File bytes travel browser-to-browser over WebRTC and are encrypted end-to-end.

### Non-Negotiables

1. **Files never touch our server** (unless the WebRTC connection must fall back to a TURN relay, which only forwards encrypted bytes and stores nothing).
2. **No sign-up, no login, no install.** Page is usable in under 1 second on a normal connection.
3. **Transfer starts the moment the receiver clicks Accept.** No "uploading…" phase.
4. **Large files work** (target: 5 GB+) without crashing the tab or filling RAM.
5. **Secure by default:** HTTPS only, encrypted transport, unguessable room codes, receiver must accept, strict security headers.
6. **No bugs, no UI lag.** Main thread must never be blocked by hashing, chunking or progress updates (see Section 9 budgets).
7. Works on latest Chrome, Edge, Firefox, Safari (desktop) and Chrome Android, Safari iOS (with documented limits).

---

## 2. Tech Stack (fixed — do not substitute)

| Layer | Choice |
|---|---|
| Language | TypeScript everywhere (strict mode) |
| Monorepo | npm workspaces: `apps/web`, `apps/signaling`, `packages/shared` |
| Frontend | Vite + React 18 + Tailwind CSS |
| State | Zustand (small, no boilerplate) |
| Signaling server | Node.js 20 + `ws` (plain WebSocket, no Socket.io) |
| P2P | Browser WebRTC `RTCPeerConnection` + `RTCDataChannel` |
| STUN | `stun:stun.l.google.com:19302` plus own coturn |
| TURN | coturn with time-limited HMAC credentials (`use-auth-secret`) |
| Hashing | `hash-wasm` incremental SHA-256 inside a Web Worker |
| Saving to disk | File System Access API (`showSaveFilePicker`) where available, else `StreamSaver`-style service worker streaming, else in-memory Blob fallback with a size warning |
| QR | `qrcode` npm package |
| Validation | `zod` for all signaling messages (shared schemas in `packages/shared`) |
| Unit tests | Vitest |
| E2E tests | Playwright (two browser contexts in one test) |
| Lint/format | ESLint + Prettier, `tsc --noEmit` in CI |
| Containers | Docker + docker-compose (signaling + coturn + web static via Caddy) |
| CI | GitHub Actions: lint, typecheck, unit, e2e, build |

---

## 3. Repository Structure

```
/
├─ apps/
│  ├─ web/
│  │  ├─ src/
│  │  │  ├─ components/        # UI components
│  │  │  ├─ pages/             # Home, Room
│  │  │  ├─ lib/
│  │  │  │  ├─ signaling.ts    # WebSocket client w/ reconnect
│  │  │  │  ├─ peer.ts         # RTCPeerConnection manager
│  │  │  │  ├─ transfer/
│  │  │  │  │  ├─ sender.ts
│  │  │  │  │  ├─ receiver.ts
│  │  │  │  │  ├─ protocol.ts  # frame encode/decode
│  │  │  │  │  └─ sink.ts      # disk / blob writers
│  │  │  │  ├─ workers/
│  │  │  │  │  └─ hash.worker.ts
│  │  │  │  └─ crypto.ts       # fingerprint → verification code
│  │  │  ├─ store/
│  │  │  └─ main.tsx
│  │  ├─ public/sw.js          # service worker for streamed downloads
│  │  └─ index.html
│  └─ signaling/
│     └─ src/
│        ├─ server.ts
│        ├─ rooms.ts
│        ├─ turn-credentials.ts
│        ├─ rate-limit.ts
│        └─ logger.ts
├─ packages/shared/            # zod schemas, message types, constants
├─ e2e/                        # Playwright tests
├─ deploy/                     # docker-compose.yml, Caddyfile, turnserver.conf
├─ docs/                       # DECISIONS.md, SECURITY.md, TESTING.md
└─ PLAN.md
```

---

## 4. How It Works (flow)

1. **Sender** opens site → clicks "Send" → server creates a room with a random code → sender sees code + QR + link (`https://domain/r/ABC-123-XYZ`).
2. **Receiver** opens the link / scans QR / types code → joins the room (max **2 peers**).
3. Signaling server relays WebRTC **offer / answer / ICE candidates** between the two peers over WebSocket. Nothing else.
4. Browsers connect directly (STUN for NAT traversal, TURN as fallback). Both users see a **verification code** derived from the DTLS fingerprints.
5. Sender picks files (or drags and drops) → sends a **file offer** (name, size, type).
6. Receiver sees name and size → clicks **Accept** (or Decline).
7. Sender streams chunks; receiver writes straight to disk; both see live progress and speed.
8. Receiver verifies SHA-256 → "Done ✓". Connection stays open so more files can be sent. Either side can close.

Also include **same-network discovery** (Phase 6): users on the same public IP appear to each other as nearby devices with friendly names, so no code is needed.

---

## 5. Signaling Protocol (WebSocket, JSON, validated with zod)

Client → Server:

- `create_room` → server replies `room_created { code, iceServers }`
- `join_room { code }` → `room_joined { peerId, iceServers }` or `error { code: "ROOM_NOT_FOUND" | "ROOM_FULL" | "ROOM_EXPIRED" }`
- `signal { to, data }` where `data` is an SDP offer/answer or an ICE candidate
- `leave_room`
- `ping` / server `pong` every 20 s

Server → Client:

- `peer_joined { peerId }`, `peer_left { peerId }`, `signal { from, data }`, `error { code, message }`

Rules:

- Max message size 16 KB. Drop and close on invalid JSON or schema failure.
- Room codes: 10 characters from an unambiguous alphabet (no `0 O 1 I l`), generated with `crypto.randomBytes`, displayed as `ABC-DEF-GHJK`. Case-insensitive on input.
- Room expires 10 minutes after creation if nobody joins, and is deleted when empty.
- Server stores **only** in-memory room state. No database. No file names, no file contents, ever logged.
- `iceServers` returned include short-lived TURN credentials (TTL 1 hour): `username = <expiry>:<random>`, `credential = base64(HMAC-SHA1(secret, username))`.

---

## 6. Transfer Protocol (over RTCDataChannel)

Use **two data channels**:

- `control` (reliable, ordered): JSON messages — `file_offer`, `file_accept`, `file_decline`, `file_cancel`, `file_complete { sha256 }`, `file_ack`, `ping`.
- `data` (reliable, ordered, binary): file chunks.

Binary frame layout (little-endian):

```
[ 4 bytes fileIndex ][ 4 bytes chunkIndex ][ payload up to 64 KB ]
```

Sender algorithm:

1. Read the file with `file.stream()` / `slice()` in 64 KB chunks (**never** read the whole file into memory).
2. Set `data.bufferedAmountLowThreshold = 1 MB`. Before each send, if `bufferedAmount > 4 MB`, await the `bufferedamountlow` event (**backpressure is mandatory**).
3. Compute SHA-256 incrementally in the Web Worker, transferring chunk copies via `postMessage` with transferables where safe.
4. Update progress UI at most **every 100 ms** (throttled), never per chunk.
5. After the last chunk, send `file_complete { sha256 }`.

Receiver algorithm:

1. On `file_offer`, show Accept/Decline with file name (sanitized) and size.
2. On Accept: open the sink (File System Access writable stream → else service-worker stream → else Blob fallback).
3. Write each chunk sequentially; if the sink is slow, stop reading by not acking, so the sender slows via flow control.
4. On `file_complete`, compare hashes. On mismatch show an error and delete the partial file when possible.
5. Support **cancel** from either side at any moment and clean up resources.

Multiple files: queue them, send one after another (Phase 6: optional parallel channels for speed on large single files after benchmarking proves a gain).

---

## 7. UI / UX Requirements

Pages: **Home** (Send / Receive), **Room** (connection + transfer).

- Landing page loads fast: no heavy images, system fonts or one self-hosted font, total JS for first paint **< 150 KB gzipped**. Lazy-load QR, worker and rarely used code.
- Big drop zone + "Choose files" button; paste a code or link to join.
- Show: connection state (Waiting → Connecting → Connected (direct / relayed) ), verification code, file list with per-file progress bar, speed (MB/s), ETA, Cancel button.
- Show a clear **"Direct connection"** vs **"Relayed (slower)"** badge using `RTCPeerConnection.getStats()`.
- Accept/Decline dialog on the receiver for every file offer.
- Mobile-first responsive, dark and light mode, keyboard accessible, ARIA labels, proper focus handling, `prefers-reduced-motion` respected.
- Friendly errors: room not found, room full, connection failed (with "Retry"), browser not supported, peer disconnected mid-transfer, disk write failed, hash mismatch.
- Warn mobile users to **keep the screen on** (use the Screen Wake Lock API when available).
- Auto-reconnect signaling WebSocket with exponential backoff (max 30 s). Do not drop an active P2P transfer when only signaling reconnects.

---

## 8. Security Requirements

- **Transport:** DTLS encryption from WebRTC DataChannel (end-to-end). HTTPS and WSS only in production, HSTS enabled.
- **Verification code:** derive a 6-digit (or 4-emoji) code from the SHA-256 of both DTLS fingerprints (sorted) so users can compare it out loud to detect man-in-the-middle. Show it prominently with "Matches on both devices?".
- **Consent:** transfer never starts without the receiver clicking Accept.
- **Rooms:** 2 peers max, unguessable code (≥ 50 bits entropy), 10-minute idle expiry, join attempts rate-limited (e.g. 10 failed joins/min per IP → temporary block).
- **Server hardening:** zod validation on every message, max payload size, per-IP connection limit, per-connection message rate limit, heartbeat to kill dead sockets, no stack traces to clients.
- **Headers (set by Caddy/server):** `Content-Security-Policy` (default-src 'self'; connect-src 'self' wss://domain; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`.
- **Input handling:** sanitize displayed file names (strip path separators, control characters, RTL override characters, cap length to 200). Render with React text nodes only, never `dangerouslySetInnerHTML`. Never trust the file type sent by the peer.
- **Privacy:** no analytics that track file names or contents; no cookies required; logs contain no file metadata and truncated IPs.
- **TURN:** time-limited credentials, deny relaying to private IP ranges (`denied-peer-ip` rules in coturn), bandwidth/session quotas.
- **Dependencies:** `npm audit` in CI, lockfile committed.
- Write `docs/SECURITY.md` describing the threat model and these measures.

---

## 9. Performance Budgets (must be measured, not guessed)

| Metric | Target |
|---|---|
| Lighthouse Performance (mobile) | ≥ 95 |
| First Contentful Paint | < 1.0 s on fast 4G |
| Time from "both connected" to first byte transferred | < 300 ms after Accept |
| Main-thread long tasks (> 50 ms) during a transfer | **0** |
| UI frame rate during transfer | 60 fps (no jank when dragging, scrolling, resizing) |
| Receiver memory during a 2 GB transfer | < 200 MB (streamed to disk) |
| LAN throughput (same Wi-Fi) | ≥ 60% of link speed; document measured MB/s |
| Signaling server | handles 1,000 concurrent rooms with < 150 MB RAM, p95 message latency < 50 ms |

Tuning rules:

- Hashing, chunk reading and framing happen off the main thread when possible; the main thread only updates progress (throttled).
- Avoid per-chunk React state updates; keep counters in refs/plain objects and flush to the store every 100 ms.
- Benchmark chunk sizes (16, 32, 64, 128 KB) and `bufferedAmount` thresholds and record results in `docs/DECISIONS.md`; keep the best default.
- Evaluate multiple parallel `data` channels for large files; keep only if benchmarks show a clear gain with no ordering bugs.
- Code-split, preload critical assets, compress with Brotli, immutable cache headers for hashed assets.

---

## 10. Build Phases

### Phase 0 — Scaffold
- Monorepo, TS strict, ESLint, Prettier, Vitest, Playwright, GitHub Actions, `npm run dev` starts web + signaling.
- **Check:** `npm run lint && npm run typecheck && npm test` all green on a fresh clone.

### Phase 1 — Signaling server
- Rooms, codes, join/leave, signal relay, expiry, heartbeat, zod validation, rate limits, TURN credential generation.
- **Check:** unit tests for room lifecycle, full-room rejection, expiry, malformed message handling, rate limiting; a load script opening 1,000 rooms.

### Phase 2 — Connection (MVP)
- Home + Room pages, signaling client with reconnect, `RTCPeerConnection` setup, perfect-negotiation pattern (handle glare), ICE restart on failure, connection-state UI.
- **Check:** Playwright test: two contexts connect via code and reach "Connected".

### Phase 3 — File transfer core
- Control/data channels, chunking, backpressure, accept/decline, progress, cancel, SHA-256 verification in a worker, disk sink with fallbacks.
- **Check:** Playwright tests transfer files of 1 KB, 0 bytes, 10 MB, 500 MB and verify byte-for-byte equality via hash; cancel mid-transfer from both sides; decline flow.

### Phase 4 — Security hardening
- Verification code, security headers, file-name sanitization, rate limits, CSP validated in the browser console with zero violations.
- **Check:** security test list in Section 11.3 passes; `docs/SECURITY.md` written.

### Phase 5 — UX polish and mobile
- Drag and drop, QR code, multiple files queue, speed/ETA, direct vs relayed badge, wake lock, dark mode, accessibility pass, error states.
- **Check:** Lighthouse (performance ≥ 95, accessibility ≥ 95, best-practices ≥ 95); manual test on a real Android and iPhone.

### Phase 6 — Convenience features
- Same-network discovery (group by public IP on the signaling server; show nearby devices with generated names, tap to send).
- Optional: text/clipboard sharing, send folder as multiple files.
- **Check:** two contexts with the same IP see each other and can transfer.

### Phase 7 — Deployment
- Dockerfiles, `docker-compose.yml` (signaling, coturn, Caddy with automatic HTTPS), env-based config, `/healthz` endpoint, graceful shutdown, structured logs.
- **Check:** `docker compose up` on a clean machine serves the site over HTTPS; test through a TURN relay by forcing `iceTransportPolicy: "relay"`.

### Phase 8 — Final QA and docs
- Run the complete test matrix (Section 11), fix every failure, write README (setup, env vars, deploy, architecture diagram) and `docs/TESTING.md` with results.

---

## 11. Testing and Bug-Hunting Plan (mandatory)

### 11.1 Automated tests
- **Unit (Vitest):** protocol frame encode/decode, sanitizer, room-code generator (no ambiguous chars, uniqueness), TURN credential HMAC, rate limiter, throttled progress, backpressure logic with a fake channel.
- **Integration:** signaling server with real WebSocket clients (join, full room, expiry, malformed input, reconnect).
- **E2E (Playwright, Chromium + Firefox + WebKit):** two browser contexts in one test, transfer real files and compare SHA-256.

### 11.2 Functional scenarios (all must pass)
1. Normal transfer (small, medium, 2 GB+ file).
2. Empty (0-byte) file, file with unicode / very long / weird name, many small files (1,000 × 10 KB).
3. Decline, cancel by sender, cancel by receiver, close tab mid-transfer, peer reconnects.
4. Signaling server restarts during an active transfer (transfer must continue).
5. Wrong code, expired room, third person trying to join a full room.
6. Network throttling: slow 3G, high latency (300 ms), 5% packet loss — transfer still completes correctly.
7. Forced TURN relay path completes correctly.
8. Both peers behind different NATs (test with coturn in docker network).
9. Two transfers in both directions in the same room.
10. Browser back/refresh behavior is sensible (clear message, no crashes).

### 11.3 Security tests
- Oversized and malformed signaling messages are rejected and the socket closed.
- Rate limit triggers on brute-force room joins.
- File name `../../evil.exe`, `<img onerror=...>`, RTL override characters render safely and save safely.
- CSP produces zero violations in console during a full flow.
- TURN credentials expire; expired credentials are rejected; relay to private IPs denied.
- No file names or contents appear in server logs (grep logs after tests).
- `npm audit` has no high/critical issues.

### 11.4 Performance and lag tests
- Chrome DevTools / Playwright tracing: assert **no long tasks > 50 ms** on the main thread during a 1 GB transfer.
- Memory: receiver heap stays flat (< 200 MB) during a 2 GB transfer; no leaks after 20 consecutive transfers (take heap snapshots).
- Record throughput (MB/s) on localhost, same-LAN, and via TURN; save to `docs/TESTING.md`.
- Lighthouse CI with the budgets in Section 9; fail the build if below target.
- Load test the signaling server (k6 or a Node script): 1,000 concurrent rooms, report p95 latency and RAM.

### 11.5 Bug-hunting checklist (run before declaring done)
- No unhandled promise rejections, no `console.error` during normal flows.
- Every event listener, timer, `RTCPeerConnection`, data channel, worker and stream is closed or cleaned up on leave/cancel/unmount.
- No state updates after unmount; no duplicate listeners after reconnect.
- Progress never exceeds 100% or goes backwards; speed/ETA handle zero and division by zero.
- Works with browser tab in background for at least 30 s on desktop; mobile limits documented in the UI.
- Test in at least: Chrome, Firefox, Safari (desktop), Chrome Android, Safari iOS. Document any unsupported API and the fallback used.

---

## 12. Acceptance Criteria (Definition of Done)

- [ ] All phases complete, all checks green in CI.
- [ ] Two devices on different networks can transfer a 1 GB file correctly (direct or via TURN) and the hash matches.
- [ ] Two devices on the same Wi-Fi reach the measured LAN throughput targets.
- [ ] Lighthouse mobile scores ≥ 95 for performance, accessibility, best practices.
- [ ] Zero long tasks and zero UI jank during transfers; memory stays flat.
- [ ] Zero CSP violations, zero console errors in the main flow.
- [ ] No file data or file names stored or logged on the server.
- [ ] `docker compose up` deploys the full stack with HTTPS.
- [ ] README, `docs/SECURITY.md`, `docs/TESTING.md`, `docs/DECISIONS.md` are written and accurate, with real measured numbers (no invented figures).

---

## 13. Environment Variables

```
# signaling
PORT=8080
ALLOWED_ORIGINS=https://yourdomain.com
TURN_URLS=turn:turn.yourdomain.com:3478,turns:turn.yourdomain.com:5349
TURN_SECRET=<long random string, same as coturn static-auth-secret>
TURN_CREDENTIAL_TTL_SECONDS=3600
ROOM_IDLE_TTL_SECONDS=600
MAX_CONNECTIONS_PER_IP=20

# web (build time)
VITE_SIGNALING_URL=wss://yourdomain.com/ws
```

Never commit secrets. Provide `.env.example` only.

---

## 14. Final Report Codex Must Produce

When finished, output a summary containing: what was built, how to run it locally, how to deploy it, the test results table (pass/fail per scenario in Section 11), the measured performance numbers, known limitations (for example iOS background behavior), and a list of any decisions that deviated from this plan with the reason.
