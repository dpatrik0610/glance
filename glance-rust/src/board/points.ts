export function attachment(side: string, slot: unknown) {
  return typeof slot === "number" && Number.isSafeInteger(slot) && slot
    ? side + ":" + slot : side;
}

export function splitAttachment(id?: string | null) {
  const [side, slot] = (id ?? "").split(":");
  return { side, slot: Number(slot) || 0 };
}

export function pointSlots(length: number, slots: number[]) {
  // Leave the corners free for resizing and keep occupied points after shrinking.
  const capacity = Math.max(1, Math.floor((length - 24) / 26));
  const pairs = new Set(slots.map(Math.abs));
  pairs.delete(0);
  for (let i = 1; pairs.size < Math.min(capacity, slots.length + 1); i++) pairs.add(i);
  return [...pairs].sort((a, b) => a - b);
}
