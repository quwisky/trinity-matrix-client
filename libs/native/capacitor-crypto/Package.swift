// swift-tools-version: 5.9
import Foundation
import PackageDescription

// The TrinityCrypto Capacitor plugin. `cap sync ios` adds this package to CapApp-SPM as
// TrinityCapacitorCrypto, the name Capacitor derives from @trinity/capacitor-crypto. Android's
// plugin is the Gradle module in android/. The store, key and
// queue rules are the TrinityCryptoCore package in ios/TrinityCryptoCore, which has no Capacitor
// dependency so `swift test` runs it on the macOS host. TrinityCryptoHost is the crate's only
// caller, without Capacitor: the plugin uses it, and the NotificationService extension links it.
//
// TRINITY_NATIVE_CRYPTO=0 (or false) in the environment of `xcodebuild` builds both
// without the crate: no TrinityCryptoFFI package, no Rust code in the app, and `available()`
// answers false. SwiftPM reads it when it resolves the packages, so a build made from the Xcode
// window always has the crate.
let nativeCrypto = !["0", "false"].contains(ProcessInfo.processInfo.environment["TRINITY_NATIVE_CRYPTO"] ?? "")

var dependencies: [Package.Dependency] = [
    .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.5.3"),
    .package(path: "ios/TrinityCryptoCore"),
]
var hostDependencies: [Target.Dependency] = [
    .product(name: "TrinityCryptoCore", package: "TrinityCryptoCore")
]
// The host imports the crate only under this condition, so a build that wants it and cannot
// find its module fails to compile.
var hostSettings: [SwiftSetting] = []
if nativeCrypto {
    hostSettings.append(.define("TRINITY_NATIVE_CRYPTO"))
    dependencies.append(.package(name: "TrinityCryptoFFI", path: "../../../native/crypto"))
    hostDependencies.append(.product(name: "TrinityCryptoFFI", package: "TrinityCryptoFFI"))
}

let package = Package(
    name: "TrinityCapacitorCrypto",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "TrinityCapacitorCrypto", targets: ["TrinityCryptoPlugin"]),
        .library(name: "TrinityCryptoHost", targets: ["TrinityCryptoHost"]),
    ],
    dependencies: dependencies,
    targets: [
        .target(
            name: "TrinityCryptoPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "TrinityCryptoCore", package: "TrinityCryptoCore"),
                "TrinityCryptoHost",
            ],
            path: "ios/Sources/TrinityCryptoPlugin"
        ),
        .target(
            name: "TrinityCryptoHost",
            dependencies: hostDependencies,
            path: "ios/Sources/TrinityCryptoHost",
            swiftSettings: hostSettings
        ),
    ]
)
