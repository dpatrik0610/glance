export const dialScale = [0, 10, 25, 50, 100, 250, 500, 1000, 2500];

export function dialFraction(mbps: number) {
  const end = dialScale.findIndex(limit => limit >= mbps);
  if (end < 0) return 1;
  if (end === 0) return 0;
  const start = dialScale[end - 1];
  return (end - 1 + (mbps - start) / (dialScale[end] - start)) / (dialScale.length - 1);
}

export function formatMbps(value: number) {
  return value.toFixed(value >= 100 ? 0 : 1);
}
