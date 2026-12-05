#!/bin/sh
# Builds native/crypto/dist/TrinityCryptoFFI.xcframework: the crate as a static library for
# iPhones (aarch64-apple-ios) and the arm64 simulator (aarch64-apple-ios-sim), with the C header
# and module map in include/ (Swift: `import TrinityCryptoFFI`), for the iOS plugin in libs/native/capacitor-crypto.
# Usage: native/crypto/build-ios.sh
# Needs: a Mac with Xcode, and Rust with both targets (`rustup target add`, run in native/crypto
# so they go to the toolchain rust-toolchain.toml pins).
set -eu
cd "$(dirname "$0")"
command -v xcodebuild > /dev/null || { echo 'native crypto: xcodebuild is not on PATH (the XCFramework needs a Mac with Xcode)' >&2; exit 1; }
# The app's deployment target (ios/App), so the linker does not warn about newer objects.
export IPHONEOS_DEPLOYMENT_TARGET=16.4
out=dist/TrinityCryptoFFI.xcframework
rm -rf "$out"
set --
for target in aarch64-apple-ios aarch64-apple-ios-sim; do
  # `--crate-type` replaces Cargo.toml's cdylib and rlib for this build only. No `jni` feature:
  # the C entry is always compiled.
  cargo rustc --release --locked --lib --target "$target" --crate-type staticlib
  lib=target/$target/release/libtrinity_crypto.a
  # Debug information only: the symbol names stay for the app's link and its dSYM.
  xcrun strip -S "$lib"
  # include/ holds one directory named after the module, so its module map cannot collide with
  # another binary target's in the build's shared header directory.
  set -- "$@" -library "$lib" -headers include
done
xcodebuild -create-xcframework "$@" -output "$out"
ls -l "$out"/*/libtrinity_crypto.a
