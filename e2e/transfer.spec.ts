import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";

const connected = (page: Page) => page.getByText("Connected", { exact: true });
const fileInput = (page: Page) => page.getByTestId("file-input");
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Incoming file" });

async function connect(
  browser: Browser,
  initializeReceiver?: (page: Page) => Promise<unknown>,
) {
  const sender = await browser.newPage({
    baseURL: process.env.DIRECTDROP_TEST_URL ?? "http://localhost:4173",
    ignoreHTTPSErrors: process.env.DIRECTDROP_IGNORE_TLS === "1",
  });
  const receiver = await browser.newPage({
    baseURL: process.env.DIRECTDROP_TEST_URL ?? "http://localhost:4173",
    ignoreHTTPSErrors: process.env.DIRECTDROP_IGNORE_TLS === "1",
  });
  await sender.goto("/");
  await sender.getByRole("button", { name: "Create a link" }).click();
  const link = await sender
    .getByRole("textbox", { name: "Share link" })
    .inputValue();
  expect(link).toMatch(/\/r\/[A-Z2-9-]+$/);
  await initializeReceiver?.(receiver);
  await receiver.goto(link);
  await expect(connected(sender)).toBeVisible({ timeout: 25_000 });
  await expect(connected(receiver)).toBeVisible({ timeout: 25_000 });
  if (process.env.DIRECTDROP_EXPECT_RELAY) {
    await expect(sender.getByText("Relayed (slower)")).toBeVisible();
    await expect(receiver.getByText("Relayed (slower)")).toBeVisible();
  }
  return {
    sender,
    receiver,
    close: () => Promise.all([sender.close(), receiver.close()]),
  };
}

