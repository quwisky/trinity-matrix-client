// swift-tools-version: 5.9
import PackageDescription

// The TrinityAppLock and TrinitySecureStorage Capacitor plugins. `cap sync ios` adds this
// package to CapApp-SPM as TrinityCapacitorAppLock, the name Capacitor derives from
// @trinity/capacitor-app-lock. The verifier and the Keychain store are the TrinityAppLockCore
// package in ios/TrinityAppLockCore, which has no Capacitor dependency so `swift test` runs it
// on the macOS host.
let package = Package(
    name: "TrinityCapacitorAppLock",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "TrinityCapacitorAppLock", targets: ["AppLockPlugin"])
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "../../../ios/App/CapApp-SPM/symlinks/capacitor-ios"),
        .package(path: "ios/TrinityAppLockCore"),
    ],
    targets: [
        .target(
            name: "AppLockPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios"),
                .product(name: "TrinityAppLockCore", package: "TrinityAppLockCore"),
            ],
            path: "ios/Sources/AppLockPlugin"
        )
    ]
)
