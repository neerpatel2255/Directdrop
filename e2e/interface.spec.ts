import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

test("phone layout fits the viewport and supports theme switching", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Send files directly." }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Choose files" }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  const folder = process.env.DIRECTDROP_SCREENSHOTS;
  if (folder && browserName === "chromium") {
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: join(folder, "mobile.png"), fullPage: true });
  }
  await page.getByRole("button", { name: "Use dark theme" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Receive files" }).click();
  await expect(
    page.getByRole("textbox", { name: "Room code or link" }),
  ).toBeVisible();
  if (folder && browserName === "chromium")
    await page.screenshot({
      path: join(folder, "mobile-receive.png"),
      fullPage: true,
    });
  await page
    .getByRole("textbox", { name: "Room code or link" })
    .fill("incorrect");
  await page.getByRole("button", { name: "Join room" }).click();
  await expect(page.getByRole("alert")).toContainText("10-character room code");
});

test("room link and QR stay available while waiting for a device", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const folder = process.env.DIRECTDROP_SCREENSHOTS;
  if (folder && browserName === "chromium") {
    await mkdir(folder, { recursive: true });
    await page.screenshot({
      path: join(folder, "desktop.png"),
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: "Create a link" }).click();
  await expect(
    page.getByText("Waiting for another device", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Show QR code" }).click();
  await expect(
    page.getByRole("img", { name: "Scan to open this transfer room" }),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Share link" })).toHaveValue(
    /\/r\/[A-Z2-9-]+$/,
  );
  if (folder && browserName === "chromium")
    await page.screenshot({ path: join(folder, "room.png"), fullPage: true });
  await page.getByRole("button", { name: "Leave room" }).click();
  await expect(
    page.getByRole("button", { name: "Choose files" }),
  ).toBeVisible();
});

test("the mobile queue and receiver approval present the selected files", async ({
  page,
  browser,
  browserName,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const receiver = await context.newPage();
  const folder = process.env.DIRECTDROP_SCREENSHOTS;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.getByTestId("file-input").setInputFiles([
      {
        name: "Workshop notes.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.alloc(48_092),
      },
      {
        name: "Studio photos.zip",
        mimeType: "application/zip",
        buffer: Buffer.alloc(1_400_000),
      },
    ]);
    await expect(
      page.getByText("2 files · 1.4 MB", { exact: false }),
    ).toBeVisible();
    if (folder && browserName === "chromium")
      await page.screenshot({
        path: join(folder, "mobile-queue.png"),
        fullPage: true,
      });
    await page.getByRole("button", { name: "Create share link" }).click();
    await receiver.goto(
      await page.getByRole("textbox", { name: "Share link" }).inputValue(),
    );
    await expect(
      receiver.getByText("Connected", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Send 2 files" }).click();
    const offer = receiver.getByRole("dialog", { name: "Incoming file" });
    await expect(offer.getByText("Workshop notes.pdf")).toBeVisible();
    await expect(offer.getByText("48.1 KB")).toBeVisible();
    await expect(offer.getByText(/verification code/)).toBeVisible();
    await expect(
      offer.getByRole("button", { name: "Accept", exact: true }),
    ).toBeEnabled();
    if (folder && browserName === "chromium")
      await receiver.screenshot({
        path: join(folder, "mobile-offer.png"),
        fullPage: true,
      });
  } finally {
    await context.close();
  }
});

test("enforces a 512 MB combined limit across separate selections", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "The cap is browser-independent.");
  const folder = await mkdtemp(join(tmpdir(), "directdrop-batch-"));
  const first = join(folder, "first.dat");
  const second = join(folder, "second.dat");
  const extra = join(folder, "extra.dat");
  const oversized = join(folder, "oversized.dat");
  try {
    for (const [path, size] of [
      [first, 300_000_000],
      [second, 212_000_000],
      [extra, 1],
      [oversized, 512_000_001],
    ] as const) {
      const file = await open(path, "w");
      try {
        await file.truncate(size);
      } finally {
        await file.close();
      }
    }
    await page.goto("/");
    const input = page.getByTestId("file-input");
    await input.setInputFiles(oversized);
    await expect(page.getByRole("alert")).toContainText("512 MB or less");
    await expect(page.getByText("oversized.dat")).toHaveCount(0);
    await input.setInputFiles(first);
    await input.setInputFiles(second);
    await expect(page.getByText("2 files · 512 MB of 512 MB")).toBeVisible();
    await input.setInputFiles(extra);
    await expect(page.getByRole("alert")).toContainText("512 MB or less");
    await expect(page.getByText("extra.dat")).toHaveCount(0);
    await page.getByRole("button", { name: "Remove second.dat" }).click();
    await input.setInputFiles(extra);
    await expect(page.getByText("extra.dat")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
