package dev.trinityproject.trinity.crypto;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class TrinityCryptoPluginTest {

    @Test
    public void theAppRunsFromThePluginsLoadUntilItsBridgeIsDestroyed() {
        TrinityCryptoPlugin plugin = new TrinityCryptoPlugin();
        assertFalse(TrinityCryptoPlugin.appRuns());

        plugin.load();
        assertTrue(TrinityCryptoPlugin.appRuns());

        plugin.handleOnDestroy();
        assertFalse(TrinityCryptoPlugin.appRuns());
    }
}
