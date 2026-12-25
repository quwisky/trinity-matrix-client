import Foundation

/// A message's text for a notification, with each spoiler replaced by its label and a reply's
/// fallback quote left out. The plain `body` holds a spoiler's text unhidden; only
/// `formatted_body` says which part is one. Mirrors `spoilerSafeText` in libs/util/matrix and,
/// line for line, `PushSpoilerText` in the Android push module; change both together.
///
/// It reads the HTML without a parser, so it accepts only markup it can follow (permitted elements, every
/// tag closed in order, known character references) and otherwise shows the label alone.
enum PushSpoilerText {
    private static let marker = "data-mx-spoiler"

    /// The longest HTML the scan reads, in UTF-16 units: far past a message someone wrote.
    private static let maxHtmlLength = 16_384

    // ASCII classes and no case folding, so ICU and java.util.regex (Kotlin) read them alike.
    // Each pattern is linear: every quantifier is possessive, so none gives back what it took,
    // and a search either starts where a `<` or `&` stands or is held to one place (`\A`, `\G`).
    // They are constants, so no `try!` can fail at run time.
    private static let space = #"[ \t\n\f\r]"#
    private static let attribute =
        #"[ \t\n\f\r]++([^ \t\n\f\r"'<>=/]++)(?:[ \t\n\f\r]*+=[ \t\n\f\r]*+(?:"([^"]*+)"|'([^']*+)'|([^ \t\n\f\r"'<>=]++)))?+"#
    private static let tagPattern = try! NSRegularExpression(pattern: "<(/?)([A-Za-z][A-Za-z0-9-]*+)([^<>]*+)>")

