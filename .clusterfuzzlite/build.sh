#!/bin/bash -eu
cd "$SRC/stellar-gatecheck"
npm ci --ignore-scripts
compile_javascript_fuzzer stellar-gatecheck fuzz/fuzz_parsers.js --sync
# Jazzer's native deps drop a spurious hfuzz helper into $OUT; it is
# not a target of this project and cannot run on the CI image.
rm -rf "$OUT/src/honggfuzz" "$OUT"/hfuzz-*
