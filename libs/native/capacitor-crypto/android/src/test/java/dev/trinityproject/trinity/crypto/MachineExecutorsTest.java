package dev.trinityproject.trinity.crypto;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;

public class MachineExecutorsTest {

    @Test
    public void aStuckMachineHoldsUpOnlyItsOwnCallsAndItsQueueIsBounded() throws Exception {
        MachineExecutors executors = new MachineExecutors(2, 8);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch other = new CountDownLatch(1);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", true, () -> await(release)));
        // Running one, two waiting: the third is refused.
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", true, () -> {}));
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", true, () -> {}));
        assertEquals(MachineExecutors.Submitted.QUEUE_FULL, executors.submit("@a:x", "D", true, () -> {}));
        // Another machine (here the same user's other device) runs meanwhile.
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "E", true, other::countDown));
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
            executors.submit("@a:x", "D", true, () -> order.append(n));
        }
        executors.submit("@a:x", "D", true, done::countDown);
        assertTrue(done.await(5, TimeUnit.SECONDS));
        assertEquals("01234", order.toString());
    }

    @Test
    public void theNumberOfMachinesIsCappedAndARetiredMachineFreesItsPlace() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 2);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", true, () -> {}));
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@b:x", "D", true, () -> {}));
        assertEquals(MachineExecutors.Submitted.TOO_MANY_MACHINES, executors.submit("@c:x", "D", true, () -> {}));
        assertTrue(executors.retire("@a:x", "D", () -> {}, 5000));
        assertFalse(executors.isOpen(MachineExecutors.key("@a:x", "D")));
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@c:x", "D", true, () -> {}));
    }

    @Test
    public void onlyAnInitOpensAMachineSoALateCallCannotBringOneBack() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 1);
        AtomicBoolean ran = new AtomicBoolean();
        assertEquals(MachineExecutors.Submitted.NOT_OPEN, executors.submit("@a:x", "D", false, () -> ran.set(true)));
        assertFalse(executors.isOpen(MachineExecutors.key("@a:x", "D")));
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", true, () -> {}));
        assertTrue(executors.retire("@a:x", "D", () -> {}, 5000));
        // A late poll for the deleted machine: refused, and the one place stays free.
        assertEquals(MachineExecutors.Submitted.NOT_OPEN, executors.submit("@a:x", "D", false, () -> ran.set(true)));
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@b:x", "D", true, () -> {}));
        assertFalse(ran.get());
    }

    @Test
    public void retiringWaitsForEarlierCallsAndReportsAStuckOne() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 8);
        CountDownLatch release = new CountDownLatch(1);
        executors.submit("@a:x", "D", true, () -> await(release));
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
        executors.submit("@a:x", "D", true, () -> {});
        List<String> swept = new ArrayList<>();
        assertFalse(executors.ifIdle(MachineExecutors.key("@a:x", "D"), () -> swept.add("a")));
        assertTrue(executors.ifIdle(MachineExecutors.key("@b:x", "D"), () -> swept.add("b")));
        assertEquals(List.of("b"), swept);
    }

    @Test
    public void retiringAllClosesEveryMachineAndForgetsThem() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 8);
        executors.submit("@a:x", "D", true, () -> {});
        executors.submit("@b:x", "E", true, () -> {});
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

    @Test
    public void aStuckDeletionOfAClosedMachineHoldsUpNoOtherMachine() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 8);
        CountDownLatch deleting = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        // No machine open: the deletion (a hung Keystore) still must not run under the monitor.
        Thread retiring = new Thread(() -> {
            try {
                executors.retire("@n:x", "D", () -> {
                    deleting.countDown();
                    await(release);
                }, 10_000);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        });
        retiring.start();
        assertTrue(deleting.await(5, TimeUnit.SECONDS));
        CountDownLatch other = new CountDownLatch(1);
        Thread submitting = new Thread(() -> executors.submit("@b:x", "E", true, other::countDown));
        submitting.start();
        submitting.join(2000);
        assertFalse("submit returned while the deletion is stuck", submitting.isAlive());
        assertTrue(other.await(5, TimeUnit.SECONDS));
        // A call for the machine being deleted waits behind the deletion, then is settled
        // without running: its store is gone.
        AtomicBoolean ran = new AtomicBoolean();
        CountDownLatch settled = new CountDownLatch(1);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@n:x", "D", true, () -> ran.set(true), settled::countDown));
        release.countDown();
        retiring.join(5000);
        assertTrue(settled.await(5, TimeUnit.SECONDS));
        assertFalse(ran.get());
    }

    @Test
    public void failedOrSlowDeletionsOfClosedMachinesNeverUseUpThePlaces() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 16);
        for (int i = 0; i < 20; i++) {
            // A SecurityException from a file call, a ProviderException from the Keystore.
            assertFalse(executors.retire("@n:x", "D" + i, () -> {
                throw new SecurityException("denied");
            }, 5000));
        }
        // A deletion that outlasts the wait is forgotten once it does finish.
        CountDownLatch slow = new CountDownLatch(1);
        assertFalse(executors.retire("@slow:x", "D", () -> await(slow), 50));
        slow.countDown();
        for (int i = 0; i < 100 && executors.isOpen(MachineExecutors.key("@slow:x", "D")); i++) Thread.sleep(20);
        assertFalse(executors.isOpen(MachineExecutors.key("@slow:x", "D")));
        CountDownLatch ran = new CountDownLatch(1);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", true, ran::countDown));
        assertTrue(ran.await(5, TimeUnit.SECONDS));
    }

    @Test
    public void aStuckSweepDeletionHoldsUpNoSubmitAndKeepsItsStoreFromOpening() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 8);
        String key = MachineExecutors.key("@n:x", "D");
        CountDownLatch deleting = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        boolean[] swept = { false };
        Thread sweeping = new Thread(() -> swept[0] = executors.ifIdle(key, () -> {
            deleting.countDown();
            await(release);
        }));
        sweeping.start();
        assertTrue(deleting.await(5, TimeUnit.SECONDS));
        CountDownLatch other = new CountDownLatch(1);
        Thread submitting = new Thread(() -> executors.submit("@b:x", "E", true, other::countDown));
        submitting.start();
        submitting.join(2000);
        assertFalse("submit returned while the sweep is stuck", submitting.isAlive());
        assertTrue(other.await(5, TimeUnit.SECONDS));
        assertEquals(MachineExecutors.Submitted.DELETING, executors.submit("@n:x", "D", true, () -> {}));
        assertFalse("one sweep at a time per store", executors.ifIdle(key, () -> {}));
        release.countDown();
        sweeping.join(5000);
        assertTrue(swept[0]);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@n:x", "D", true, () -> {}));
    }

    @Test
    public void callsQueuedBehindARetirementAreSettledWithoutRunningAndANewInitGetsAFreshThread() throws Exception {
        MachineExecutors executors = new MachineExecutors(16, 8);
        CountDownLatch hold = new CountDownLatch(1);
        AtomicBoolean deleted = new AtomicBoolean();
        Thread[] old = new Thread[1];
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", true, () -> {
            old[0] = Thread.currentThread();
            await(hold);
        }));
        Thread retiring = new Thread(() -> {
            try {
                executors.retire("@a:x", "D", () -> deleted.set(true), 10_000);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        });
        retiring.start();
        while (!executors.queued(MachineExecutors.key("@a:x", "D"), 1)) Thread.sleep(5);
        AtomicInteger ranAfter = new AtomicInteger();
        CountDownLatch settled = new CountDownLatch(10);
        for (int i = 0; i < 10; i++) {
            assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", i == 0, () -> ranAfter.incrementAndGet(), settled::countDown));
        }
        hold.countDown();
        retiring.join(5000);
        assertTrue(settled.await(5, TimeUnit.SECONDS));
        assertEquals("nothing queued behind the deletion ran", 0, ranAfter.get());
        assertTrue(deleted.get());

        // An init after the retirement: a fresh thread, after the deletion and every settled call.
        CountDownLatch init = new CountDownLatch(1);
        Thread[] fresh = new Thread[1];
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", true, () -> {
            fresh[0] = Thread.currentThread();
            init.countDown();
        }));
        assertTrue(init.await(5, TimeUnit.SECONDS));
        assertNotSame(old[0], fresh[0]);
    }

    @Test
    public void deletionsOfClosedStoresDoNotCountAgainstTheCapAndInitsCannotPassIt() throws Exception {
        MachineExecutors executors = new MachineExecutors(8, 2);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@a:x", "D", true, () -> {}));
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@b:x", "D", true, () -> {}));
        // At the cap, a deletion of a never-opened store still runs.
        AtomicBoolean ran = new AtomicBoolean();
        assertTrue(executors.retire("@n:x", "D", () -> ran.set(true), 5000));
        assertTrue(ran.get());
        // Stuck deletions occupy no place either.
        CountDownLatch release = new CountDownLatch(1);
        for (int i = 0; i < 5; i++) assertFalse(executors.retire("@s:x", "D" + i, () -> await(release), 10));
        assertEquals(MachineExecutors.Submitted.TOO_MANY_MACHINES, executors.submit("@c:x", "D", true, () -> {}));
        assertTrue(executors.retire("@a:x", "D", () -> {}, 5000));
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@c:x", "D", true, () -> {}));
        assertEquals(MachineExecutors.Submitted.TOO_MANY_MACHINES, executors.submit("@d:x", "D", true, () -> {}));
        release.countDown();
    }

    @Test
    public void noTwoThreadsEverWorkOnTheSameStore() throws Exception {
        MachineExecutors executors = new MachineExecutors(64, 8);
        String[] users = { "@a:x", "@b:x", "@c:x" };
        java.util.Map<String, AtomicInteger> inFlight = new java.util.concurrent.ConcurrentHashMap<>();
        AtomicBoolean overlap = new AtomicBoolean();
        java.util.Random random = new java.util.Random(7);
        java.util.concurrent.ExecutorService drivers = java.util.concurrent.Executors.newFixedThreadPool(6);
        List<java.util.concurrent.Future<?>> done = new ArrayList<>();
        for (int round = 0; round < 200; round++) {
            String user = users[random.nextInt(users.length)];
            String key = MachineExecutors.key(user, "D");
            int op = random.nextInt(4);
            long sleep = random.nextInt(3);
            Runnable work = () -> {
                AtomicInteger count = inFlight.computeIfAbsent(key, k -> new AtomicInteger());
                if (count.incrementAndGet() > 1) overlap.set(true);
                try {
                    Thread.sleep(sleep);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
                count.decrementAndGet();
            };
            done.add(drivers.submit(() -> {
                switch (op) {
                    case 0:
                    case 1:
                        executors.submit(user, "D", op == 0, work);
                        break;
                    case 2:
                        try {
                            executors.retire(user, "D", work, 2000);
                        } catch (InterruptedException ignored) {
                            Thread.currentThread().interrupt();
                        }
                        break;
                    default:
                        executors.ifIdle(key, work);
                }
            }));
        }
        for (java.util.concurrent.Future<?> future : done) future.get(30, TimeUnit.SECONDS);
        drivers.shutdown();
        // Let queued work finish.
        for (String user : users) executors.retire(user, "D", () -> {}, 5000);
        assertFalse("two threads worked on one store at once", overlap.get());
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await(5, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }
}