    /// One attribute after another from the start: `\G` holds each to where the last one ended.
    private static let attributePattern = try! NSRegularExpression(pattern: #"\G"# + attribute)

    /// Everything between a tag's name and its `>`: a `>` inside a quoted value does not fit.
    private static let attributesPattern = try! NSRegularExpression(
        pattern: #"\A(?:"# + attribute + ")*+" + space + #"*+/?\z"#
    )

    /// A character reference, or a `&` or `<` that is none and no tag (no first group).
    private static let referencePattern = try! NSRegularExpression(
        pattern: "&(#[0-9]{1,7}+|#[xX][0-9A-Fa-f]{1,6}+|[A-Za-z][A-Za-z0-9]*+);|[&<]"
    )

    /// How a rich-reply fallback opens: `> <@user:server> …`, or `> * <@user:server> …`.
    private static let replyFallbackStart = try! NSRegularExpression(
        pattern: #"\A> (?:\* )?<@[^> \t\n\f\r:]++:[^> \t\n\f\r]++>"#
    )

    /// The quote of a reply: not text the timeline shows.
    private static let reply = "mx-reply"
    private static let void: Set<String> = ["br", "hr", "img"]
    private static let blocks: Set<String> =
        ["p", "div", "li", "blockquote", "pre", "tr", "details", "h1", "h2", "h3", "h4", "h5", "h6"]
    private static let cells: Set<String> = ["td", "th", "summary"]

    /// The elements a Matrix message may hold (MATRIX_ALLOWED_TAGS in libs/util/matrix), and the
    /// reply quote. Any other could change how a browser reads the text after it.
    private static let permitted: Set<String> = void.union(blocks).union(cells).union([
        reply, "a", "b", "caption", "code", "del", "em", "font", "i", "ol", "s", "span", "strike",
        "strong", "sub", "sup", "table", "tbody", "thead", "u", "ul",
    ])
    private static let entities =
        ["amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": "\u{00A0}"]

    /// The text of `content`, or nil when it has none. An edit is read from its new content.
    static func of(_ content: [String: Any], text: PushText) -> String? {
        let relation = content["m.relates_to"] as? [String: Any]
        let edits = (relation?["rel_type"] as? String) == "m.replace"
        let edited = edits ? (content["m.new_content"] as? [String: Any]) : nil
        let message = edited ?? content
        if let html = message["formatted_body"] as? String, mentionsMarker(html) {
            return labelled(html, text: text)
        }
        // The new content marks no spoiler, but the text it replaces for older clients does.
        if edited != nil, let outer = content["formatted_body"] as? String, mentionsMarker(outer) {
            return text.spoiler
        }
        guard let body = (message["body"] as? String) ?? (content["body"] as? String) else { return nil }
        // An edit does not say whether the message it replaces was a reply, and a quote may hold a spoiler.
        let reply = edits || relation?["m.in_reply_to"] is [String: Any]
        return reply ? stripReplyFallback(body) : body
    }

    /// Whether `html` names the attribute anywhere, in any ASCII case: a cheap test, no parsing.
    private static func mentionsMarker(_ html: String) -> Bool {
        (html.lowercased() as NSString).range(of: marker, options: .literal).location != NSNotFound
    }

    /// `html`, which names the spoiler attribute, as text with each spoiler labelled. The label
    /// alone when it is too long, cannot be followed or no element turns out to be a spoiler: the
    /// plain body is never shown instead, since it may hold what the scan missed.
    private static func labelled(_ html: String, text: PushText) -> String {
        let source = html as NSString
        if source.length > maxHtmlLength { return text.spoiler }
        var shown = ""
        var open: [String] = []
        // How many elements were open when the hidden one (a spoiler or the reply quote) opened.
        var hiddenFrom: Int?
        var spoilers = 0
        var position = 0
        for tag in tagPattern.matches(in: html, range: NSRange(location: 0, length: source.length)) {
            let before = NSRange(location: position, length: tag.range.location - position)
            guard let between = decoded(source.substring(with: before)) else { return text.spoiler }
            position = tag.range.location + tag.range.length
            let name = source.substring(with: tag.range(at: 2)).lowercased()
            let attributes = source.substring(with: tag.range(at: 3))
            let whole = NSRange(location: 0, length: (attributes as NSString).length)
            guard permitted.contains(name), attributesPattern.firstMatch(in: attributes, range: whole) != nil
            else { return text.spoiler }
            let hidden = hiddenFrom != nil
            if !hidden { shown += between }
            if tag.range(at: 1).length > 0 {
                guard open.popLast() == name else { return text.spoiler }
                if open.count == hiddenFrom { hiddenFrom = nil }
                if hiddenFrom == nil { shown += separatorAfter(name) }
                continue
            }
            let spoiler = attributePattern.matches(in: attributes, range: whole).first {
                (attributes as NSString).substring(with: $0.range(at: 1)).lowercased() == marker
            }
            // One inside the reply quote counts too: the message has a spoiler, so its body is not shown.
            if spoiler != nil { spoilers += 1 }
            if !hidden {
                if blocks.contains(name) { shown += "\n" }
                if let spoiler { shown += text.spoilerLabel(reason(spoiler, in: attributes)) }
                if name == "br" { shown += "\n" }
            }
            if void.contains(name) { continue }
            if !hidden && (spoiler != nil || name == reply) { hiddenFrom = open.count }
            open.append(name)
        }
        // An element never closed stays open to the end, as in the timeline.
        guard let rest = decoded(source.substring(from: position)) else { return text.spoiler }
        if hiddenFrom == nil { shown += rest }
        if spoilers == 0 { return text.spoiler }
        // One break between lines, with no space at the end of one.
        return shown.unicodeScalars.split(separator: "\n")
            .map { string($0).trimmingCharacters(in: lineEdges) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
    }

    private static let lineEdges = CharacterSet(charactersIn: " \t\r")

    /// Scalars as a string: the scan never compares whole characters, which would read a
    /// combining mark after `;` or `>` differently from Kotlin.
    private static func string<Scalars: Sequence>(_ scalars: Scalars) -> String
    where Scalars.Element == Unicode.Scalar {
        var view = String.UnicodeScalarView()
        view.append(contentsOf: scalars)
        return String(view)
    }

    /// What keeps a closed element's text apart from the text after it.
    private static func separatorAfter(_ name: String) -> String {
        if blocks.contains(name) { return "\n" }
        if cells.contains(name) { return " " }
        return ""
    }

    /// `text` with its character references read; nil with one it does not know or a bare `<`.
    private static func decoded(_ text: String) -> String? {
        let source = text as NSString
        var read = ""
        var position = 0
        for reference in referencePattern.matches(in: text, range: NSRange(location: 0, length: source.length)) {
            guard reference.range(at: 1).location != NSNotFound else { return nil }
            let name = source.substring(with: reference.range(at: 1))
            guard let character = entities[name] ?? numeric(name) else { return nil }
            read += source.substring(with: NSRange(location: position, length: reference.range.location - position))
            read += character
            position = reference.range.location + reference.range.length
        }
        return read + source.substring(from: position)
    }

    /// The character of a numeric reference (`#33`, `#x21`), which `referencePattern` holds to
    /// ASCII digits.
    private static func numeric(_ name: String) -> String? {
        var code: UInt32?
        if name.hasPrefix("#x") || name.hasPrefix("#X") {
            code = UInt32(name.dropFirst(2), radix: 16)
        } else if name.hasPrefix("#") {
            code = UInt32(name.dropFirst(1), radix: 10)
        }
        guard let code, let scalar = Unicode.Scalar(code) else { return nil }
        return string([scalar])
    }

    /// The spoiler's reason as one line, or nil: the attribute's value out of `marker` (in double
    /// quotes, single quotes or none), decoded, without the controls that could reorder the text
    /// around it, whitespace collapsed. One that cannot be decoded is dropped.
    private static func reason(_ marker: NSTextCheckingResult, in attributes: String) -> String? {
        let value = (2...4).map { marker.range(at: $0) }.first { $0.location != NSNotFound && $0.length > 0 }
        guard let value, let raw = decoded((attributes as NSString).substring(with: value)) else { return nil }
        return raw.unicodeScalars.filter { !isReorderingControl($0) }
            .split(whereSeparator: \.properties.isWhitespace)
            .map { string($0) }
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
        let whole = NSRange(location: 0, length: (body as NSString).length)
        guard replyFallbackStart.firstMatch(in: body, range: whole) != nil else { return body }
        let lines = body.unicodeScalars.split(separator: "\n", omittingEmptySubsequences: false)
            .drop(while: { $0.first == ">" })
        let blank = lines.first?.allSatisfy(\.properties.isWhitespace) == true
        return (blank ? lines.dropFirst() : lines).map { string($0) }.joined(separator: "\n")
    }
}
