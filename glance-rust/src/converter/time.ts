export function parseTime(value: string) {
  const parts = value.trim().split(":");
  if (parts.length > 3 || !parts.every((part, i) =>
    (i === parts.length - 1 ? /^\d+(?:\.\d+)?$/ : /^\d+$/).test(part) && (!i || Number(part) < 60))) return NaN;
  return parts.reduce((seconds, part) => seconds * 60 + Number(part), 0);
}

export function time(seconds: number) {
  const ms = Math.round(seconds * 1000);
  const part = (ms % 60000 / 1000).toFixed(3).padStart(6, "0").replace(/\.?0+$/, "");
  return Math.floor(ms / 60000) + ":" + part;
}
