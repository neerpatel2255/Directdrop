import { createHmac, randomBytes } from "node:crypto";

export function turnCredentials(
  secret: string,
  ttlSeconds: number,
  now = Date.now(),
) {
  const expiry = Math.floor(now / 1000) + ttlSeconds;
  const username = `${expiry}:${randomBytes(9).toString("base64url")}`;
  return {
    username,
    credential: createHmac("sha1", secret).update(username).digest("base64"),
  };
}
