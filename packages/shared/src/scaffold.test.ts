import { expect, test } from "vitest";
import { MAX_SIGNAL_BYTES } from "./index";

test("shared workspace exposes the signaling message limit", () => {
  expect(MAX_SIGNAL_BYTES).toBe(16_384);
});
