export function resist(distance: number, limit: number) {
  return distance / (1 + Math.abs(distance) / limit);
}
