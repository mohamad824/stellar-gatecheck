import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fuzz } from "../fuzz/fuzz_parsers.js";

test("fuzz corpus seeds pass parser invariants", () => {
  const dir = new URL("../fuzz/corpus/", import.meta.url);
  const seeds = readdirSync(dir).sort();
  assert.ok(seeds.length >= 5, "corpus seeds present");
  for (const f of seeds) fuzz(readFileSync(new URL(f, dir)));
  // Deterministic mini-mutation pass so CI exercises more than seeds.
  let state = 0x12345678;
  const rnd = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 2 ** 32; };
  const bufs = seeds.map(f => readFileSync(new URL(f, dir)));
  for (let i = 0; i < 2000; i++) {
    const b = Buffer.from(bufs[Math.floor(rnd() * bufs.length)]);
    for (let m = 0; m < 4 && b.length; m++)
      b[Math.floor(rnd() * b.length)] = Math.floor(rnd() * 256);
    fuzz(b);
  }
});
