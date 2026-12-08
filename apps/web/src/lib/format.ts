const units = ["B", "KB", "MB", "GB", "TB"];

export function formatBytes(bytes: number) {
  let value = bytes;
  let index = 0;
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000;
    index++;
  }
  return `${Number(value.toFixed(index ? 1 : 0))} ${units[index]}`;
}

export function formatEta(seconds: number) {
  const rounded = Math.max(1, Math.ceil(seconds));
  if (rounded < 60) return `${rounded}s left`;
  return `${Math.ceil(rounded / 60)}m left`;
}
