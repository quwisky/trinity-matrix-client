package dev.trinityproject.trinity.crypto;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;

public class MachineExecutorsTest {

    @Test
    public void aStuckMachineHoldsUpOnlyItsOwnCallsAndItsQueueIsBounded() throws Exception {
        MachineExecutors executors = new MachineExecutors(2, 8);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch other = new CountDownLatch(1);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", () -> await(release)));
        // Running one, two waiting: the third is refused.
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", () -> {}));
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", () -> {}));
        assertEquals(MachineExecutors.Submitted.QUEUE_FULL, executors.submit("@a:x", "D", () -> {}));
        // Another machine (here the same user's other device) runs meanwhile.
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "E", other::countDown));
        assertTrue(other.await(5, TimeUnit.SECONDS));
        release.countDown();
    }

    @Test
    public void callsOfOneMachineRunInOrder() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 8);
        StringBuffer order = new StringBuffer();
        CountDownLatch done = new CountDownLatch(1);
        for (int i = 0; i < 5; i++) {
            int n = i;
            executors.submit("@a:x", "D", () -> order.append(n));
        }
        executors.submit("@a:x", "D", done::countDown);
        assertTrue(done.await(5, TimeUnit.SECONDS));
        assertEquals("01234", order.toString());
    }

    @Test
    public void theNumberOfMachinesIsCappedAndARetiredMachineFreesItsPlace() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 2);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", () -> {}));
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@b:x", "D", () -> {}));
        assertEquals(MachineExecutors.Submitted.TOO_MANY_MACHINES, executors.submit("@c:x", "D", () -> {}));
        assertTrue(executors.retire("@a:x", "D", () -> {}, 5000));
        assertFalse(executors.isOpen(MachineExecutors.key("@a:x", "D")));
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@c:x", "D", () -> {}));
    }

    @Test
    public void retiringWaitsForEarlierCallsAndReportsAStuckOne() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 8);
        CountDownLatch release = new CountDownLatch(1);
        executors.submit("@a:x", "D", () -> await(release));
        AtomicBoolean deleted = new AtomicBoolean();
        // The stuck call never finishes in time: the retirement reports failure and keeps the machine.
        assertFalse(executors.retire("@a:x", "D", () -> deleted.set(true), 100));
        assertTrue(executors.isOpen(MachineExecutors.key("@a:x", "D")));
        release.countDown();
        // A machine with nothing open runs the task at once.
        AtomicBoolean ran = new AtomicBoolean();
        assertTrue(executors.retire("@n:x", "D", () -> ran.set(true), 100));
        assertTrue(ran.get());
    }

    @Test
    public void onlyAnIdleStoreIsHandedToTheSweep() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 8);
        executors.submit("@a:x", "D", () -> {});
        List<String> swept = new ArrayList<>();
        assertFalse(executors.ifIdle(MachineExecutors.key("@a:x", "D"), () -> swept.add("a")));
        assertTrue(executors.ifIdle(MachineExecutors.key("@b:x", "D"), () -> swept.add("b")));
        assertEquals(List.of("b"), swept);
    }

    @Test
    public void retiringAllClosesEveryMachineAndForgetsThem() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 8);
        executors.submit("@a:x", "D", () -> {});
        executors.submit("@b:x", "E", () -> {});
        List<String> closed = new ArrayList<>();
        assertTrue(executors.retireAll((userId, deviceId) -> {
            synchronized (closed) {
                closed.add(userId + "|" + deviceId);
            }
        }, 5000));
        closed.sort(null);
        assertEquals(List.of("@a:x|D", "@b:x|E"), closed);
        assertFalse(executors.isOpen(MachineExecutors.key("@a:x", "D")));
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await(5, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }
}
