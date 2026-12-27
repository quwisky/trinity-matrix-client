package dev.trinityproject.trinity.push

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PagesOnScreenTest {
    private val pages = PagesOnScreen()

    @Test
    fun aProcessThatOnlyReceivesPushesHasNone() {
        assertFalse(pages.any())
    }

    @Test
    fun aStoppedPageIsOffScreenAndARestartedOneIsBack() {
        pages.started()
        assertTrue(pages.any())
        pages.stopped()
        assertFalse(pages.any())
        pages.started()
        assertTrue(pages.any())
    }

    @Test
    fun aPageThatReplacesAnotherStaysOnScreenWhenTheOldOneStops() {
        pages.started()
        pages.started()
        pages.stopped()
        assertTrue(pages.any())
    }

    @Test
    fun aStopWithoutASeenStartIsIgnored() {
        pages.stopped()
        pages.started()
        assertTrue(pages.any())
    }
}
