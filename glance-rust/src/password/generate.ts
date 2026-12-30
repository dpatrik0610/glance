export const groups = [
  { label: "Uppercase (A–Z)", chars: "ABCDEFGHIJKLMNOPQRSTUVWXYZ" },
  { label: "Lowercase (a–z)", chars: "abcdefghijklmnopqrstuvwxyz" },
  { label: "Numbers (0–9)", chars: "0123456789" },
  { label: "Symbols (!@#…)", chars: "!@#$%^&*()-_=+[]{};:,.?/~" },
];

export const defaults = { length: 20, enabled: groups.map(() => true), avoidSimilar: false };

export function generate({ length, enabled, avoidSimilar }: typeof defaults) {
  const sets = groups.filter((_, i) => enabled[i])
    .map(({ chars }) => avoidSimilar ? chars.replace(/[Il1O0o]/g, "") : chars);
  if (!sets.length || !Number.isInteger(length) || length < 8 || length > 64) {
    throw new RangeError("Choose a character group and a length from 8 to 64.");
  }
  const pool = sets.join("");
  const limit = 256 - 256 % pool.length;
  const bytes = new Uint8Array(length * 2);
  let value: string;
  do {
    value = "";
    while (value.length < length) {
      for (const byte of crypto.getRandomValues(bytes)) {
        if (byte < limit) value += pool[byte % pool.length];
        if (value.length === length) break;
      }
    }
  } while (!sets.every(set => [...value].some(char => set.includes(char))));
  return { value, bits: length * Math.log2(pool.length) };
}
