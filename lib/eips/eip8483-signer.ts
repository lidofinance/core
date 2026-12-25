// Test support pinned to ethereum/sys-asm ff99c158 (PR 64): proof of possession for its leanXMSS verifier.
// Test-only: it signs at one leaf and derives the secret key insecurely.
import { concat, dataSlice, getBytes, hexlify, id, keccak256, toBeHex, toUtf8Bytes } from "ethers";

const hash = (...parts: string[]) => dataSlice(keccak256(concat(parts)), 0, 20);
const adrs = (type: number, keypair = 0, word2 = 0, word3 = 0) =>
  concat([toBeHex(type, 10), ...[keypair, word2, word3].map((x) => toBeHex(x, 4))]);

export function signPQRegistration(chainId: bigint, blsPubkey: string, seed: string) {
  const P = hash(seed);
  const chain = (i: number, value: string, from: number, to: number) => {
    for (let j = from; j < to; j++) value = hash(P, adrs(0, 0, i, j), value);
    return value;
  };
  const secrets = Array.from({ length: 80 }, (_, i) => hash(seed, toBeHex(i, 32)));
  const path = Array.from({ length: 32 }, (_, i) => hash(seed, toBeHex(i + 80, 32)));

  const leaf = hash(P, adrs(1), ...secrets.map((s, i) => chain(i, s, 0, 3)));
  const root = path.reduce((node, sibling, i) => hash(P, adrs(2, 0, i + 1), node, sibling), leaf);

  const domain = id("leanXMSS validator registration proof of possession v1");
  const message = keccak256(concat([domain, toBeHex(chainId, 32), blsPubkey, P, root]));
  const tail = concat([
    P,
    root,
    "0x0012",
    hexlify(toUtf8Bytes("leanXMSS:160-v1")),
    "0x000000",
    message,
    toBeHex(0, 12),
  ]);

  for (let nonce = 0; ; nonce++) {
    const R = toBeHex(nonce, 20);
    const digest = getBytes(keccak256(concat([R, tail])));
    const digits = Array.from({ length: 80 }, (_, i) => (digest[i >> 2] >> (6 - 2 * (i % 4))) & 3);
    if (digits.reduce((a, b) => a + b) !== 160) continue;
    const signature = concat([toBeHex(0, 4), R, ...secrets.map((s, i) => chain(i, s, 0, digits[i])), ...path]);
    return { xmssPubkey: concat([P, root]), signature };
  }
}
