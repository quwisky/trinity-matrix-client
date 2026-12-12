// swift-tools-version: 5.9
import PackageDescription

// The TrinityCrypto Capacitor plugin. `cap sync ios` adds this package to CapApp-SPM as
// TrinityCapacitorCrypto, the name Capacitor derives from @trinity/capacitor-crypto. Android's
// plugin is the Gradle module in android/. The store, key and
// queue rules are the TrinityCryptoCore package in ios/TrinityCryptoCore, which has no Capacitor
// dependency so `swift test` runs it on the macOS host. TrinityCryptoHost is the crate's only
// caller, without Capacitor: the plugin uses it, and the NotificationService extension links it.
let package = Package(
    name: "TrinityCapacitorCrypto",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "TrinityCapacitorCrypto", targets: ["TrinityCryptoPlugin"]),
        .library(name: "TrinityCryptoHost", targets: ["TrinityCryptoHost"]),
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "../../../ios/App/CapApp-SPM/symlinks/capacitor-ios"),
        .package(path: "ios/TrinityCryptoCore"),
        .package(name: "TrinityCryptoFFI", path: "../../../native/crypto"),
    ],
    targets: [
        .target(
            name: "TrinityCryptoPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios"),
                .product(name: "TrinityCryptoCore", package: "TrinityCryptoCore"),
                "TrinityCryptoHost",
            ],
            path: "ios/Sources/TrinityCryptoPlugin"
        ),
        .target(
            name: "TrinityCryptoHost",
            dependencies: [
                .product(name: "TrinityCryptoCore", package: "TrinityCryptoCore"),
                .product(name: "TrinityCryptoFFI", package: "TrinityCryptoFFI"),
            ],
            path: "ios/Sources/TrinityCryptoHost"
        ),
    ]
)
