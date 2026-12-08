import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import WebSocket from "ws";

const count = 1000;
const origin = "http://localhost:4173";
const port = process.env.LOAD_PORT ?? "8180";
const server = spawn(process.execPath, ["apps/signaling/dist/server.js"], {
  env: {
    ...process.env,
    PORT: port,
    ALLOWED_ORIGINS: origin,
    MAX_CONNECTIONS_PER_IP: "1200",
    ROOM_ACTIONS_PER_MINUTE: "1200",
    STUN_URLS: "",
  },
  stdio: ["ignore", "pipe", "inherit"],
});
const sockets: WebSocket[] = [];
let buildError: unknown;
try {
  await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(() => {
      throw new Error(
        "Build the signaling server before running the load test.",
      );
    }),
  ]);
  const latencies: number[] = [];
  async function openRoom() {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin });
    sockets.push(socket);
    await once(socket, "open");
    socket.send('{"type":"create_room"}');
    const [raw] = await once(socket, "message");
    const response = JSON.parse(String(raw));
    if (response.type !== "room_created")
      throw new Error(
        `Room creation returned ${response.code ?? response.type}`,
      );
  }
  for (let index = 0; index < count; index += 25) {
    await Promise.all(Array.from({ length: 25 }, openRoom));
  }
  for (let index = 0; index < count; index += 25) {
    await Promise.all(
      sockets.slice(index, index + 25).map(async (socket) => {
        const start = performance.now();
        socket.send('{"type":"ping"}');
        await once(socket, "message");
        latencies.push(performance.now() - start);
      }),
    );
  }
  latencies.sort((a, b) => a - b);
  const stats = await readFile(`/proc/${server.pid}/status`, "utf8");
  const rssKiB = Number(stats.match(/^VmRSS:\s+(\d+)/m)?.[1]);
  const p95 = latencies[Math.ceil(latencies.length * 0.95) - 1];
  console.log(
    JSON.stringify({
      rooms: count,
      p95Ms: Number(p95.toFixed(2)),
      rssMiB: Number((rssKiB / 1024).toFixed(1)),
    }),
  );
  if (!Number.isFinite(rssKiB) || p95 >= 50 || rssKiB >= 150 * 1024)
    process.exitCode = 1;
} catch (error) {
  buildError = error;
} finally {
  for (const socket of sockets) socket.terminate();
  server.kill();
}
if (buildError) throw buildError;
