#!/bin/sh
# Builds libtrinity_crypto.so for the Android app. The crypto plugin's Gradle build runs this
# (task buildNativeCrypto in libs/native/capacitor-crypto/android/build.gradle); run it by hand only to check a cross-build.
# Usage: native/crypto/build-android.sh <output dir> [abi ...]
# Default ABIs: arm64-v8a (phones) and x86_64 (emulators), every ABI any build of the app ships.
# Writes <output dir>/crate-sources.sha256, which a build from these libraries as a prebuilt set
# (trinityNativeCryptoPrebuilt) checks against the crate it builds with.
# Needs: Rust with `rustup target add <target>` per ABI, `cargo install cargo-ndk`, and an NDK
# (ANDROID_NDK_HOME, or one under $ANDROID_HOME/ndk). See platforms/android.md.
set -eu
[ $# -gt 0 ] || { echo 'usage: build-android.sh <output dir> [abi ...]' >&2; exit 64; }
out=$1
shift
case "$out" in /*) ;; *) out="$(pwd)/$out" ;; esac
cd "$(dirname "$0")"
[ $# -gt 0 ] || set -- arm64-v8a x86_64
missing() {
  echo "native crypto: $1" >&2
  echo 'Native end-to-end encryption is on by default for Android builds. Install the toolchain' >&2
  echo '(platforms/android.md, "Native crypto toolchain"), or build a WASM-only app with' >&2
  echo '-PtrinityNativeCrypto=false (or TRINITY_NATIVE_CRYPTO=0).' >&2
  exit 1
}
command -v cargo > /dev/null || missing 'cargo is not on PATH'
cargo ndk --version > /dev/null 2>&1 || missing 'cargo-ndk is not installed (cargo install cargo-ndk --locked)'
targets=""
for abi in "$@"; do
  case "$abi" in
    arm64-v8a) triple=aarch64-linux-android ;;
    x86_64) triple=x86_64-linux-android ;;
    *) missing "unknown ABI $abi" ;;
  esac
  rustup target list --installed 2> /dev/null | grep -qx "$triple" ||
    missing "the Rust target $triple is not installed for $(rustc --version) (rustup target add $triple, run in native/crypto so it goes to the toolchain rust-toolchain.toml pins)"
  targets="$targets -t $abi"
done
# shellcheck disable=SC2086 # one -t flag per ABI
cargo ndk $targets -P 24 -o "$out" build --release --locked --lib --features jni
# The same hash as the Gradle build computes (crateSourcesHash in the plugin's build.gradle).
{ printf '%s\n' Cargo.toml Cargo.lock build-android.sh rust-toolchain.toml; find src -type f; } |
  LC_ALL=C sort |
  while IFS= read -r file; do printf '%s %s\n' "$(sha256sum "$file" | cut -d' ' -f1)" "$file"; done |
  sha256sum | cut -d' ' -f1 > "$out/crate-sources.sha256"
