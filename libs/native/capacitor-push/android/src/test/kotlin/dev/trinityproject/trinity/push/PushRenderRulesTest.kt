package dev.trinityproject.trinity.push

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

/** native/push-render/push-render-cases.json, the fixture the iOS XCTest suite runs too. */
internal fun sharedFixture(): JSONObject = JSONObject(
    // build.gradle passes the fixture's path; the module is no fixed distance from the root.
    File(
        checkNotNull(System.getProperty("trinity.pushRenderCases")) {
            "trinity.pushRenderCases is unset: run this test through Gradle"
        },
    ).readText(),
)

class PushRenderRulesTest {
    @Test
    fun everySharedFixtureCaseRendersAsExpected() {
        val cases = sharedFixture().getJSONArray("cases")
        assertTrue("the fixture has cases", cases.length() > 0)
        for (index in 0 until cases.length()) {
            val case = cases.getJSONObject(index)
            val storedRoom = case.optJSONObject("storedRoom")?.let {
                HandoffRoom(it.getString("name"), it.opt("directUserId") as? String, it.optBoolean("encrypted", true))
            }
            val expected = case.getJSONObject("expected")
            if (expected.has("silent")) {
                assertEquals(
                    case.getString("name"),
                    expected.getBoolean("silent"),
                    PushRenderRules.isSilent(case.optJSONObject("event")),
                )
                continue
            }
            val mode = case.optString("mode", NotificationTextMode.SHOW)
            assertTrue("${case.getString("name")}: unknown mode", mode in NotificationTextMode.ALL)
            val actual = PushRenderRules.render(
                case.optJSONObject("event"),
                storedRoom,
                case.opt("stateRoomName") as? String,
                case.opt("senderName") as? String,
                case.optBoolean("tokenExpired", false),
                mode,
                case.optBoolean("decrypted", false),
                PushText.ENGLISH,
            )
            assertEquals(
                case.getString("name"),
                RenderedNotification(
                    expected.getString("title"),
                    expected.getString("subtitle"),
                    expected.getString("body"),
                ),
                actual,
            )
        }
    }

    @Test
    fun alwaysHideNeverReadsTheEvent() {
        val event = JSONObject()
            .put("type", "m.room.message")
            .put("content", JSONObject().put("msgtype", "m.text").put("body", "Secret plans"))
        assertEquals(
            RenderedNotification("", "", "New message"),
            PushRenderRules.render(
                event,
                HandoffRoom("Team", null),
                "Team",
                "Alice",
                false,
                NotificationTextMode.ALWAYS_HIDE,
                text = PushText.ENGLISH,
            ),
        )
    }

    /**
     * Each of these took seconds while a pattern of the scan rescanned a run: 12 s, 6 s and 20 s.
     * Past its length limit the scan is skipped, so this also holds for patterns not yet written.
     */
    @Test(timeout = 1000)
    fun aLongRunInASpoilerMessageIsReadInLinearTime() {
        val spoiler = "<span data-mx-spoiler>x</span>"
        val long = listOf(
            spoiler + " ".repeat(60_000) + "\nend",
            "data-mx-spoiler<" + "a".repeat(60_000),
            spoiler + "<span a" + " ".repeat(60_000) + ">y</span>",
        )
        for (html in long) {
            val content = JSONObject().put("msgtype", "m.text").put("body", "x").put("formatted_body", html)
            val event = JSONObject().put("type", "m.room.message").put("content", content)
            assertEquals(
                "Spoiler",
                PushRenderRules.render(event, HandoffRoom("Team", null, false), null, "Alice", text = PushText.ENGLISH).body,
            )
        }
    }

    /** The resolvers default to [PushText.ENGLISH] in JVM tests; the app reads the resources. */
    @Test
    fun theEnglishTextEqualsTheStringResources() {
        // Gradle runs a module's unit tests from the module directory.
        val strings = javax.xml.parsers.DocumentBuilderFactory.newInstance().newDocumentBuilder()
            .parse(File("src/main/res/values/strings.xml"))
            .getElementsByTagName("string")
        val resources = (0 until strings.length).map { strings.item(it) as Element }
            .associate { it.getAttribute("name") to it.textContent }
        val english = PushText.ENGLISH
        assertEquals(
            mapOf(
                "trinity_push_messages_channel" to "Messages",
                "trinity_push_new_message" to english.newMessage,
                "trinity_push_expired_token" to english.expiredToken,
                "trinity_push_encrypted_message" to english.encryptedMessage,
                "trinity_push_sent_image" to english.sentImage,
                "trinity_push_sent_video" to english.sentVideo,
                "trinity_push_sent_audio" to english.sentAudio,
                "trinity_push_sent_file" to english.sentFile,
                "trinity_push_shared_location" to english.sharedLocation,
                "trinity_push_sent_sticker" to english.sentSticker,
                "trinity_push_spoiler" to english.spoiler,
                "trinity_push_spoiler_reason" to english.spoilerReason,
            ),
            resources,
        )
    }
}
