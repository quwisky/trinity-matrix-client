import UIKit
import UniformTypeIdentifiers

/// Trinity's entry in other apps' share sheets. It copies what was shared into the App Group's
/// `share-inbox`, where the app's `ShareTargetPlugin` finds it, and says to open Trinity: Apple
/// lets only Today and iMessage extensions open their app (`NSExtensionContext.open`), so the
/// person switches to Trinity, which then asks for the room. Signs in nowhere and sends nothing.
final class ShareViewController: UIViewController {
    private var saving: Task<Void, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let spinner = UIActivityIndicatorView(style: .large)
        spinner.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        spinner.autoresizingMask = [
            .flexibleTopMargin, .flexibleBottomMargin, .flexibleLeftMargin, .flexibleRightMargin,
        ]
        spinner.startAnimating()
        view.addSubview(spinner)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard saving == nil else { return }
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        saving = Task {
            let saved = await ShareInbox.save(items.flatMap { $0.attachments ?? [] })
            guard !Task.isCancelled else {
                extensionContext?.cancelRequest(withError: CancellationError())
                return
            }
            let alert = UIAlertController(
                title: saved
                    ? NSLocalizedString("trinity_share_saved_title", value: "Saved for Trinity Chat", comment: "")
                    : NSLocalizedString(
                        "trinity_share_failed_title", value: "Trinity Chat could not take this", comment: ""
                    ),
                message: saved
                    ? NSLocalizedString(
                        "trinity_share_saved_message", value: "Open Trinity Chat to choose the room.", comment: ""
                    )
                    : nil,
                preferredStyle: .alert
            )
            let ok = NSLocalizedString("trinity_share_ok", value: "OK", comment: "")
            alert.addAction(UIAlertAction(title: ok, style: .default) { _ in
                self.extensionContext?.completeRequest(returningItems: nil)
            })
            present(alert, animated: true)
        }
    }

    /// The sheet was swiped away: a share still being saved is dropped, not delivered later.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        saving?.cancel()
    }
}

/// One share is one directory, `<milliseconds>-<uuid>`, so the app reads them oldest first:
/// the files named by position, and `manifest.json`, written last, which makes the share
/// visible to the app. A cancelled task leaves no share.
enum ShareInbox {
    static func save(_ providers: [NSItemProvider]) async -> Bool {
        let fileManager = FileManager.default
        guard let group = Bundle.main.object(forInfoDictionaryKey: "TrinityAppGroup") as? String,
              let container = fileManager.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { return false }
        let id = String(format: "%013lld-%@", Int64(Date().timeIntervalSince1970 * 1000), UUID().uuidString)
        let directory = container
            .appendingPathComponent("share-inbox", isDirectory: true)
            .appendingPathComponent(id, isDirectory: true)
        guard (try? fileManager.createDirectory(at: directory, withIntermediateDirectories: true)) != nil else {
            return false
        }
        var text: [String] = []
        var files: [[String: String]] = []
        var unreadable = 0
        for provider in providers where !Task.isCancelled {
            let target = directory.appendingPathComponent(String(files.count))
            let isFile = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
            let words = isFile ? nil : [UTType.url, .plainText].first {
                provider.hasItemConformingToTypeIdentifier($0.identifier)
            }
            // A file some apps offer as a plain URL is copied, not pasted as a link; so is text
            // that only loads as a file.
            if let words, let loaded = await string(from: provider, as: words),
               URL(string: loaded)?.isFileURL != true {
                text.append(loaded)
            } else if let file = await copy(provider, to: target) {
                files.append(file)
            } else {
                // A failed copy may leave part of the file, where the next one would go.
                try? fileManager.removeItem(at: target)
                unreadable += 1
            }
        }
        let manifest: [String: Any] = [
            "text": text.joined(separator: "\n"),
            "files": files,
            "unreadable": unreadable,
        ]
        guard !Task.isCancelled, !text.isEmpty || !files.isEmpty || unreadable > 0,
              let data = try? JSONSerialization.data(withJSONObject: manifest),
              (try? data.write(to: directory.appendingPathComponent("manifest.json"), options: .atomic)) != nil
        else {
            try? fileManager.removeItem(at: directory)
            return false
        }
        return true
    }

    /// The manifest's entry for the file copied to `target`; nil when the sending app does not
    /// deliver it.
    private static func copy(_ provider: NSItemProvider, to target: URL) async -> [String: String]? {
        // A file URL's provider also offers the URL itself, which is not the file's type.
        let known = provider.registeredTypeIdentifiers
            .compactMap { UTType($0) }
            .first { $0.conforms(to: .data) && !$0.conforms(to: .url) }
        guard let type = known else {
            // Offered by its URL alone, as a file of a type iOS does not know.
            guard let location = await string(from: provider, as: .url),
                  let url = URL(string: location), url.isFileURL
            else { return nil }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard (try? FileManager.default.copyItem(at: url, to: target)) != nil else { return nil }
            return [
                "name": url.lastPathComponent,
                "mimeType": UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "",
            ]
        }
        let name: String? = await withCheckedContinuation { done in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                // The provider deletes its copy when this returns.
                if let url, (try? FileManager.default.copyItem(at: url, to: target)) != nil {
                    done.resume(returning: url.lastPathComponent)
                } else {
                    done.resume(returning: nil)
                }
            }
        }
        return name.map { ["name": $0, "mimeType": type.preferredMIMEType ?? ""] }
    }

    /// `loadItem` is what Apple documents for an extension's attachments; `loadObject(ofClass:)`
    /// is not documented to match a provider registered as `public.plain-text`.
    private static func string(from provider: NSItemProvider, as type: UTType) async -> String? {
        await withCheckedContinuation { done in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, _ in
                switch item {
                case let url as URL: done.resume(returning: url.absoluteString)
                case let plain as String: done.resume(returning: plain)
                case let rich as NSAttributedString: done.resume(returning: rich.string)
                case let data as Data: done.resume(returning: String(data: data, encoding: .utf8))
                default: done.resume(returning: nil)
                }
            }
        }
    }
}
