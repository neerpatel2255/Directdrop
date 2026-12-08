# Decisions

- File selection comes first on Send. A single share link pairs the devices for the entire batch. Each file still requires receiver approval, and declining one advances the queue.
- Link, code, and QR all identify the same two-person room. Nearby discovery is opt-in and groups connections by public IP. The receiver approves the invitation before joining.
- A 32-letter, case-insensitive alphabet gives exactly 50 bits of entropy in ten characters. Codes are displayed in groups of 3–3–4.
- Transfers use a reliable ordered control channel and a separate reliable ordered data channel. The receiver grants additional credit after it writes data, so backpressure spans the browser and the storage sink.
- A file can be sent in each direction simultaneously. Files in each direction are serialized.
- The interface uses a quiet utility layout with a large file drop area and a visible three-step guide. The layout is based on the supplied brief. Visual choices were delegated by the build request.
- The normal download action uses a bounded Blob for files up to 64 MiB and a streaming download for larger files. The native Save As file picker is explicit so accepting a small file can start right away. Origin-private disk is a fallback when a large download cannot be streamed directly.
- Deploy with Caddy-managed HTTPS and TURN over UDP/TCP. TURN-over-TLS is an optional host configuration using a separate certificate and a `turns:` address.
- WebRTC frames reserve eight bytes inside the 64 KiB message limit for browser interoperability. The sender reads and frames data in the same worker that computes SHA-256. Native data-channel buffering and the receiver's credit window both bound in-flight data.

- A reloaded tab can reclaim its in-memory room membership using its tab-scoped token. It establishes a fresh peer connection after reload. Reconnecting signaling on a still-open page preserves an active WebRTC transfer.

## Local data-channel sizing

A Chromium transport-only benchmark sent 32 MiB through a local WebRTC connection per sample. It reused a payload and omitted hashing, file access, and receiver storage.

| Frame size | 1 MiB high-water mark | 4 MiB high-water mark |
| ---------- | --------------------- | --------------------- |
| 16 KiB     | 65.0 MB/s             | 53.7 MB/s             |
| 32 KiB     | 68.7 MB/s             | 66.9 MB/s             |
| 64 KiB     | 66.3 MB/s             | 73.8 MB/s             |
| 128 KiB    | 77.0 MB/s             | 99.1 MB/s             |

The app keeps the plan's 64 KiB interoperability cap and 4 MiB high-water mark. The benchmark does not establish a cross-browser advantage for larger frames or parallel channels.
