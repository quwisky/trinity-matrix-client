package dev.trinityproject.trinity;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class RendererRecoveriesTest {
    private static final long MINUTE = 60_000;

    @Test
    public void allowsThreeRecoveriesWithinFiveMinutes() {
        RendererRecoveries recoveries = new RendererRecoveries();

        assertTrue(recoveries.tryRecover(0));
        assertTrue(recoveries.tryRecover(MINUTE));
        assertTrue(recoveries.tryRecover(2 * MINUTE));
        assertFalse(recoveries.tryRecover(3 * MINUTE));
    }

    @Test
    public void stopsALoopWhoseRendererDiesMoreThanThirtySecondsAfterEachReload() {
        RendererRecoveries recoveries = new RendererRecoveries();

        assertTrue(recoveries.tryRecover(0));
        assertTrue(recoveries.tryRecover(40_000));
        assertTrue(recoveries.tryRecover(80_000));
        assertFalse(recoveries.tryRecover(120_000));
    }

    @Test
    public void recoversAgainOnceOldRecoveriesAreFiveMinutesPast() {
        RendererRecoveries recoveries = new RendererRecoveries();
        recoveries.tryRecover(0);
        recoveries.tryRecover(MINUTE);
        recoveries.tryRecover(2 * MINUTE);

        assertTrue(recoveries.tryRecover(5 * MINUTE));
        assertFalse(recoveries.tryRecover(5 * MINUTE + 1));
    }
}