async function hashFile(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

test("multiple selected files require individual approval and save with matching hashes", async ({
  browser,
}) => {
  const { sender, receiver, close } = await connect(browser);
  const errors: string[] = [];
  for (const page of [sender, receiver]) {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
  }
  try {
    const fixtures = [
      {
        name: "旅程-🗂️.bin",
        mimeType: "application/octet-stream",
        buffer: Buffer.alloc(1024, 41),
      },
      { name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) },
      {
        name: "archive.dat",
        mimeType: "application/octet-stream",
        buffer: Buffer.alloc(10 * 1024 ** 2, 199),
      },
    ];
    await fileInput(sender).setInputFiles(fixtures);
    await sender.getByRole("button", { name: "Send 3 files" }).click();
    for (const file of fixtures) {
      await expect(dialog(receiver).getByText(file.name)).toBeVisible();
      await expect(
        sender.getByText("Waiting for approval", { exact: true }),
      ).toBeVisible();
      const downloadEvent = receiver.waitForEvent("download");
      await dialog(receiver)
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      const download = await downloadEvent;
      expect(download.suggestedFilename()).toBe(file.name);
      expect(await hashFile((await download.path())!)).toBe(
        createHash("sha256").update(file.buffer).digest("hex"),
      );
      expect(await download.failure()).toBeNull();
    }
    await expect(sender.getByText("Verified", { exact: true })).toHaveCount(3);
    await expect(receiver.getByText("Verified", { exact: true })).toHaveCount(
      3,
    );
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("decline advances the queue and a later file still transfers", async ({
  browser,
}) => {
  const { sender, receiver, close } = await connect(browser);
  try {
    await fileInput(sender).setInputFiles([
      { name: "skip.txt", mimeType: "text/plain", buffer: Buffer.from("skip") },
      { name: "keep.txt", mimeType: "text/plain", buffer: Buffer.from("keep") },
    ]);
    await sender.getByRole("button", { name: "Send 2 files" }).click();
    await expect(dialog(receiver).getByText("skip.txt")).toBeVisible();
    await dialog(receiver).getByRole("button", { name: "Decline" }).click();
    await expect(sender.getByText("Declined", { exact: true })).toBeVisible();
    await expect(dialog(receiver).getByText("keep.txt")).toBeVisible();
    const download = receiver.waitForEvent("download");
    await dialog(receiver)
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    expect((await download).suggestedFilename()).toBe("keep.txt");
    await expect(sender.getByText("Verified", { exact: true })).toBeVisible();
  } finally {
    await close();
  }
});

test("two transfers can run in opposite directions", async ({ browser }) => {
  const { sender, receiver, close } = await connect(browser);
  try {
    const first = {
      name: "outgoing.txt",
      buffer: Buffer.from("outbound"),
      mimeType: "text/plain",
    };
    const second = {
      name: "incoming.txt",
      buffer: Buffer.from("inbound"),
      mimeType: "text/plain",
    };
    await Promise.all([
      fileInput(sender).setInputFiles(first),
      fileInput(receiver).setInputFiles(second),
    ]);
    // Queue both on the same browser turn so both offers can coexist.
    await Promise.all([
      sender
        .getByRole("button", { name: "Send file", exact: true })
        .evaluate((button: HTMLButtonElement) => button.click()),
      receiver
        .getByRole("button", { name: "Send file", exact: true })
        .evaluate((button: HTMLButtonElement) => button.click()),
    ]);
    const downloads = [
      sender.waitForEvent("download"),
      receiver.waitForEvent("download"),
    ];
    await Promise.all([
      dialog(sender)
        .getByRole("button", { name: "Accept", exact: true })
        .click(),
      dialog(receiver)
        .getByRole("button", { name: "Accept", exact: true })
        .click(),
    ]);
    expect(
      (await Promise.all(downloads)).map((download) =>
        download.suggestedFilename(),
      ),
    ).toEqual([second.name, first.name]);
    await expect(sender.getByText("Verified", { exact: true })).toHaveCount(2);
    await expect(receiver.getByText("Verified", { exact: true })).toHaveCount(
      2,
    );
  } finally {
    await close();
  }
});

for (const direction of ["sender", "receiver"] as const) {
  test(`the ${direction} can cancel during a file transfer`, async ({
    browser,
  }) => {
    const { sender, receiver, close } = await connect(browser);
    try {
      await fileInput(sender).setInputFiles({
        name: "cancel.dat",
        mimeType: "application/octet-stream",
        buffer: Buffer.alloc(40 * 1024 ** 2, 201),
      });
      await sender
        .getByRole("button", { name: "Send file", exact: true })
        .click();
      await dialog(receiver)
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      if (direction === "sender")
        await expect(
          sender.getByText("Sending", { exact: true }),
        ).toBeVisible();
      const cancelPage = direction === "sender" ? sender : receiver;
      await cancelPage
        .getByRole("button", { name: "Cancel cancel.dat" })
        .evaluate((button: HTMLButtonElement) => button.click());
      await expect(sender.getByText("Canceled", { exact: true })).toBeVisible();
      await expect(
        receiver.getByText("Canceled", { exact: true }),
      ).toBeVisible();
    } finally {
      await close();
    }
  });
}

test("nearby discovery pairs after invitation approval and shares a file", async ({
  browser,
}) => {
  const sender = await browser.newPage({
    baseURL: process.env.DIRECTDROP_TEST_URL ?? "http://localhost:4173",
    ignoreHTTPSErrors: process.env.DIRECTDROP_IGNORE_TLS === "1",
  });
  const receiver = await browser.newPage({
    baseURL: process.env.DIRECTDROP_TEST_URL ?? "http://localhost:4173",
    ignoreHTTPSErrors: process.env.DIRECTDROP_IGNORE_TLS === "1",
  });
  try {
    await Promise.all([sender.goto("/"), receiver.goto("/")]);
    await Promise.all([
      sender.getByRole("button", { name: "Find devices" }).click(),
      receiver.getByRole("button", { name: "Find devices" }).click(),
    ]);
    await sender.locator(".nearby-results li button").click();
    await receiver.getByRole("button", { name: "Accept invitation" }).click();
    await expect(connected(sender)).toBeVisible();
    await expect(connected(receiver)).toBeVisible();
    await fileInput(sender).setInputFiles({
      name: "nearby.txt",
      buffer: Buffer.from("nearby"),
      mimeType: "text/plain",
    });
    await sender
      .getByRole("button", { name: "Send file", exact: true })
      .click();
    const event = receiver.waitForEvent("download");
    await dialog(receiver)
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    expect((await event).suggestedFilename()).toBe("nearby.txt");
    await expect(sender.getByText("Verified", { exact: true })).toBeVisible();
  } finally {
    await Promise.all([sender.close(), receiver.close()]);
  }
});

const configuredMiB = process.env.DIRECTDROP_BENCHMARK_MIB;
const benchmarkBytes = configuredMiB
  ? Number(configuredMiB) * 1024 ** 2
  : 512_000_000;
const benchmarkLabel = configuredMiB ? `${configuredMiB} MiB` : "512 MB";

test(`streamed ${benchmarkLabel} download stays intact`, async ({
  browser,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium" && !process.env.DIRECTDROP_LARGE_ALL_BROWSERS,
    "Chromium measures large transfers by default. Other browsers are opt-in.",
  );
  test.setTimeout(240_000);
  const root = await mkdtemp(join(tmpdir(), "directdrop-fixture-"));
  const path = join(root, "streamed-file.dat");
  const bytes = benchmarkBytes;
  const fixture = await open(path, "w");
  await fixture.truncate(bytes);
  await fixture.write(
    Buffer.from("DirectDrop streaming fixture"),
    0,
    27,
    bytes - 32,
  );
  await fixture.close();
  const { sender, receiver, close } = await connect(browser, (page) =>
    page.addInitScript(() => {
      const stats = { longTasks: [] as number[], accepted: 0, firstChunk: 0 };
      Object.assign(window, { transferStats: stats });
      if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
        new PerformanceObserver((list) => {
          if (stats.accepted)
            for (const entry of list.getEntries())
              stats.longTasks.push(entry.duration);
        }).observe({ entryTypes: ["longtask"] });
      }
      document.addEventListener(
        "click",
        (event) => {
          if (
            event.target instanceof Element &&
            event.target.closest("button")?.textContent?.trim() === "Accept"
          )
            stats.accepted = performance.now();
        },
        { capture: true },
      );
      const descriptor = Object.getOwnPropertyDescriptor(
        RTCDataChannel.prototype,
        "onmessage",
      );
      const setHandler = descriptor?.set;
      if (descriptor && setHandler) {
        Object.defineProperty(RTCDataChannel.prototype, "onmessage", {
          ...descriptor,
          set(
            this: RTCDataChannel,
            handler: ((event: MessageEvent) => void) | null,
          ) {
            setHandler.call(
              this,
              handler &&
                ((event: MessageEvent) => {
                  if (this.label === "data" && !stats.firstChunk)
                    stats.firstChunk = performance.now();
                  handler.call(this, event);
                }),
            );
          },
        });
      }
    }),
  );
  const devtools =
    browserName === "chromium"
      ? await receiver.context().newCDPSession(receiver)
      : undefined;
  let heapPeak = 0;
  const sample = setInterval(() => {
    void devtools
      ?.send("Runtime.getHeapUsage")
      .then((heap) => {
        heapPeak = Math.max(
          heapPeak,
          heap.usedSize + (heap.backingStorageSize ?? 0),
        );
      })
      .catch(() => {});
  }, 100);
  try {
    await fileInput(sender).setInputFiles(path);
    await sender
      .getByRole("button", { name: "Send file", exact: true })
      .click();
    const downloadEvent = receiver.waitForEvent("download");
    await dialog(receiver)
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    const download = await downloadEvent;
    if (process.env.DIRECTDROP_RESTART_PID_FILE) {
      await expect(
        receiver.getByText("Receiving", { exact: true }),
      ).toBeVisible();
      const pid = Number(
        await readFile(process.env.DIRECTDROP_RESTART_PID_FILE, "utf8"),
      );
      process.kill(pid, "SIGTERM");
      await expect(
        receiver.getByText(/Pairing server (restarted|is reconnecting)/),
      ).toBeVisible();
    }
    const saved = (await download.path())!;
    expect(await download.failure()).toBeNull();
    const stats = await receiver.evaluate(() => {
      const { transferStats } = window as Window & {
        transferStats?: {
          longTasks: number[];
          accepted: number;
          firstChunk: number;
        };
      };
      if (!transferStats) throw new Error("Missing transfer timing data");
      return {
        ...transferStats,
        duration: performance.now() - transferStats.accepted,
      };
    });
    const originalHash = await hashFile(path);
    expect(await hashFile(saved)).toBe(originalHash);
    await expect(sender.getByText("Verified", { exact: true })).toBeVisible();
    console.log(
      JSON.stringify({
        sizeMiB: Number((bytes / 1024 ** 2).toFixed(2)),
        durationMs: Math.round(stats.duration),
        throughputMBps: Number((bytes / stats.duration / 1000).toFixed(1)),
        firstByteMs: stats.firstChunk
          ? Math.round(stats.firstChunk - stats.accepted)
          : null,
        longTasks: browserName === "chromium" ? stats.longTasks.length : null,
        receiverPeakJSAndBackingMiB: devtools
          ? Number((heapPeak / 1024 ** 2).toFixed(1))
          : null,
      }),
    );
  } finally {
    clearInterval(sample);
    await devtools?.detach().catch(() => {});
    await close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a 1,000-file batch verifies every item", async ({
  browser,
  browserName,
}) => {
  test.skip(
    !process.env.DIRECTDROP_MANY_FILES || browserName !== "chromium",
    "Opt-in large-queue test.",
  );
  test.setTimeout(360_000);
  const { sender, receiver, close } = await connect(browser);
  try {
    await receiver.evaluate(() => {
      const saved: Promise<[string, string]>[] = [];
      Object.assign(window, { savedFiles: saved });
      const pending = new Map<string, Blob>();
      const createUrl = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (source) => {
        const url = createUrl(source);
        if (source instanceof Blob) pending.set(url, source);
        return url;
      };
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        const blob = pending.get(this.href);
        if (!blob) {
          click.call(this);
          return;
        }
        pending.delete(this.href);
        const name = this.download;
        saved.push(
          blob
            .arrayBuffer()
            .then((bytes) => crypto.subtle.digest("SHA-256", bytes))
            .then((digest) => [
              name,
              Array.from(new Uint8Array(digest), (byte) =>
                byte.toString(16).padStart(2, "0"),
              ).join(""),
            ]),
        );
      };
      const approved = new WeakSet<HTMLButtonElement>();
      new MutationObserver(() => {
        const candidates = [
          ...document.querySelectorAll<HTMLButtonElement>(
            "dialog[open] button",
          ),
        ];
        const accept = candidates.find(
          (button) => button.textContent?.trim() === "Accept",
        );
        if (accept && !accept.disabled && !approved.has(accept)) {
          approved.add(accept);
          accept.click();
        }
      }).observe(document.body, {
        attributes: true,
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
    const items = Array.from({ length: 1000 }, (_, index) => ({
      name: `batch-${index}.dat`,
      mimeType: "application/octet-stream",
      buffer: Buffer.alloc(10 * 1024, index % 256),
    }));
    await fileInput(sender).setInputFiles(items);
    await sender
      .getByRole("button", { name: "Send 1000 files", exact: true })
      .click();
    await expect(sender.getByText("Verified", { exact: true })).toHaveCount(
      1000,
      { timeout: 320_000 },
    );
    const saved = await receiver.evaluate(async () => {
      const windowWithFiles = window as Window & {
        savedFiles?: Promise<[string, string]>[];
      };
      return Promise.all(windowWithFiles.savedFiles ?? []);
    });
    expect(saved).toEqual(
      items.map((item) => [
        item.name,
        createHash("sha256").update(item.buffer).digest("hex"),
      ]),
    );
  } finally {
    await close();
  }
});

test("reload rejoins a room and leaving it keeps the interface usable", async ({
  browser,
}) => {
  const { sender, receiver, close } = await connect(browser);
  try {
    await receiver.reload();
    await expect(connected(receiver)).toBeVisible({ timeout: 25_000 });
    await expect(connected(sender)).toBeVisible();
    await receiver.getByRole("button", { name: "Leave room" }).click();
    await expect(
      sender.getByText("Waiting for another device", { exact: true }),
    ).toBeVisible();
    await expect(
      receiver.getByRole("heading", { name: "Receive files directly." }),
    ).toBeVisible();
  } finally {
    await close();
  }
});

test("closing a tab during transfer reports the interruption", async ({
  browser,
}) => {
  const fixture = await mkdtemp(join(tmpdir(), "directdrop-close-"));
  const path = join(fixture, "interrupted-file.dat");
  const file = await open(path, "w");
  await file.truncate(48 * 1024 ** 2);
  await file.close();
  const { sender, receiver, close } = await connect(browser);
  try {
    await fileInput(sender).setInputFiles(path);
    await sender
      .getByRole("button", { name: "Send file", exact: true })
      .click();
    await dialog(receiver)
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    await expect(sender.getByText("Sending", { exact: true })).toBeVisible();
    await receiver.close({ runBeforeUnload: true });
    await expect(sender.getByText("Failed", { exact: true })).toBeVisible({
      timeout: 35_000,
    });
    await expect(sender.getByRole("alert")).toBeVisible();
  } finally {
    await close();
    await rm(fixture, { recursive: true, force: true });
  }
});
