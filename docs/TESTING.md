# Verification

Measurements below are from local testing on 8 December 2026. Browser tests use independent contexts. The WebKit result covers Playwright WebKit on Linux. Physical Safari and mobile devices require their own checks.

## Render Free release checks

The production build was served locally with Render's environment settings. The single Node process returned a healthy response, served the React app and download worker, and paired browsers over the same-origin WebSocket. The Blueprint parses as one Free web service. Public deployment still needs a check on the assigned Render URL.

Chromium verified the 512 MB combined limit across separate file selections. It rejected a 512,000,001-byte file and accepted the exact boundary. An exact 512,000,000-byte file streamed to disk with a matching SHA-256 hash in approximately 10 seconds on localhost. This limit is measured in decimal megabytes.

## Run the checks

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install --with-deps chromium firefox webkit
npm run test:e2e
npm run test:load
npm audit --audit-level=high
```

To check a deployed instance, set `DIRECTDROP_TEST_URL` to its HTTPS origin. For the forced relay check, build with `VITE_ICE_TRANSPORT_POLICY=relay` and run the multi-file smoke test with `DIRECTDROP_EXPECT_RELAY=1`.

```sh
npm run test:e2e -- --project=chromium -g streamed
DIRECTDROP_LARGE_ALL_BROWSERS=1 DIRECTDROP_BENCHMARK_MIB=128 npm run test:e2e -- -g streamed
DIRECTDROP_CHUNK_BENCH=1 npm run test:e2e -- --project=chromium -g frame
DIRECTDROP_MANY_FILES=1 npm run test:e2e -- --project=chromium -g '1,000-file'
```

The current release caps a send at 512 MB. The multi-gigabyte measurements below are historical results from before this limit. Point `TMPDIR` at a disk with room for the browser download when testing the current boundary.

The workspace also installed cleanly from the lockfile on Node.js 20.20.2. ESLint, TypeScript, all 15 Vitest checks, and the production builds passed in that clean copy.

## Functional and security checks

| Scenario                                                                         | Result                                                                                                                                                                                  |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 KiB Unicode filename, empty file, and 10 MiB file in a single batch            | Passed in Chromium, Firefox, and WebKit. Saved SHA-256 hashes match.                                                                                                                    |
| 500 MiB streamed download                                                        | Passed in Chromium with a matching SHA-256 hash.                                                                                                                                        |
| 1,000 files of 10 KiB each                                                       | Passed in Chromium. The test accepted each offer, captured the verified browser download Blobs, and matched all 1,000 SHA-256 hashes independently.                                     |
| 5 GiB streamed download                                                          | Passed in Chromium with a matching SHA-256 hash.                                                                                                                                        |
| 2 GiB streamed download with a signaling restart                                 | Passed in Chromium. The existing WebRTC transfer continued and the saved SHA-256 matched.                                                                                               |
| 128 MiB streamed downloads                                                       | Passed in Firefox and WebKit with matching SHA-256 hashes.                                                                                                                              |
| Decline one file and continue the queue                                          | Passed in all three browser engines.                                                                                                                                                    |
| Cancel from each side during transfer                                            | Passed in all three browser engines.                                                                                                                                                    |
| Simultaneous transfers in opposite directions                                    | Passed in all three browser engines.                                                                                                                                                    |
| Nearby discovery and invitation consent                                          | Passed in all three browser engines on localhost.                                                                                                                                       |
| Room code entry, QR display, link join, verification codes, and leave            | Passed in browser tests.                                                                                                                                                                |
| Unknown, expired, and full rooms                                                 | Passed with real WebSocket clients.                                                                                                                                                     |
| Signaling socket loss and room resume                                            | Passed with real WebSocket clients.                                                                                                                                                     |
| Malformed, oversized, and rate-limited signaling                                 | Passed with real WebSocket clients.                                                                                                                                                     |
| Filename sanitization                                                            | Passed unit checks for path components, reserved names, Unicode, bidi controls, and maximum length.                                                                                     |
| TURN credential generation and expiration field                                  | Passed unit checks against coturn's HMAC format.                                                                                                                                        |
| Expired TURN credentials and loopback destination                                | Passed against localhost coturn. Expired credentials failed allocation. A valid credential received a 403 when binding a channel to a loopback address denied by the production config. |
| Forced TURN                                                                      | Passed with both peers using a localhost coturn fixture. Both showed the relay badge and the three saved file hashes matched. The fixture allowed only test-local loopback relay.       |
| HTTPS/WSS and CSP                                                                | Passed a full Chromium multi-file flow through local Caddy HTTPS/WSS without browser console errors. Caddy served security headers and the health route.                                |
| Signaling file privacy                                                           | Validated the signaling message schema and structured log fields, which carry no file metadata.                                                                                         |
| Dependencies                                                                     | `npm audit` reported zero vulnerabilities after resolving advisories in the development toolchain and Zod.                                                                              |
| Phone-width layout, keyboard theme toggle, multi-file queue, and approval dialog | Passed browser automation and visual review.                                                                                                                                            |
| Compose deployment                                                               | Compose configuration and the Caddyfile validated. A Docker daemon was unavailable for a full Compose launch.                                                                           |

## Performance

| Measurement                     | Observed result                                                                                                                                             |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lighthouse mobile               | Performance 100, accessibility 100, best practices 96.                                                                                                      |
| Fast-4G first contentful paint  | 356 ms in Lighthouse simulation.                                                                                                                            |
| Initial production JavaScript   | About 90 KB gzip. QR and hashing assets load separately.                                                                                                    |
| 1,000 concurrent rooms          | 1.28 ms p95 WebSocket ping round trip and 82.2 MiB process RSS in the clean Node.js 20 run.                                                                 |
| 500 MiB Chromium transfer       | 47.6 MB/s over localhost with zero receiver long tasks over 50 ms.                                                                                          |
| 2 GiB Chromium transfer         | 33.1 seconds, 64.9 MB/s, and 70 ms from Accept to the first received data frame. Zero receiver long tasks over 50 ms.                                       |
| 2 GiB receiver memory           | 69.5 MiB peak sampled JavaScript heap plus backing storage. This sample excludes other renderer and operating system memory.                                |
| 5 GiB Chromium transfer         | 87.0 seconds, 61.7 MB/s, 52 ms to first received data, zero receiver long tasks over 50 ms, and 69.1 MiB peak sampled JavaScript heap plus backing storage. |
| 128 MiB cross-browser downloads | Firefox 21.3 MB/s and WebKit 39.5 MB/s over localhost.                                                                                                      |

## Verification still needed on deployment hardware

- Repeat representative flows on physical Android and iPhone. Check screen lock, backgrounding, and Safari download behavior on the deployed origin.
- Measure same-Wi-Fi speed and uptime, test two devices on different networks, and exercise packet loss, latency, and separate NATs.
- Validate public TURN TLS if configured and repeat the credential and address filtering checks from the deployed network.
- Start the full Compose stack on its public host and confirm certificate issuance, proxy isolation, and relay reachability.
- Measure renderer RSS and frame pacing over sustained transfers, and check retained memory after 20 consecutive transfers. The local memory sample is limited to Chrome's JavaScript and backing storage metrics.
