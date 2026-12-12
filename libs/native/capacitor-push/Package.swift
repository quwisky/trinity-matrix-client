// swift-tools-version: 5.9
import PackageDescription

// The PushHandoff Capacitor plugin. `cap sync ios` adds this package to CapApp-SPM as
// TrinityCapacitorPush, the name Capacitor derives from @trinity/capacitor-push. The push
// rendering it shares with the NotificationService extension is the TrinityPush package in
// ios/TrinityPush, which has no Capacitor dependency so `swift test` runs it on the macOS host.
// TrinityCryptoHost (the crypto plugin's package) is for the debug render probe, which reads an
// encrypted event as the extension does.
let package = Package(
    name: "TrinityCapacitorPush",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "TrinityCapacitorPush", targets: ["PushHandoffPlugin"])
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "../../../ios/App/CapApp-SPM/symlinks/capacitor-ios"),
        .package(path: "ios/TrinityPush"),
        .package(name: "TrinityCapacitorCrypto", path: "../capacitor-crypto"),
    ],
    targets: [
        .target(
            name: "PushHandoffPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios"),
                .product(name: "TrinityPush", package: "TrinityPush"),
                .product(name: "TrinityCryptoHost", package: "TrinityCapacitorCrypto"),
            ],
            path: "ios/Sources/PushHandoffPlugin"
        )
    ]
)
