#!/usr/bin/env sh
# Builds the WebAssembly core and its JS glue into engine/wasm/.
# Needs: rustup target add wasm32-unknown-unknown; cargo install wasm-bindgen-cli --version 0.2.130
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../engine/wasm"
cd "$here"
cargo build --release --target wasm32-unknown-unknown -p spellforge-wasm
wasm-bindgen --target web --no-typescript --out-dir "$out" target/wasm32-unknown-unknown/release/spellforge_wasm.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals -o "$out/spellforge_wasm_bg.wasm" "$out/spellforge_wasm_bg.wasm"
fi
ls -l "$out"
