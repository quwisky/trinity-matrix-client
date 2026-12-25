import Foundation

/// A message's text for a notification, with each spoiler replaced by its label and a reply's
/// fallback quote left out. The plain `body` holds a spoiler's text unhidden; only
/// `formatted_body` says which part is one. Mirrors `spoilerSafeText` in libs/util/matrix and,
/// line for line, `PushSpoilerText` in the Android push module; change both together.
///
/// It reads the HTML without a parser, so it accepts only markup it can follow (every tag
/// closed in order, known character references) and otherwise shows the label alone.
enum PushSpoilerText {
    private static let attribute = "data-mx-spoiler"
    // The patterns are constants, so neither `try!` can fail at run time.
    private static let tagPattern = try! NSRegularExpression(pattern: "<(/?)([A-Za-z][A-Za-z0-9-]*)([^<>]*)>")
    private static let reasonPattern = try! NSRegularExpression(
        pattern: #"data-mx-spoiler\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=/]+))"#,
        options: .caseInsensitive
    )

    /// How a rich-reply fallback opens: `> <@user:server> …`, or `> * <@user:server> …`.
    private static let replyFallbackStart = #"^> (?:\* )?<@[^>\s:]+:[^>\s]+>"#
    private static let lineBreak = "[ \t]*\n[ \t\n\r]*"
    private static let void: Set<String> = ["br", "hr", "img", "wbr"]
    private static let blocks: Set<String> =
        ["p", "div", "li", "blockquote", "pre", "tr", "details", "h1", "h2", "h3", "h4", "h5", "h6"]
    private static let cells: Set<String> = ["td", "th", "summary"]

    /// Not text the timeline shows: the quote of a reply, and what the sanitizer drops whole.
    private static let dropped: Set<String> = ["mx-reply", "script", "style"]
    private static let entities =
        ["amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": "\u{00A0}"]

    /// The text of `content`, or nil when it has none. An edit is read from its new content.
    static func of(_ content: [String: Any], text: PushText) -> String? {
        let edited = content["m.new_content"] as? [String: Any]
        // An edit event's own body opens with `* `, which hides a reply's quote from the strip.
        let plain = ((edited?["body"] as? String) ?? (content["body"] as? String)).map(stripReplyFallback)
        let marked = [content, edited]
            .compactMap { $0?["formatted_body"] as? String }
            .first { $0.range(of: attribute, options: .caseInsensitive) != nil }
        guard let html = marked else { return plain }
        return labelled(html, text: text) ?? plain
    }

    /// `html` as text with each spoiler labelled; the label alone when the markup cannot be
    /// followed; nil when no element is a spoiler (the message only writes about the attribute).
    private static func labelled(_ html: String, text: PushText) -> String? {
        let source = html as NSString
        var shown = ""
        var open: [String] = []
        // How many elements were open when the hidden one (a spoiler or a dropped one) opened.
        var hiddenFrom: Int?
        var spoilers = 0
        var position = 0
        for tag in tagPattern.matches(in: html, range: NSRange(location: 0, length: source.length)) {
            let before = NSRange(location: position, length: tag.range.location - position)
            guard let between = decoded(source.substring(with: before)) else { return text.spoiler }
            position = tag.range.location + tag.range.length
            let hidden = hiddenFrom != nil
            if !hidden { shown += between }
            let name = source.substring(with: tag.range(at: 2)).lowercased()
            if tag.range(at: 1).length > 0 {
                guard open.popLast() == name else { return text.spoiler }
                if open.count == hiddenFrom { hiddenFrom = nil }
                if hiddenFrom == nil { shown += separatorAfter(name) }
                continue
            }
            let attributes = source.substring(with: tag.range(at: 3))
            let spoiler = attributes.range(of: attribute, options: .caseInsensitive) != nil
            if !hidden {
                if blocks.contains(name) { shown += "\n" }
                if spoiler {
                    spoilers += 1
                    shown += text.spoilerLabel(reason(attributes))
                }
                if name == "br" { shown += "\n" }
            }
            if void.contains(name) { continue }
            if !hidden && (spoiler || dropped.contains(name)) { hiddenFrom = open.count }
            open.append(name)
        }
        // An element never closed stays open to the end, as in the timeline.
        guard let rest = decoded(source.substring(from: position)) else { return text.spoiler }
        if hiddenFrom == nil { shown += rest }
        if spoilers == 0 { return nil }
        // One break between lines, with no space at the end of one.
        return shown.replacingOccurrences(of: lineBreak, with: "\n", options: .regularExpression)
    }

    /// What keeps a closed element's text apart from the text after it.
    private static func separatorAfter(_ name: String) -> String {
        if blocks.contains(name) { return "\n" }
        if cells.contains(name) { return " " }
        return ""
    }

    /// `text` with its character references read; nil with one it does not know or a bare `<`.
    private static func decoded(_ text: String) -> String? {
        if text.contains("<") { return nil }
        let parts = text.components(separatedBy: "&")
        var read = parts[0]
        for part in parts.dropFirst() {
            guard let end = part.firstIndex(of: ";") else { return nil }
            let name = String(part[..<end])
            guard let character = entities[name] ?? numeric(name) else { return nil }
            read.append(character)
            read.append(contentsOf: part[part.index(after: end)...])
        }
        return read
    }

    /// The character of a numeric reference (`#33`, `#x21`), or nil.
    private static func numeric(_ name: String) -> String? {
        var code: UInt32?
        if name.lowercased().hasPrefix("#x") {
            code = UInt32(name.dropFirst(2), radix: 16)
        } else if name.hasPrefix("#") {
            code = UInt32(name.dropFirst(1), radix: 10)
        }
        guard let code, let scalar = Unicode.Scalar(code) else { return nil }
        return String(Character(scalar))
    }

    /// The spoiler's reason as one line, or nil: decoded, without the controls that could
    /// reorder the text around it, whitespace collapsed. One that cannot be decoded is dropped.
    private static func reason(_ attributes: String) -> String? {
        let source = attributes as NSString
        let match = reasonPattern.firstMatch(in: attributes, range: NSRange(location: 0, length: source.length))
        let value = match.flatMap { match in
            (1...3).map { match.range(at: $0) }.first { $0.location != NSNotFound && $0.length > 0 }
        }
        guard let value, let raw = decoded(source.substring(with: value)) else { return nil }
        return raw.unicodeScalars.filter { !isReorderingControl($0) }
            .split(whereSeparator: \.properties.isWhitespace)
            .map { String(String.UnicodeScalarView($0)) }
            .joined(separator: " ")
    }

    /// C0 and C1 controls other than whitespace, and the bidi marks, embeddings and isolates.
    private static func isReorderingControl(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x0000...0x0008, 0x000E...0x001F, 0x007F...0x0084, 0x0086...0x009F, 0x061C,
             0x200E, 0x200F, 0x202A...0x202E, 0x2066...0x2069:
            return true
        default:
            return false
        }
    }

    /// `body` without the leading `> …` quote lines of a reply and the blank line after them.
    private static func stripReplyFallback(_ body: String) -> String {
        guard body.range(of: replyFallbackStart, options: .regularExpression) != nil else { return body }
        let lines = body.components(separatedBy: "\n").drop(while: { $0.hasPrefix(">") })
        let blank = lines.first?.unicodeScalars.allSatisfy(\.properties.isWhitespace) == true
        return (blank ? lines.dropFirst() : lines).joined(separator: "\n")
    }
}
