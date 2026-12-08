import { expect, test } from "@playwright/test";

test("compare WebRTC frame sizes and buffer thresholds", async ({
  page,
  browserName,
}) => {
  test.skip(
    !process.env.DIRECTDROP_CHUNK_BENCH || browserName !== "chromium",
    "Opt-in Chromium transport benchmark.",
  );
  await page.goto("/");
  const results = await page.evaluate(async () => {
    const left = new RTCPeerConnection({ iceServers: [] });
    const right = new RTCPeerConnection({ iceServers: [] });
    const pendingLeft: RTCIceCandidate[] = [];
    const pendingRight: RTCIceCandidate[] = [];
    left.onicecandidate = ({ candidate }) => {
      if (candidate) {
        if (right.remoteDescription) void right.addIceCandidate(candidate);
        else pendingRight.push(candidate);
      }
    };
    right.onicecandidate = ({ candidate }) => {
      if (candidate) {
        if (left.remoteDescription) void left.addIceCandidate(candidate);
        else pendingLeft.push(candidate);
      }
    };
    const channel = left.createDataChannel("benchmark");
    const incoming = new Promise<RTCDataChannel>((resolve) => {
      right.ondatachannel = ({ channel }) => resolve(channel);
    });
    const opened = new Promise<void>((resolve) => {
      channel.onopen = () => resolve();
    });
    try {
      await left.setLocalDescription(await left.createOffer());
      await right.setRemoteDescription(left.localDescription!);
      for (const candidate of pendingRight)
        await right.addIceCandidate(candidate);
      await right.setLocalDescription(await right.createAnswer());
      await left.setRemoteDescription(right.localDescription!);
      for (const candidate of pendingLeft)
        await left.addIceCandidate(candidate);
      const [receiver] = await Promise.all([incoming, opened]);
      receiver.binaryType = "arraybuffer";
      const sendBytes = 32 * 1024 ** 2;
      const samples: { chunkKiB: number; highMiB: number; MBps: number }[] = [];
      for (const chunkKiB of [16, 32, 64, 128]) {
        if (chunkKiB * 1024 > (left.sctp?.maxMessageSize || 65536)) continue;
        const bytes = new Uint8Array(chunkKiB * 1024);
        for (const highMiB of [1, 4]) {
          channel.bufferedAmountLowThreshold =
            highMiB === 1 ? 256 * 1024 : 1024 * 1024;
          const end = new Promise<void>((resolve) => {
            let received = 0;
            receiver.onmessage = ({ data }) => {
              received += (data as ArrayBuffer).byteLength;
              if (received >= sendBytes) resolve();
            };
          });
          const start = performance.now();
          for (let sent = 0; sent < sendBytes; sent += bytes.byteLength) {
            if (channel.bufferedAmount > highMiB * 1024 ** 2) {
              await new Promise<void>((resolve) =>
                channel.addEventListener("bufferedamountlow", () => resolve(), {
                  once: true,
                }),
              );
            }
            channel.send(bytes);
          }
          await end;
          samples.push({
            chunkKiB,
            highMiB,
            MBps: Number(
              (sendBytes / (performance.now() - start) / 1000).toFixed(1),
            ),
          });
        }
      }
      return samples;
    } finally {
      left.close();
      right.close();
    }
  });
  expect(results.length).toBeGreaterThanOrEqual(6);
  console.log(JSON.stringify(results));
});
