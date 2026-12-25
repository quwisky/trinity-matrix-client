package dev.trinityproject.trinity.push

import org.json.JSONObject

/**
 * A message's text for a notification, with each spoiler replaced by its label and a reply's
 * fallback quote left out. The plain `body` holds a spoiler's text unhidden; only
 * `formatted_body` says which part is one. Mirrors `spoilerSafeText` in libs/util/matrix and,
 * line for line, `PushSpoilerText` in the TrinityPush Swift package; change both together.
 *
 * It reads the HTML without a parser, so it accepts only markup it can follow (permitted elements, every
 * tag closed in order, known character references) and otherwise shows the label alone.
 */
internal object PushSpoilerText {
    private const val MARKER = "data-mx-spoiler"

    /** The longest HTML the scan reads, in UTF-16 units: far past a message someone wrote. */
    private const val MAX_HTML_LENGTH = 16_384

    // ASCII classes and no case folding, so java.util.regex and ICU (Swift) read them alike.
    // Each pattern is linear: every quantifier is possessive, so none gives back what it took,
    // and a search either starts where a `<` or `&` stands or is held to one place (`\A`, `\G`).
    private const val SPACE = """[ \t\n\f\r]"""
    private const val ATTRIBUTE =
        """[ \t\n\f\r]++([^ \t\n\f\r"'<>=/]++)(?:[ \t\n\f\r]*+=[ \t\n\f\r]*+(?:"([^"]*+)"|'([^']*+)'|([^ \t\n\f\r"'<>=]++)))?+"""
    private val TAG = Regex("<(/?)([A-Za-z][A-Za-z0-9-]*+)([^<>]*+)>")

    /** One attribute after another from the start: `\G` holds each to where the last one ended. */
    private val ATTRIBUTE_PATTERN = Regex("""\G$ATTRIBUTE""")

    /** Everything between a tag's name and its `>`: a `>` inside a quoted value does not fit. */
    private val ATTRIBUTES = Regex("""\A(?:$ATTRIBUTE)*+$SPACE*+/?\z""")

    /** A character reference, or a `&` or `<` that is none and no tag (no first group). */
    private val REFERENCE = Regex("&(#[0-9]{1,7}+|#[xX][0-9A-Fa-f]{1,6}+|[A-Za-z][A-Za-z0-9]*+);|[&<]")

    /** How a rich-reply fallback opens: `> <@user:server> …`, or `> * <@user:server> …`. */
    private val REPLY_FALLBACK_START = Regex("""\A> (?:\* )?<@[^> \t\n\f\r:]++:[^> \t\n\f\r]++>""")

    /** The quote of a reply: not text the timeline shows. */
    private const val REPLY = "mx-reply"
    private val VOID = setOf("br", "hr", "img")
    private val BLOCKS =
        setOf("p", "div", "li", "blockquote", "pre", "tr", "details", "h1", "h2", "h3", "h4", "h5", "h6")
    private val CELLS = setOf("td", "th", "summary")

