import { algorithms } from "../src/password/algorithms";
import { expect, test } from "bun:test";
import { textHashes } from "../src/password/hashes";

test("hashes match the original Glance test vectors", () => {
  expect(textHashes("abc")).toEqual({
    "SHA-256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "SHA-384": "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7",
    "SHA-512": "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
    "SHA3-256": "3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532",
    "SHA3-384": "ec01498288516fc926459f58e2c6ad8df9b473cb0fc08c2596da7cf0e49be4b298d88cea927ac7f539f1edf228376d25",
    "SHA3-512": "b751850b1a57168a5693cd924b6b096e08f621827444f70d884f5d0240d2712e10e116e9192af3c91a7ec57647e3934057340b4cf408d5a56592f8274eec53f0",
    "BLAKE2b-512": "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923",
    "BLAKE3-256": "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85",
    "SHA-1 (legacy)": "a9993e364706816aba3e25717850c26c9cd0d89d",
    "MD5 (legacy)": "900150983cd24fb0d6963f7d28e17f72",
    "MySQL 5 PASSWORD (legacy)": "*0D3CED9BEC10A777AEC23CCC353A8C08A633045E",
  });
  expect(textHashes(" \u00e9\r\n")["SHA-256"]).toBe("71ecffc95c4008b522af5925ad26a39a95397084b4b8f2835d3dcd56e6e93632");
  expect(textHashes("")["MySQL 5 PASSWORD (legacy)"]).toBe("");
});

test("selecting a hash returns only that digest", () => {
  const all = textHashes("abc");
  for (const name of algorithms) {
    expect(textHashes("abc", name)).toEqual({ [name]: all[name] });
  }
});
