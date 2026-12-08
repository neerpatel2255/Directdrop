export async function verificationCode(local: string, remote: string) {
  const fingerprint = (sdp: string) =>
    sdp.match(/^a=fingerprint:sha-256 ([A-F0-9:]+)\s*$/im)?.[1].toUpperCase();
  const first = fingerprint(local);
  const second = fingerprint(remote);
  if (!first || !second)
    throw new Error("Could not read the connection fingerprints.");
  const data = new TextEncoder().encode([first, second].sort().join("\n"));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return String(new DataView(digest).getUint32(0) % 1_000_000).padStart(6, "0");
}
