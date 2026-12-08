# DirectDrop

DirectDrop sends files between browser tabs using encrypted WebRTC data channels. Select one or several files, pair using a room link, QR code, room code, or nearby invitation, and send. The receiver approves each file before it starts. Rooms hold two devices and can transfer in both directions. Each send can include multiple files totaling up to 512 MB (512,000,000 bytes).

## Run locally

Use Node.js 20.19 or newer.

```sh
npm ci
npm run dev
```

Open **http://localhost:5173** in two browser windows or profiles. Select files in one window, click **Create share link**, and open the link in the other. Compare the verification codes, then click **Send** and **Accept**. Files could be photos, documents, archives, or any other format your operating system lets you select.

Localhost is a secure browser context. To test from another physical device, serve the site from an HTTPS hostname trusted by both devices.

## Deploy on Render Free

1. Push the project, including [`render.yaml`](render.yaml), to your GitHub repository.
2. In Render, select **New → Blueprint** and connect that repository. Review the proposed resources and confirm the single `directdrop` web service uses the **Free** plan.
3. Apply the Blueprint. Once the service is live, open the assigned `onrender.com` URL and try a transfer in two browser profiles or on two devices.

The Blueprint builds both workspaces, runs the same-origin website and WebSocket backend through `npm start`, and checks `/healthz`. It uses Render's built-in public URL for WebSocket and browser security settings. The app uses direct transfers in this deployment. Try another network if the devices cannot connect directly.

The free service can take about a minute to start after idling. Room state is temporary. Leave billing details unset if you want Render to suspend the service at its free bandwidth allowance. [Render Free limits](https://render.com/docs/free).

### Preview the Render build locally

```sh
VITE_DEPLOY_TARGET=render npm run build
RENDER=true RENDER_EXTERNAL_URL=http://localhost:4190 PORT=4190 npm start
```

Open `http://localhost:4190`. Same-network discovery on Render uses a client IP supplied by its public edge. A local preview without that header can still pair via code, link, or QR.

## Deploy with Docker Compose and TURN

The Compose stack targets Linux. Point the web and TURN DNS names at a public host. Allow inbound TCP 80 and 443, UDP 443 for HTTP/3, TCP and UDP 3478 for TURN, and UDP 49160–49259 for relay traffic. Caddy obtains and renews the site's HTTPS certificate.

```sh
cp deploy/.env.example deploy/.env
openssl rand -hex 32
# Set the domains, ACME contact, public IP, and generated TURN_SECRET in deploy/.env.
docker compose --env-file deploy/.env -f deploy/docker-compose.yml up -d --build
```

Verify the HTTPS site and `/healthz`. To test relay operation, set `VITE_ICE_TRANSPORT_POLICY=relay` in `deploy/.env`, rebuild the web service, and confirm **Relayed (slower)** on both devices. The included configuration uses TURN over UDP and TCP. WebRTC still encrypts the relayed payload. If a network requires TLS for the relay itself, provision a TURN certificate, enable coturn's TLS listener, and add its `turns:` URL.

## Configuration

| Variable                      | Purpose                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| `PORT`                        | Internal signaling port. Defaults to 8080.                                                               |
| `ALLOWED_ORIGINS`             | Comma-separated origins allowed to connect to signaling.                                                 |
| `ROOM_IDLE_TTL_SECONDS`       | Lifetime of an unpaired room. Defaults to ten minutes.                                                   |
| `MAX_CONNECTIONS_PER_IP`      | Concurrent WebSocket limit per source IP.                                                                |
| `ROOM_ACTIONS_PER_MINUTE`     | Room creation and nearby activity limit per IP.                                                          |
| `TRUST_PROXY`                 | Set to `1` only when the signaling server is private and the reverse proxy overwrites `X-DirectDrop-IP`. |
| `STUN_URLS`                   | Comma-separated STUN addresses.                                                                          |
| `TURN_URLS`, `TURN_SECRET`    | TURN addresses and shared coturn authentication secret.                                                  |
| `TURN_CREDENTIAL_TTL_SECONDS` | TURN credential issuance lifetime. Defaults to one hour.                                                 |
| `VITE_SIGNALING_URL`          | Optional web build-time endpoint. By default uses same-origin `/ws`.                                     |
| `VITE_ICE_TRANSPORT_POLICY`   | Build-time transport policy. Default `all`, with `relay` for validation.                                 |

## Transfer and storage

```mermaid
flowchart LR
  A[Sender browser] <-->|WSS pairing and ICE| S[Signaling server]
  B[Receiver browser] <-->|WSS pairing and ICE| S
  A <-->|WebRTC control and file data| B
  A -.->|Encrypted relay when needed| T[coturn]
  T -.-> B
  B --> D[Receiver storage]
```

Use **Choose save location** on compatible browsers for a native disk writer. The default **Accept** action saves small files as downloads and streams files over 64 MiB through a same-origin service worker when available. Browsers may fall back to origin-private disk storage for a large download, subject to the browser's quota. Keep both pages open and the receiving device awake. Mobile operating systems can pause tabs when the screen locks or the user switches apps.

See [Security](docs/SECURITY.md), [Testing](docs/TESTING.md), and [Decisions](docs/DECISIONS.md) for implementation details and measured results.
