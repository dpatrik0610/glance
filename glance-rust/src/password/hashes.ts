import { blake2b } from "@noble/hashes/blake2.js";
import { blake3 } from "@noble/hashes/blake3.js";
import { md5, sha1 } from "@noble/hashes/legacy.js";
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import { sha3_256, sha3_384, sha3_512 } from "@noble/hashes/sha3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { algorithms, type Algorithm } from "./algorithms";

export function textHashes(text: string, selected?: Algorithm) {
  const input = new TextEncoder().encode(text);
  try {
    let legacy: Uint8Array | undefined;
    const sha1Bytes = () => legacy ??= sha1(input);
    const compute: Record<Algorithm, () => string> = {
      "SHA-256": () => bytesToHex(sha256(input)),
      "SHA-384": () => bytesToHex(sha384(input)),
      "SHA-512": () => bytesToHex(sha512(input)),
      "SHA3-256": () => bytesToHex(sha3_256(input)),
      "SHA3-384": () => bytesToHex(sha3_384(input)),
      "SHA3-512": () => bytesToHex(sha3_512(input)),
      "BLAKE2b-512": () => bytesToHex(blake2b(input)),
      "BLAKE3-256": () => bytesToHex(blake3(input)),
      "SHA-1 (legacy)": () => bytesToHex(sha1Bytes()),
      "MD5 (legacy)": () => bytesToHex(md5(input)),
      "MySQL 5 PASSWORD (legacy)": () => input.length ? "*" + bytesToHex(sha1(sha1Bytes())).toUpperCase() : "",
    };
    const names = selected ? [selected] : algorithms;
    return Object.fromEntries(names.map(name => [name, compute[name]()]));
  } finally {
    input.fill(0);
  }
}
