# Security and privacy

DirectDrop expects untrusted room inputs and peers. The signaling service validates each message, limits incoming payloads to 16 KiB, limits connections and requests, and restricts upgrades to configured web origins. Room codes use 50 bits of cryptographic randomness, expire after ten minutes when unpaired, and allow two devices. Room membership, nearby discovery, and reconnect tokens live in server memory. Nearby discovery is opt-in and uses public IP grouping, so shared networks can show devices belonging to different people.

Signaling relays session descriptions and ICE candidates. File names, sizes and bytes are exchanged over WebRTC's encrypted data channels. TURN forwards encrypted packets when a direct path is unavailable. The server logs service lifecycle events without peer IPs, room codes, or file metadata. Direct WebRTC connections can reveal network addresses to the other peer during ICE.

A malicious signaling intermediary capable of substituting WebRTC descriptions could try to establish separate encrypted connections. To detect this, compare the six-digit verification code on both devices using a trusted channel. It is derived from the SHA-256 hash of the ordered DTLS fingerprints. A short code supports manual comparison while carrying a finite collision probability. Share room links privately. A person holding the code can occupy the other room slot.

Every file requires receiver approval. The receiver constrains sequence numbers, sizes, and unacknowledged frames, sanitizes names, treats MIME types as untrusted, and verifies SHA-256 before completing the download. Peer-provided bytes can still contain malicious content. Native writes use a writable stream with abort on error, while service-worker downloads abort the response. The browser manages how interrupted downloads are shown. The SHA-256 check verifies transport integrity against the hash sent by the peer.

Caddy terminates HTTPS and WSS, enforces HSTS and CSP, and applies referrer, MIME, framing, opener, and permissions policies. Narrow CSP exceptions allow first-party Wasm hashing and local QR image data. The upload-free download endpoint is fulfilled in a service worker using a one-use random identifier. Unhandled download paths return 404 on the production server.

TURN credentials expire after one hour by default. The coturn configuration denies private, loopback, link-local, and multicast peer ranges and caps allocations and bandwidth. Keep the shared secret outside version control. Allow signaling ingress only through the private Caddy service so browsers cannot supply the trusted proxy header directly.

The app uses local storage for theme preference and tab session storage for the current room’s reconnect token. The token lets the same browser tab reclaim its slot after a reload. It requires no accounts, cookies, or analytics.
