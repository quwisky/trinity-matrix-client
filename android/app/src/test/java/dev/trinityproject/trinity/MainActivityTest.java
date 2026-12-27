package dev.trinityproject.trinity;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.Intent;
import org.junit.Test;

public class MainActivityTest {
    private static final int FROM_RECENTS =
        Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY;

    @Test
    public void opensTheNotificationOrLinkThatStartsTheApp() {
        assertFalse(MainActivity.openedBefore(false, Intent.FLAG_ACTIVITY_NEW_TASK, false));
    }

    @Test
    public void doesNotOpenItAgainWhenAndroidRestoresTheApp() {
        assertTrue(MainActivity.openedBefore(true, Intent.FLAG_ACTIVITY_NEW_TASK, false));
        assertTrue(MainActivity.openedBefore(false, FROM_RECENTS, false));
    }

    @Test
    public void keepsAShareNobodyTookYet() {
        assertFalse(MainActivity.openedBefore(true, Intent.FLAG_ACTIVITY_NEW_TASK, true));
    }
}
