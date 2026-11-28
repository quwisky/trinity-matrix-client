// swift-tools-version: 5.9
import Foundation
import PackageDescription

// The TrinityCrypto Capacitor plugin. `cap sync ios` adds this package to CapApp-SPM as
// TrinityCapacitorCrypto, the name Capacitor derives from @trinity/capacitor-crypto. iOS only:
// Android's plugin lives in the app (android/app/src/main/java/.../crypto). The store, key and
// queue rules are the TrinityCryptoCore package in ios/TrinityCryptoCore, which has no Capacitor
// dependency so `swift test` runs it on the macOS host.
//
// TRINITY_NATIVE_CRYPTO=0 (or false) in the environment of `xcodebuild` builds the plugin
// without the crate: no TrinityCryptoFFI package, no Rust code in the app, and `available()`
// answers false. SwiftPM reads it when it resolves the packages, so a build made from the Xcode
// window always has the crate.
let nativeCrypto = !["0", "false"].contains(ProcessInfo.processInfo.environment["TRINITY_NATIVE_CRYPTO"] ?? "")

var dependencies: [Package.Dependency] = [
    .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.5.3"),
    .package(path: "ios/TrinityCryptoCore"),
]
var pluginDependencies: [Target.Dependency] = [
    .product(name: "Capacitor", package: "capacitor-swift-pm"),
    .product(name: "TrinityCryptoCore", package: "TrinityCryptoCore"),
]
// The plugin imports the crate only under this condition, so a build that wants it and cannot
// find its module fails to compile.
var pluginSettings: [SwiftSetting] = []
if nativeCrypto {
    pluginSettings.append(.define("TRINITY_NATIVE_CRYPTO"))
    dependencies.append(.package(name: "TrinityCryptoFFI", path: "../../../native/crypto"))
    pluginDependencies.append(.product(name: "TrinityCryptoFFI", package: "TrinityCryptoFFI"))
}

let package = Package(
    name: "TrinityCapacitorCrypto",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "TrinityCapacitorCrypto", targets: ["TrinityCryptoPlugin"])
    ],
    dependencies: dependencies,
    targets: [
        .target(
            name: "TrinityCryptoPlugin",
            dependencies: pluginDependencies,
            path: "ios/Sources/TrinityCryptoPlugin",
            swiftSettings: pluginSettings
        )
    ]
)
