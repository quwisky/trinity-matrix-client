package dev.trinityproject.trinity.crypto;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * One background thread per machine (user and device), so a stuck machine holds up only its
 * own calls, each with a bounded queue, and at most a fixed number of machines. Idle threads end
 * after a while and come back on demand. A machine is keyed by its store directory below
 * `crypto/` (see {@link CryptoStores}).
 *
 * A retirement (closing the machine, deleting its store) is the last task its thread runs: when
 * it ends, the calls queued behind it are settled without running and the machine is forgotten,
 * both under this monitor, so a later `init` always gets a fresh thread and no two threads ever
 * work on one store.
 */
final class MachineExecutors {
    static final int QUEUE_CAPACITY = 64;
    /** More accounts than anyone signs in on one phone; each holds a thread and a store. */
    static final int MAX_MACHINES = 16;
    private static final long IDLE_SECONDS = 60;

    enum Submitted { OK, QUEUE_FULL, TOO_MANY_MACHINES, NOT_OPEN, DELETING }

    interface Close {
        void close(String userId, String deviceId);
    }

    private static final class Machine {
        final String userId;
        final String deviceId;
        final ThreadPoolExecutor executor;
        /** Opened only to delete a store that was not open: holds no place under the cap. */
        final boolean deletion;

        Machine(String userId, String deviceId, ThreadPoolExecutor executor, boolean deletion) {
            this.userId = userId;
            this.deviceId = deviceId;
            this.executor = executor;
            this.deletion = deletion;
        }
    }

    /** A call and how to settle it without running it (its machine was retired first). */
    private static final class Call implements Runnable {
        final Runnable task;
        final Runnable retired;

        Call(Runnable task, Runnable retired) {
            this.task = task;
            this.retired = retired;
        }

        @Override
        public void run() {
            task.run();
        }
    }

    private final Map<String, Machine> machines = new HashMap<>();
    /** Stores the sweep is deleting with no machine open: none may open until it is done. */
    private final Set<String> sweeping = new HashSet<>();
    private final int capacity;
    private final int maxMachines;

    MachineExecutors(int capacity, int maxMachines) {
        this.capacity = capacity;
        this.maxMachines = maxMachines;
    }

    /** The machine's store directory relative to `crypto/`. */
    static String key(String userId, String deviceId) {
        return CryptoStores.sha256(userId) + "/" + CryptoStores.sha256(deviceId);
    }

    Submitted submit(String userId, String deviceId, boolean opens, Runnable task) {
        return submit(userId, deviceId, opens, task, () -> {});
    }

    /**
     * Runs `task` after the machine's earlier tasks, or `retired` in its place when a retirement
     * queued before it ends first. Only a task that `opens` the machine (an `init`) starts a
     * thread for one that is not open: a late call after a deletion must not bring a forgotten
     * machine back and use up a place.
     */
    synchronized Submitted submit(String userId, String deviceId, boolean opens, Runnable task, Runnable retired) {
        String key = key(userId, deviceId);
        Machine machine = machines.get(key);
        if (machine == null) {
            if (!opens) return Submitted.NOT_OPEN;
            if (sweeping.contains(key)) return Submitted.DELETING;
            if (places() >= maxMachines) return Submitted.TOO_MANY_MACHINES;
            machine = open(key, userId, deviceId, false);
        }
        try {
            machine.executor.execute(new Call(task, retired));
            return Submitted.OK;
        } catch (RejectedExecutionException full) {
            return Submitted.QUEUE_FULL;
        }
    }

    private int places() {
        int places = 0;
        for (Machine machine : machines.values()) if (!machine.deletion) places++;
        return places;
    }

    private Machine open(String key, String userId, String deviceId, boolean deletion) {
        ThreadPoolExecutor executor = new ThreadPoolExecutor(
            1,
            1,
            IDLE_SECONDS,
            TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(capacity),
            runnable -> {
                Thread thread = new Thread(runnable, "trinity-crypto-machine");
                thread.setDaemon(true);
                return thread;
            }
        );
        executor.allowCoreThreadTimeOut(true);
        Machine machine = new Machine(userId, deviceId, executor, deletion);
        machines.put(key, machine);
        return machine;
    }

