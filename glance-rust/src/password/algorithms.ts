export const algorithms = [
  "SHA-256", "SHA-384", "SHA-512",
  "SHA3-256", "SHA3-384", "SHA3-512",
  "BLAKE2b-512", "BLAKE3-256",
  "SHA-1 (legacy)", "MD5 (legacy)", "MySQL 5 PASSWORD (legacy)",
] as const;

export type Algorithm = typeof algorithms[number];
