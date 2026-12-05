// swift-tools-version: 5.9
import PackageDescription

// The rules of the TrinityCrypto plugin (TrinityCapacitorCrypto, two levels up) without the
// crate or Capacitor: where a store lives, its Keychain key, the per-machine queues, sweep and
// erase. Foundation, Security and CryptoKit only, so `swift test` runs it on the macOS host.
let package = Package(
    name: "TrinityCryptoCore",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [
        .library(name: "TrinityCryptoCore", targets: ["TrinityCryptoCore"])
    ],
    targets: [
        .target(name: "TrinityCryptoCore"),
        .testTarget(name: "TrinityCryptoCoreTests", dependencies: ["TrinityCryptoCore"]),
    ]
)