    synchronized boolean isOpen(String key) {
        return machines.containsKey(key);
    }

    /** Whether at least `count` tasks wait in the machine's queue (for tests). */
    synchronized boolean queued(String key, int count) {
        Machine machine = machines.get(key);
        return machine != null && machine.executor.getQueue().size() >= count;
    }

    /**
     * Runs `task` (closing the machine and deleting its store) after the machine's earlier calls;
     * then the calls queued behind it are settled and the machine forgotten, whether it worked
     * or threw. With no machine open it runs on a thread opened for it (holding no place under
     * the cap), never under this monitor, as it may wait on the Keystore. False when the task
     * threw, did not finish within `timeoutMs` (a call that never returns: it still runs once
     * that call does), or the store is being swept.
     */
    boolean retire(String userId, String deviceId, Runnable task, long timeoutMs) throws InterruptedException {
        String key = key(userId, deviceId);
        FutureTask<Void> retirement;
        synchronized (this) {
            if (sweeping.contains(key)) return false;
            Machine machine = machines.get(key);
            if (machine == null) machine = open(key, userId, deviceId, true);
            retirement = retirement(key, machine, task);
            try {
                machine.executor.execute(retirement);
            } catch (RejectedExecutionException full) {
                return false;
            }
        }
        return finished(retirement, timeoutMs);
    }

    /** `task`, then the machine's end: queued calls settled and the machine forgotten, atomically. */
    private FutureTask<Void> retirement(String key, Machine machine, Runnable task) {
        return new FutureTask<>(() -> {
            try {
                task.run();
            } finally {
                List<Runnable> left = new ArrayList<>();
                synchronized (this) {
                    machine.executor.getQueue().drainTo(left);
                    machine.executor.shutdown();
                    if (machines.get(key) == machine) machines.remove(key);
                }
                for (Runnable runnable : left) {
                    if (runnable instanceof Call) {
                        ((Call) runnable).retired.run();
                    } else if (runnable instanceof FutureTask) {
                        ((FutureTask<?>) runnable).cancel(false);
                    }
                }
            }
        }, null);
    }

    /**
     * Retires every machine with `close` on its own thread after its earlier calls. False when
     * any did not close within `timeoutMs` in total; such a machine is forgotten once its close
     * runs, or stays when its queue was full.
     */
    boolean retireAll(Close close, long timeoutMs) throws InterruptedException {
        List<FutureTask<Void>> closing = new ArrayList<>();
        synchronized (this) {
            for (Map.Entry<String, Machine> entry : machines.entrySet()) {
                Machine machine = entry.getValue();
                FutureTask<Void> task = retirement(entry.getKey(), machine, () -> close.close(machine.userId, machine.deviceId));
                try {
                    machine.executor.execute(task);
                    closing.add(task);
                } catch (RejectedExecutionException full) {
                    closing.add(null);
                }
            }
        }
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        boolean closed = true;
        for (FutureTask<Void> task : closing) {
            long left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime());
            closed &= task != null && finished(task, Math.max(left, 0));
        }
        return closed;
    }

    /**
     * Runs `delete` for a store with no machine open, while no machine can open; false otherwise.
     * It runs outside this monitor, so a disk that hangs holds up no other machine's calls.
     */
    boolean ifIdle(String key, Runnable delete) {
        synchronized (this) {
            if (machines.containsKey(key) || !sweeping.add(key)) return false;
        }
        try {
            delete.run();
            return true;
        } finally {
            synchronized (this) {
                sweeping.remove(key);
            }
        }
    }

    private static boolean finished(FutureTask<Void> task, long timeoutMs) throws InterruptedException {
        try {
            task.get(timeoutMs, TimeUnit.MILLISECONDS);
            return true;
        } catch (ExecutionException | TimeoutException | CancellationException error) {
            return false;
        }
    }
}
