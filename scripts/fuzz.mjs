// Deterministic mutation fuzzer over fuzz/corpus seeds.
// Usage: node scripts/fuzz.mjs [--seconds N] [--seed N]
// CI runs a short bounded pass; ClusterFuzzLite runs coverage-guided.
import { readdirSync, readFileSync } from "node:fs";
import { fuzz } from "../fuzz/fuzz_parsers.js";
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? Number(args[i + 1]) : d; };
const seconds = opt("--seconds", 30);
let state = (opt("--seed", 0x9e3779b9) >>> 0) || 1;
const rnd = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 2 ** 32; };
const seeds = readdirSync(new URL("../fuzz/corpus/", import.meta.url))
  .sort().map(f => readFileSync(new URL(`../fuzz/corpus/${f}`, import.meta.url)));
if (!seeds.length) { console.error("no corpus seeds"); process.exit(2); }
const alphabet = Buffer.from("0123456789.,:;\"'[]=#\n\r\t GABCXYZabcxyz*+-\0\xff");
let execs = 0;
const deadline = Date.now() + seconds * 1000;
while (Date.now() < deadline) {
  let seed = Buffer.from(seeds[Math.floor(rnd() * seeds.length)]);
  const mutations = 1 + Math.floor(rnd() * 8);
  for (let m = 0; m < mutations; m++) {
    const op = rnd();
    if (op < 0.55 && seed.length) seed[Math.floor(rnd() * seed.length)] = alphabet[Math.floor(rnd() * alphabet.length)];
    else if (op < 0.8) { const at = Math.floor(rnd() * (seed.length + 1));
      seed = Buffer.concat([seed.subarray(0, at),
        Buffer.from([alphabet[Math.floor(rnd() * alphabet.length)]]), seed.subarray(at)]); }
    else if (seed.length > 1) { const at = Math.floor(rnd() * seed.length);
      seed = Buffer.concat([seed.subarray(0, at), seed.subarray(at + 1)]); }
  }
  fuzz(seed);
  execs++;
}
console.log(`fuzz: ${execs} execs, 0 crashes (${seconds}s, ${seeds.length} seeds)`);
