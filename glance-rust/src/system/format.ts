export function bytes(value: number | null | undefined, perSecond = false) {
  if (value == null) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return value.toFixed(unit === 0 || value >= 100 ? 0 : 1) + " " + units[unit] + (perSecond ? "/s" : "");
}

export function percent(value: number | null | undefined, digits = 0) {
  return value == null ? "—" : value.toFixed(digits) + "%";
}

export function temperature(celsius: number, fahrenheit: boolean) {
  return fahrenheit ? Math.round(celsius * 9 / 5 + 32) + " °F" : Math.round(celsius) + " °C";
}

export function uptime(seconds: number) {
  return Math.floor(seconds / 3600) + " h " + Math.floor(seconds / 60) % 60 + " min";
}