    /**
     * The elements a Matrix message may hold (MATRIX_ALLOWED_TAGS in libs/util/matrix), and the
     * reply quote. Any other could change how a browser reads the text after it.
     */
    private val PERMITTED = VOID + BLOCKS + CELLS + setOf(
        REPLY, "a", "b", "caption", "code", "del", "em", "font", "i", "ol", "s", "span", "strike",
        "strong", "sub", "sup", "table", "tbody", "thead", "u", "ul",
    )
    private val ENTITIES =
        mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to "\u00A0")

    /** The text of [content], or null when it has none. An edit is read from its new content. */
    fun of(content: JSONObject, text: PushText): String? {
        val relation = content.optJSONObject("m.relates_to")
        val edits = relation?.let { PushRenderRules.stringOrNull(it, "rel_type") } == "m.replace"
        val edited = if (edits) content.optJSONObject("m.new_content") else null
        val message = edited ?: content
        val html = PushRenderRules.stringOrNull(message, "formatted_body")
        if (html != null && mentionsMarker(html)) return labelled(html, text)
        // The new content marks no spoiler, but the text it replaces for older clients does.
        if (edited != null && PushRenderRules.stringOrNull(content, "formatted_body")?.let(::mentionsMarker) == true) {
            return text.spoiler
        }
        val body = PushRenderRules.stringOrNull(message, "body")
            ?: PushRenderRules.stringOrNull(content, "body")
            ?: return null
        // An edit does not say whether the message it replaces was a reply, and a quote may hold a spoiler.
        val reply = edits || relation?.optJSONObject("m.in_reply_to") != null
        return if (reply) stripReplyFallback(body) else body
    }

    /** Whether [html] names the attribute anywhere, in any ASCII case: a cheap test, no parsing. */
    private fun mentionsMarker(html: String): Boolean = html.lowercase().contains(MARKER)

    /**
     * [html], which names the spoiler attribute, as text with each spoiler labelled. The label
     * alone when it is too long, cannot be followed or no element turns out to be a spoiler: the
     * plain body is never shown instead, since it may hold what the scan missed.
     */
    private fun labelled(html: String, text: PushText): String {
        if (html.length > MAX_HTML_LENGTH) return text.spoiler
        val shown = StringBuilder()
        val open = ArrayList<String>()
        // How many elements were open when the hidden one (a spoiler or the reply quote) opened.
        var hiddenFrom: Int? = null
        var spoilers = 0
        var position = 0
        for (tag in TAG.findAll(html)) {
            val between = decoded(html.substring(position, tag.range.first)) ?: return text.spoiler
            position = tag.range.last + 1
            val name = tag.groupValues[2].lowercase()
            val attributes = tag.groupValues[3]
            if (name !in PERMITTED || !ATTRIBUTES.containsMatchIn(attributes)) return text.spoiler
            val hidden = hiddenFrom != null
            if (!hidden) shown.append(between)
            if (tag.groupValues[1].isNotEmpty()) {
                if (open.removeLastOrNull() != name) return text.spoiler
                if (open.size == hiddenFrom) hiddenFrom = null
                if (hiddenFrom == null) shown.append(separatorAfter(name))
                continue
            }
            val spoiler = ATTRIBUTE_PATTERN.findAll(attributes).firstOrNull { it.groupValues[1].lowercase() == MARKER }
            // One inside the reply quote counts too: the message has a spoiler, so its body is not shown.
            if (spoiler != null) spoilers += 1
            if (!hidden) {
                if (name in BLOCKS) shown.append("\n")
                if (spoiler != null) shown.append(text.spoilerLabel(reason(spoiler.groupValues.drop(2))))
                if (name == "br") shown.append("\n")
            }
            if (name in VOID) continue
            if (!hidden && (spoiler != null || name == REPLY)) hiddenFrom = open.size
            open.add(name)
        }
        // An element never closed stays open to the end, as in the timeline.
        val rest = decoded(html.substring(position)) ?: return text.spoiler
        if (hiddenFrom == null) shown.append(rest)
        if (spoilers == 0) return text.spoiler
        // One break between lines, with no space at the end of one.
        return shown.split("\n").map { it.trim(' ', '\t', '\r') }.filter { it.isNotEmpty() }.joinToString("\n")
    }

    /** What keeps a closed element's text apart from the text after it. */
    private fun separatorAfter(name: String): String = when (name) {
        in BLOCKS -> "\n"
        in CELLS -> " "
        else -> ""
    }

    /** [text] with its character references read; null with one it does not know or a bare `<`. */
    private fun decoded(text: String): String? {
        val read = StringBuilder()
        var position = 0
        for (reference in REFERENCE.findAll(text)) {
            val name = reference.groups[1]?.value ?: return null
            read.append(text, position, reference.range.first)
            read.append(ENTITIES[name] ?: numeric(name) ?: return null)
            position = reference.range.last + 1
        }
        return read.append(text, position, text.length).toString()
    }

    /** The character of a numeric reference (`#33`, `#x21`), which REFERENCE holds to ASCII digits. */
    private fun numeric(name: String): String? {
        val code = when {
            name.startsWith("#x") || name.startsWith("#X") -> name.substring(2).toInt(16)
            name.startsWith("#") -> name.substring(1).toInt(10)
            else -> return null
        }
        if (!Character.isValidCodePoint(code) || code in 0xD800..0xDFFF) return null
        return String(Character.toChars(code))
    }

    /**
     * The spoiler's reason as one line, or null: the attribute's value out of [values] (in double
     * quotes, single quotes or none), decoded, without the controls that could reorder the text
     * around it, whitespace collapsed. One that cannot be decoded is dropped.
     */
    private fun reason(values: List<String>): String? {
        val raw = values.firstOrNull { it.isNotEmpty() }?.let(::decoded) ?: return null
        return raw.filterNot(::isReorderingControl)
            .map { if (PushRenderRules.isUnicodeWhiteSpace(it)) ' ' else it }
            .joinToString("")
            .split(" ")
            .filter { it.isNotEmpty() }
            .joinToString(" ")
    }

    /** C0 and C1 controls other than whitespace, and the bidi marks, embeddings and isolates. */
    private fun isReorderingControl(char: Char): Boolean = when (char.code) {
        in 0x0000..0x0008, in 0x000E..0x001F, in 0x007F..0x0084, in 0x0086..0x009F, 0x061C,
        0x200E, 0x200F, in 0x202A..0x202E, in 0x2066..0x2069 -> true
        else -> false
    }

    /** [body] without the leading `> …` quote lines of a reply and the blank line after them. */
    private fun stripReplyFallback(body: String): String {
        if (!REPLY_FALLBACK_START.containsMatchIn(body)) return body
        val lines = body.split("\n").dropWhile { it.startsWith(">") }
        val blank = lines.firstOrNull()?.all(PushRenderRules::isUnicodeWhiteSpace) == true
        return (if (blank) lines.drop(1) else lines).joinToString("\n")
    }
}
