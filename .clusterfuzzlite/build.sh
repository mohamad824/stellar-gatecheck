#!/bin/bash -eu
cd "$SRC/stellar-gatecheck"
npm ci --ignore-scripts
compile_javascript_fuzzer stellar-gatecheck fuzz/fuzz_parsers.js --sync
