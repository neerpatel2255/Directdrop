import { expect, test } from "@playwright/test";

test("two isolated browsers pair with a room code", async ({ browser }) => {
  const sender = await browser.newPage({
    baseURL: process.env.DIRECTDROP_TEST_URL ?? "http://localhost:4173",
    ignoreHTTPSErrors: process.env.DIRECTDROP_IGNORE_TLS === "1",
  });
  const receiver = await browser.newPage({
    baseURL: process.env.DIRECTDROP_TEST_URL ?? "http://localhost:4173",
    ignoreHTTPSErrors: process.env.DIRECTDROP_IGNORE_TLS === "1",
  });
  try {
    await sender.goto("/");
    await sender.getByRole("button", { name: "Create a link" }).click();
    const code = await sender.locator(".room-code span").textContent();
    if (!code) throw new Error("Missing room code");
    await receiver.goto("/");
    await receiver.getByRole("button", { name: "Receive files" }).click();
    await receiver
      .getByRole("textbox", { name: "Room code or link" })
      .fill(code.toLowerCase());
    await receiver.getByRole("button", { name: "Join room" }).click();
    await expect(sender.getByText("Connected", { exact: true })).toBeVisible();
    await expect(
      receiver.getByText("Connected", { exact: true }),
    ).toBeVisible();
    await expect(sender.locator(".verification strong")).toHaveText(/^\d{6}$/);
    await expect(receiver.locator(".verification strong")).toHaveText(
      await sender.locator(".verification strong").innerText(),
    );
  } finally {
    await Promise.all([sender.close(), receiver.close()]);
  }
});
