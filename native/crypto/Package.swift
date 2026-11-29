// swift-tools-version: 5.9
import PackageDescription

// The crate as a Swift package for the iOS plugin (libs/native/capacitor-crypto): the static
// library build-ios.sh packs into dist/, which git ignores. Without it the package does not
// resolve, so an iOS build that wants native crypto fails before it compiles.
let package = Package(
    name: "TrinityCryptoFFI",
    products: [
        .library(name: "TrinityCryptoFFI", targets: ["TrinityCryptoFFI"])
    ],
    targets: [
        .binaryTarget(name: "TrinityCryptoFFI", path: "dist/TrinityCryptoFFI.xcframework")
    ]
)
