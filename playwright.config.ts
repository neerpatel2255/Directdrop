import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  use: {
    baseURL: process.env.DIRECTDROP_TEST_URL ?? "http://localhost:4173",
    ignoreHTTPSErrors: process.env.DIRECTDROP_IGNORE_TLS === "1",
    trace: "retain-on-failure",
  },
  webServer: process.env.DIRECTDROP_TEST_URL
    ? undefined
    : [
        {
          command: "npm start",
          url: "http://localhost:8080/healthz",
          reuseExistingServer: !process.env.CI,
          env: {
            STUN_URLS: "",
            ROOM_ACTIONS_PER_MINUTE: "240",
            ALLOWED_ORIGINS: "http://localhost:4173,http://127.0.0.1:4173",
          },
        },
        {
          command: "npm run preview -w @directdrop/web",
          url: "http://localhost:4173",
          reuseExistingServer: !process.env.CI,
        },
      ],
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
