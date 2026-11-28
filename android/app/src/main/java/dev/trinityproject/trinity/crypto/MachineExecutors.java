package dev.trinityproject.trinity.crypto;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * One background thread per machine (user and device), so a stuck machine holds up only its
 * own calls, each with a bounded queue, and at most a fixed number of machines. Idle threads end
 * after a while and come back on demand; a machine is forgotten when it is retired (its store
 * deleted). A machine is keyed by its store directory below `crypto/` (see {@link CryptoStores}).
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

        Machine(String userId, String deviceId, ThreadPoolExecutor executor) {
            this.userId = userId;
            this.deviceId = deviceId;
            this.executor = executor;
        }
    }

    private final Map<String, Machine> machines = new HashMap<>();
    /** Stores the sweep is deleting with no machine open: none may open until it is done. */
    private final java.util.Set<String> sweeping = new java.util.HashSet<>();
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

    /**
     * Runs `task` after the machine's earlier tasks. Only a task that `opens` the machine (an
     * `init`) starts a thread for one that is not open: a late call after a deletion must not
     * bring a forgotten machine back and use up a place.
     */
    synchronized Submitted submit(String userId, String deviceId, boolean opens, Runnable task) {
        String key = key(userId, deviceId);
        Machine machine = machines.get(key);
        if (machine == null) {
            if (!opens) return Submitted.NOT_OPEN;
            if (sweeping.contains(key)) return Submitted.DELETING;
            if (machines.size() >= maxMachines) return Submitted.TOO_MANY_MACHINES;
            machine = open(key, userId, deviceId);
        }
        try {
            machine.executor.execute(task);
            return Submitted.OK;
        } catch (RejectedExecutionException full) {
            return Submitted.QUEUE_FULL;
        }
    }

    private Machine open(String key, String userId, String deviceId) {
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
        Machine machine = new Machine(userId, deviceId, executor);
        machines.put(key, machine);
        return machine;
    }

    synchronized boolean isOpen(String key) {
        return machines.containsKey(key);
    }

    /**
     * Runs `task` (closing the machine and deleting its store) after the machine's earlier calls,
     * then forgets the machine once it has run, whether it worked or threw. With no machine open
     * it runs on a thread opened for it, never under this monitor (it may wait on the Keystore),
     * and an `init` meanwhile waits behind it. False when the task threw or did not finish within
     * `timeoutMs` (a call that never returns): it then still runs once that call does.
     */
    boolean retire(String userId, String deviceId, Runnable task, long timeoutMs) throws InterruptedException {
        String key = key(userId, deviceId);
        FutureTask<Void> retirement;
        synchronized (this) {
            Machine machine = machines.get(key);
            if (machine == null) machine = open(key, userId, deviceId);
            Machine retired = machine;
            retirement = new FutureTask<>(() -> {
                try {
                    task.run();
                } finally {
                    forget(key, retired);
                }
            }, null);
            try {
                machine.executor.execute(retirement);
            } catch (RejectedExecutionException full) {
                return false;
            }
        }
        return finished(retirement, timeoutMs);
    }

    /**
     * Closes every machine with `close` on its own thread after its earlier calls, then forgets
     * them all. False when any did not close within `timeoutMs` in total.
     */
    boolean retireAll(Close close, long timeoutMs) throws InterruptedException {
        List<FutureTask<Void>> closing = new ArrayList<>();
        Map<String, Machine> all;
        synchronized (this) {
            all = new HashMap<>(machines);
            for (Machine machine : all.values()) {
                FutureTask<Void> task = new FutureTask<>(() -> close.close(machine.userId, machine.deviceId), null);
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
        for (Map.Entry<String, Machine> entry : all.entrySet()) forget(entry.getKey(), entry.getValue());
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

    private synchronized void forget(String key, Machine machine) {
        if (machines.get(key) == machine) {
            machines.remove(key);
            // Calls queued meanwhile still run; none is dropped unanswered.
            machine.executor.shutdown();
        }
    }

    private static boolean finished(FutureTask<Void> task, long timeoutMs) throws InterruptedException {
        try {
            task.get(timeoutMs, TimeUnit.MILLISECONDS);
            return true;
        } catch (ExecutionException | TimeoutException error) {
            return false;
        }
    }
}
