package dev.trinityproject.trinity.push

import org.json.JSONObject

/**
 * A message's text for a notification, with each spoiler replaced by its label and a reply's
 * fallback quote left out. The plain `body` holds a spoiler's text unhidden; only
 * `formatted_body` says which part is one. Mirrors `spoilerSafeText` in libs/util/matrix and,
 * line for line, `PushSpoilerText` in the TrinityPush Swift package; change both together.
 *
 * It reads the HTML without a parser, so it accepts only markup it can follow (every tag
 * closed in order, known character references) and otherwise shows the label alone.
 */
internal object PushSpoilerText {
    private const val ATTRIBUTE = "data-mx-spoiler"
    private val TAG = Regex("<(/?)([A-Za-z][A-Za-z0-9-]*)([^<>]*)>")
    private val REASON = Regex(
        """data-mx-spoiler\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=/]+))""",
        RegexOption.IGNORE_CASE,
    )

    /** How a rich-reply fallback opens: `> <@user:server> …`, or `> * <@user:server> …`. */
    private val REPLY_FALLBACK_START = Regex("""^> (?:\* )?<@[^>\s:]+:[^>\s]+>""")
    private val LINE_BREAK = Regex("[ \t]*\n[ \t\n\r]*")
    private val VOID = setOf("br", "hr", "img", "wbr")
    private val BLOCKS =
        setOf("p", "div", "li", "blockquote", "pre", "tr", "details", "h1", "h2", "h3", "h4", "h5", "h6")
    private val CELLS = setOf("td", "th", "summary")

    /** Not text the timeline shows: the quote of a reply, and what the sanitizer drops whole. */
    private val DROPPED = setOf("mx-reply", "script", "style")
    private val ENTITIES =
        mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to "\u00A0")

    /** The text of [content], or null when it has none. An edit is read from its new content. */
    fun of(content: JSONObject, text: PushText): String? {
        val edited = content.optJSONObject("m.new_content")
        // An edit event's own body opens with `* `, which hides a reply's quote from the strip.
        val plain = (edited?.let { PushRenderRules.stringOrNull(it, "body") }
            ?: PushRenderRules.stringOrNull(content, "body"))?.let(::stripReplyFallback)
        val html = listOfNotNull(content, edited)
            .mapNotNull { PushRenderRules.stringOrNull(it, "formatted_body") }
            .firstOrNull { it.contains(ATTRIBUTE, ignoreCase = true) }
            ?: return plain
        return labelled(html, text) ?: plain
    }

    /**
     * [html] as text with each spoiler labelled; the label alone when the markup cannot be
     * followed; null when no element is a spoiler (the message only writes about the attribute).
     */
    private fun labelled(html: String, text: PushText): String? {
        val shown = StringBuilder()
        val open = ArrayList<String>()
        // How many elements were open when the hidden one (a spoiler or a dropped one) opened.
        var hiddenFrom: Int? = null
        var spoilers = 0
        var position = 0
        for (tag in TAG.findAll(html)) {
            val between = decoded(html.substring(position, tag.range.first)) ?: return text.spoiler
            position = tag.range.last + 1
            val hidden = hiddenFrom != null
            if (!hidden) shown.append(between)
            val name = tag.groupValues[2].lowercase()
            if (tag.groupValues[1].isNotEmpty()) {
                if (open.removeLastOrNull() != name) return text.spoiler
                if (open.size == hiddenFrom) hiddenFrom = null
                if (hiddenFrom == null) shown.append(separatorAfter(name))
                continue
            }
            val attributes = tag.groupValues[3]
            val spoiler = attributes.contains(ATTRIBUTE, ignoreCase = true)
            if (!hidden) {
                if (name in BLOCKS) shown.append("\n")
                if (spoiler) {
                    spoilers += 1
                    shown.append(text.spoilerLabel(reason(attributes)))
                }
                if (name == "br") shown.append("\n")
            }
            if (name in VOID) continue
            if (!hidden && (spoiler || name in DROPPED)) hiddenFrom = open.size
            open.add(name)
        }
        // An element never closed stays open to the end, as in the timeline.
        val rest = decoded(html.substring(position)) ?: return text.spoiler
        if (hiddenFrom == null) shown.append(rest)
        if (spoilers == 0) return null
        // One break between lines, with no space at the end of one.
        return shown.toString().replace(LINE_BREAK, "\n")
    }

    /** What keeps a closed element's text apart from the text after it. */
    private fun separatorAfter(name: String): String = when (name) {
        in BLOCKS -> "\n"
        in CELLS -> " "
        else -> ""
    }

    /** [text] with its character references read; null with one it does not know or a bare `<`. */
    private fun decoded(text: String): String? {
        if (text.contains("<")) return null
        val parts = text.split("&")
        val read = StringBuilder(parts[0])
        for (part in parts.drop(1)) {
            val end = part.indexOf(';')
            if (end < 0) return null
            val name = part.substring(0, end)
            read.append(ENTITIES[name] ?: numeric(name) ?: return null)
            read.append(part.substring(end + 1))
        }
        return read.toString()
    }

    /** The character of a numeric reference (`#33`, `#x21`), or null. */
    private fun numeric(name: String): String? {
        val code = when {
            name.startsWith("#x", ignoreCase = true) -> name.drop(2).toIntOrNull(16)
            name.startsWith("#") -> name.drop(1).toIntOrNull(10)
            else -> null
        }
        if (code == null || !Character.isValidCodePoint(code) || code in 0xD800..0xDFFF) return null
        return String(Character.toChars(code))
    }

    /**
     * The spoiler's reason as one line, or null: decoded, without the controls that could
     * reorder the text around it, whitespace collapsed. One that cannot be decoded is dropped.
     */
    private fun reason(attributes: String): String? {
        val value = REASON.find(attributes)?.groupValues?.drop(1)?.firstOrNull { it.isNotEmpty() }
        val raw = value?.let(::decoded) ?: return null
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
