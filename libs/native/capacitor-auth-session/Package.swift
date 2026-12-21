// swift-tools-version: 5.9
import PackageDescription

// The TrinityAuthSession Capacitor plugin. `cap sync ios` adds this package to CapApp-SPM as
// TrinityCapacitorAuthSession, the name Capacitor derives from @trinity/capacitor-auth-session.
// iOS only: the package declares no Android module.
let package = Package(
    name: "TrinityCapacitorAuthSession",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "TrinityCapacitorAuthSession", targets: ["AuthSessionPlugin"])
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "../../../ios/App/CapApp-SPM/symlinks/capacitor-ios")
    ],
    targets: [
        .target(
            name: "AuthSessionPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios")
            ],
            path: "ios/Sources/AuthSessionPlugin"
        )
    ]
)
