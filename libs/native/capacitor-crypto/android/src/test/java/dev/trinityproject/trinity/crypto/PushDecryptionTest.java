package dev.trinityproject.trinity.crypto;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class PushDecryptionTest {
    private static final String USER = "@a:example.org";
    private static final String DEVICE = "DEVICE";
    private static final String ROOM = "!room:example.org";
    private static final String EVENT = "{\"type\":\"m.room.encrypted\",\"sender\":\"@carol:example.org\",\"content\":{\"ciphertext\":\"…\"}}";
    private static final String DECRYPTED = "{\"type\":\"m.room.message\",\"content\":{}}";
    /** Spaced as no serialiser would write it, to see it passed on untouched. */
    private static final String TO_DEVICE = "[ {\"type\":\"m.room.encrypted\",\"sender\":\"@carol:example.org\",\"content\":{}} ]";
    private static final String COUNTS = "{\"signed_curve25519\":50}";
    private static final String RECEIVED = "[{\"result\":{}},{\"result\":false},{\"result\":[{\"type\":0}]}]";
    private static final byte[] AAD = CryptoStores.associatedData(USER, DEVICE);

    @Rule
    public TemporaryFolder folder = new TemporaryFolder();

    private final FakeKeystore keystore = new FakeKeystore();
    private final StoreKeys keys = StoreKeysTest.keys(keystore);
    private final MachineExecutors executors = new MachineExecutors(8, 8);
    private final FakeNative crate = new FakeNative();

    /** The crate as the push sees it: records what it was called with and answers `answer`. */
    private static final class FakeNative implements PushDecryption.NativeCall {
        final List<String> requests = new CopyOnWriteArrayList<>();
        final CountDownLatch entered = new CountDownLatch(1);
        volatile String answer = shielded(2);
        volatile CountDownLatch release;
        volatile RuntimeException failure;
        volatile String thread;
        volatile String storePath;
        /** The array itself, to see it wiped, and what it held during the call. */
        volatile byte[] key;
        volatile byte[] keyDuringCall;

        /** The batch's answers: `decrypt`, then the sender's identity (known here). */
        static String answers(String decrypt) {
            return answers(decrypt, "{\"masterKey\":\"{}\"}");
        }

        static String answers(String decrypt, String identity) {
            return "[{\"result\":{}},{\"result\":false}," + decrypt + ",{\"result\":" + identity + "}]";
        }

        /** A decrypted event whose lax shield has `color` (0 red, 1 grey, 2 none). */
        static String shielded(int color) {
            return answers(shieldedEvent(color, 5));
        }

        static String shieldedEvent(int color, int code) {
            return "{\"result\":{\"event\":" + JSONObject.quote(DECRYPTED) + ",\"shieldState\":{\"lax\":{\"color\":"
                + color + ",\"code\":" + code + "},\"strict\":{\"color\":0}}}}";
        }

        @Override
        public String call(String userId, String deviceId, String request, String path, byte[] storeKey) {
            requests.add(request);
            thread = Thread.currentThread().getName();
            storePath = path;
            key = storeKey;
            keyDuringCall = storeKey == null ? null : storeKey.clone();
            entered.countDown();
            if (release != null) await(release);
            if (failure != null) throw failure;
            return answer;
        }
    }

    private File directory() {
        return CryptoStores.directory(folder.getRoot(), USER, DEVICE);
    }

    /** A store as the app left it: its wrapped key and its database. */
    private byte[] store() throws Exception {
        byte[] key = keys.getOrCreate(directory(), AAD);
        assertTrue(new File(directory(), CryptoStores.DATABASE_FILE).createNewFile());
        return key;
    }

    private PushDecryption decryption() {
        return new PushDecryption(executors, keys, folder.getRoot(), crate);
    }

    private PushDecryption.Reading read(long timeoutMs) {
        return decryption().read(USER, DEVICE, ROOM, EVENT, timeoutMs);
    }

    private String decrypt(long timeoutMs) {
        return read(timeoutMs).event;
    }

    private boolean receive(String counts, long timeoutMs) {
        return decryption().receiveToDevice(USER, DEVICE, TO_DEVICE, counts, timeoutMs);
    }

    private static String megolmError(int detail) {
        return FakeNative.answers("{\"error\":{\"code\":\"MegolmDecryptionError\",\"details\":{\"code\":" + detail + "}}}");
    }

    private boolean machineOpen() {
        return executors.isOpen(MachineExecutors.key(USER, DEVICE));
    }

    /** Waits until the machine's thread has finished what it was doing. */
    private void machineIdle() throws Exception {
        CountDownLatch idle = new CountDownLatch(1);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit(USER, DEVICE, false, idle::countDown));
        assertTrue(idle.await(5, TimeUnit.SECONDS));
    }

    @Test
    public void aDeviceWithoutAStoreIsNeverOpened() {
        assertNull(decrypt(5000));
        assertTrue("native never called", crate.requests.isEmpty());
        assertFalse(machineOpen());
        assertEquals("no file created", 0, folder.getRoot().list().length);
        assertEquals(0, keystore.generated.get());
    }

    @Test
    public void aKeyWithoutADatabaseIsNotOpenedSoInitCannotMakeTheStore() throws Exception {
        keys.getOrCreate(directory(), AAD);
        assertNull(decrypt(5000));
        assertTrue("native never called", crate.requests.isEmpty());
        assertArrayEquals(new String[] { CryptoStores.KEY_FILE }, directory().list());
    }

    @Test
    public void decryptsThroughTheMachinesOwnExecutor() throws Exception {
        byte[] key = store();
        assertEquals(DECRYPTED, decrypt(5000));
        assertEquals("trinity-crypto-machine", crate.thread);
        assertEquals(directory().getPath(), crate.storePath);
        assertEquals(32, crate.keyDuringCall.length);
        assertArrayEquals(key, crate.keyDuringCall);

        assertEquals(1, crate.requests.size());
        JSONArray batch = new JSONArray(crate.requests.get(0));
        assertEquals(4, batch.length());
        JSONObject identity = batch.getJSONObject(3);
        assertEquals("getIdentity", identity.getString("method"));
        assertEquals("{\"userId\":\"@carol:example.org\"}", identity.getJSONObject("params").toString());
        JSONObject init = batch.getJSONObject(0);
        assertEquals("init", init.getString("method"));
        assertEquals(USER, init.getString("userId"));
        assertEquals(DEVICE, init.getString("deviceId"));
        // matrix-js-sdk switches them off after its own init; a machine the push opened must not ask either.
        JSONObject requests = batch.getJSONObject(1);
        assertEquals("roomKeyRequestsEnabled", requests.getString("method"));
        assertEquals("{\"enabled\":false}", requests.getJSONObject("params").toString());
        JSONObject decrypt = batch.getJSONObject(2);
        assertEquals("decryptRoomEvent", decrypt.getString("method"));
        assertEquals(USER, decrypt.getString("userId"));
        assertEquals(DEVICE, decrypt.getString("deviceId"));
        JSONObject params = decrypt.getJSONObject("params");
        assertEquals("the event stays a JSON string", EVENT, params.get("event"));
        assertEquals(ROOM, params.getString("roomId"));
        // The crate's spelling (settings.rs), untrusted as matrix-js-sdk uses for the timeline.
        assertEquals("{\"sender_device_trust_requirement\":0}", params.getJSONObject("decryptionSettings").toString());
    }

    @Test
    public void aRedShieldGivesNull() throws Exception {
        store();
        // A device its owner did not sign, or a sender the session does not belong to.
        crate.answer = FakeNative.shielded(0);
        assertNull(decrypt(5000));
    }

    @Test
    public void aGreyShieldGivesNoTextAndAsksForTheSendersOwnKey() throws Exception {
        store();
        // The room key was imported, from the key backup for one: nobody vouches for its sender.
        crate.answer = FakeNative.shielded(1);
        PushDecryption.Reading reading = read(5000);
        assertNull(reading.event);
        assertTrue(reading.missingKey);
    }

    @Test
    public void anUnsignedDeviceIsReadOnlyWhenItsOwnerHasNoIdentityToSignWith() throws Exception {
        store();
        String unsigned = FakeNative.shieldedEvent(0, 2);
        // No cross-signing: nothing the device could have been signed with, as in the app.
        crate.answer = FakeNative.answers(unsigned, "null");
        assertEquals(DECRYPTED, decrypt(5000));
        // Its owner cross-signs: a device they did not sign may be one a server added.
        crate.answer = FakeNative.answers(unsigned);
        assertNull(decrypt(5000));
        // Another red shield (a sender the session does not belong to) is never read.
        crate.answer = FakeNative.answers(FakeNative.shieldedEvent(0, 5), "null");
        assertNull(decrypt(5000));
    }

    @Test
    public void aShieldWithoutACodeIsRead() throws Exception {
        store();
        // The crate's None shield, as for a verified sender.
        crate.answer = FakeNative.shielded(2).replace(",\"code\":5", "");
        assertEquals(DECRYPTED, decrypt(5000));
    }

    @Test
    public void anErrorInAnyAnswerOrAShortAnswerGivesNull() throws Exception {
        store();
        String identityFailed = FakeNative.answers(FakeNative.shieldedEvent(0, 2), "null")
            .replace("{\"result\":null}]", "{\"error\":{\"code\":\"StoreError\"}}]");
        assertTrue(identityFailed.endsWith("{\"error\":{\"code\":\"StoreError\"}}]"));
        crate.answer = identityFailed;
        assertNull(decrypt(5000));
        crate.answer = FakeNative.shielded(2).replace("{\"result\":false}", "{\"error\":{\"code\":\"Refused\"}}");
        assertNull(decrypt(5000));
        crate.answer = "[{\"result\":{}},{\"result\":false}," + FakeNative.shieldedEvent(2, 5) + "]";
        assertNull(decrypt(5000));
    }

    @Test
    public void anEventWithoutASenderIsNotSent() throws Exception {
        store();
        assertNull(decryption().read(USER, DEVICE, ROOM, "{\"type\":\"m.room.encrypted\"}", 5000).event);
        assertTrue(crate.requests.isEmpty());
    }

    @Test
    public void anAnswerWithoutAShieldGivesNull() throws Exception {
        store();
        crate.answer = FakeNative.answers("{\"result\":{\"event\":" + JSONObject.quote(DECRYPTED) + "}}");
        assertNull(decrypt(5000));
    }

    @Test
    public void noTimeLeftOpensNothing() throws Exception {
        store();
        assertNull(decrypt(0));
        assertTrue(crate.requests.isEmpty());
        assertFalse(machineOpen());
    }

    @Test
    public void aMissingKeyGivesNull() throws Exception {
        store();
        crate.answer = FakeNative.answers("{\"error\":{\"code\":\"MegolmDecryptionError\"}}");
        assertNull(decrypt(5000));
        assertEquals(1, crate.requests.size());
    }

    @Test
    public void aStoreThatDidNotOpenOrACallThatThrowsGivesNull() throws Exception {
        store();
        // The decrypt answer alone would read as success.
        crate.answer = FakeNative.shielded(2).replaceFirst("\\{\"result\":\\{\\}\\}", "{\"error\":{\"code\":\"StoreUnavailable\"}}");
        assertTrue(crate.answer.startsWith("[{\"error\""));
        assertNull(decrypt(5000));
        crate.answer = "not JSON";
        assertNull(decrypt(5000));
        crate.failure = new IllegalStateException("stale library");
        assertNull(decrypt(5000));
        machineIdle();
        assertArrayEquals(new byte[32], crate.key);
    }

    @Test
    public void aStoreBeingDeletedGivesNull() throws Exception {
        store();
        CountDownLatch deleting = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        Thread sweeping = new Thread(() -> executors.ifIdle(MachineExecutors.key(USER, DEVICE), () -> {
            deleting.countDown();
            await(release);
        }));
        sweeping.start();
        assertTrue(deleting.await(5, TimeUnit.SECONDS));
        assertEquals(MachineExecutors.Submitted.DELETING, executors.submit(USER, DEVICE, true, () -> {}));
        assertNull(decrypt(5000));
        assertTrue("native never called", crate.requests.isEmpty());
        assertFalse(machineOpen());
        release.countDown();
        sweeping.join(5000);
    }

    @Test
    public void aStoreDeletedBeforeTheMachineRunsIsNotMadeAgain() throws Exception {
        store();
        // The machine is busy, so the decryption waits in its queue while the store goes.
        CountDownLatch busy = new CountDownLatch(1);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit(USER, DEVICE, true, () -> await(busy)));
        String[] result = { "unset" };
        Thread push = new Thread(() -> result[0] = decrypt(5000));
        push.start();
        for (int i = 0; i < 1000 && !executors.queued(MachineExecutors.key(USER, DEVICE), 1); i++) Thread.sleep(5);
        assertTrue(executors.queued(MachineExecutors.key(USER, DEVICE), 1));
        CryptoStores.delete(directory(), new TestDisk());
        busy.countDown();
        push.join(5000);

        assertNull(result[0]);
        assertTrue("native never called", crate.requests.isEmpty());
        assertFalse("no store made", directory().exists());
        assertEquals("no key made", 1, keystore.generated.get());
    }

    @Test
    public void aCallSettledByADeletionGivesNullAtOnce() throws Exception {
        store();
        CountDownLatch busy = new CountDownLatch(1);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit(USER, DEVICE, true, () -> await(busy)));
        Thread retiring = new Thread(() -> {
            try {
                executors.retire(USER, DEVICE, () -> {}, 10_000);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        });
        retiring.start();
        String key = MachineExecutors.key(USER, DEVICE);
        for (int i = 0; i < 1000 && !executors.queued(key, 1); i++) Thread.sleep(5);
        String[] result = { "unset" };
        Thread push = new Thread(() -> result[0] = decrypt(60_000));
        push.start();
        for (int i = 0; i < 1000 && !executors.queued(key, 2); i++) Thread.sleep(5);
        assertTrue(executors.queued(key, 2));
        busy.countDown();
        push.join(5000);

        assertFalse("did not wait for the timeout", push.isAlive());
        assertNull(result[0]);
        assertTrue("native never called", crate.requests.isEmpty());
    }

    @Test
    public void aSlowMachineGivesNullAtTheTimeout() throws Exception {
        store();
        crate.release = new CountDownLatch(1);
        long started = System.nanoTime();
        assertNull(decrypt(200));
        long waited = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
        assertTrue("waited " + waited + " ms", waited >= 200 && waited < 4000);
        assertTrue(crate.entered.await(5, TimeUnit.SECONDS));
        assertFalse("the call still holds the key", java.util.Arrays.equals(new byte[32], crate.key));

        crate.release.countDown();
        machineIdle();
        assertArrayEquals(new byte[32], crate.key);
    }

    @Test
    public void theKeyIsWipedAfterTheCall() throws Exception {
        byte[] key = store();
        assertEquals(DECRYPTED, decrypt(5000));
        assertArrayEquals("the call saw the key", key, crate.keyDuringCall);
        machineIdle();
        assertArrayEquals(new byte[32], crate.key);
    }

    @Test
    public void aBuildWithoutTheLibraryGivesNullWithoutSubmitting() throws Exception {
        store();
        PushDecryption withoutLibrary = new PushDecryption(executors, keys, folder.getRoot(), null);
        assertNull(withoutLibrary.read(USER, DEVICE, ROOM, EVENT, 5000).event);
        assertFalse(withoutLibrary.receiveToDevice(USER, DEVICE, TO_DEVICE, COUNTS, 5000));
        assertFalse(machineOpen());
        assertEquals(0, keystore.finds.get());
    }

    @Test
    public void aMissingKeyIsReportedAsSuch() throws Exception {
        store();
        for (int detail : new int[] { 0, 1 }) {
            crate.answer = megolmError(detail);
            PushDecryption.Reading reading = read(5000);
            assertNull(reading.event);
            assertTrue("details.code " + detail, reading.missingKey);
        }
    }

    @Test
    public void anotherDecryptionErrorIsNotAMissingKey() throws Exception {
        store();
        String[] others = {
            megolmError(3),
            megolmError(6),
            FakeNative.answers("{\"error\":{\"code\":\"MegolmDecryptionError\"}}"),
            FakeNative.answers("{\"error\":{\"code\":\"StoreError\",\"details\":{\"code\":0}}}"),
            // Another answer failed too: the machine is not in a state a catch-up would mend.
            megolmError(0).replace("{\"result\":{}}", "{\"error\":{\"code\":\"StoreUnavailable\"}}"),
            megolmError(0).replace("{\"result\":{\"masterKey\":\"{}\"}}", "{\"error\":{\"code\":\"StoreError\"}}"),
            FakeNative.shielded(0),
            "not JSON",
        };
        for (String other : others) {
            crate.answer = other;
            PushDecryption.Reading reading = read(5000);
            assertNull(other, reading.event);
            assertFalse(other, reading.missingKey);
        }
        assertEquals(others.length, crate.requests.size());
    }

    @Test
    public void aReadableEventIsNotAMissingKey() throws Exception {
        store();
        PushDecryption.Reading reading = read(5000);
        assertEquals(DECRYPTED, reading.event);
        assertFalse(reading.missingKey);
    }

    @Test
    public void nothingReadIsNotAMissingKey() throws Exception {
        assertFalse("no store", read(5000).missingKey);
        store();
        assertFalse("no time", read(0).missingKey);
        crate.release = new CountDownLatch(1);
        crate.answer = megolmError(0);
        assertFalse("timeout", read(100).missingKey);
        crate.release.countDown();
        machineIdle();
    }

    @Test
    public void toDeviceEventsGoToTheMachineAsText() throws Exception {
        byte[] key = store();
        crate.answer = RECEIVED;
        assertTrue(receive(COUNTS, 5000));
        assertEquals("trinity-crypto-machine", crate.thread);
        assertEquals(directory().getPath(), crate.storePath);
        assertArrayEquals(key, crate.keyDuringCall);
        machineIdle();
        assertArrayEquals(new byte[32], crate.key);

        assertEquals(1, crate.requests.size());
        JSONArray batch = new JSONArray(crate.requests.get(0));
        assertEquals("nothing that sends", 3, batch.length());
        assertEquals("init", batch.getJSONObject(0).getString("method"));
        assertEquals("roomKeyRequestsEnabled", batch.getJSONObject(1).getString("method"));
        assertEquals("{\"enabled\":false}", batch.getJSONObject(1).getJSONObject("params").toString());
        JSONObject receive = batch.getJSONObject(2);
        assertEquals("receiveSyncChanges", receive.getString("method"));
        for (int i = 0; i < 3; i++) {
            assertEquals(USER, batch.getJSONObject(i).getString("userId"));
            assertEquals(DEVICE, batch.getJSONObject(i).getString("deviceId"));
        }
        JSONObject params = receive.getJSONObject("params");
        // The crate refuses a field it does not know.
        assertEquals(3, params.length());
        assertEquals("the events stay the string they came as", TO_DEVICE, params.get("toDeviceEvents"));
        JSONObject changed = params.getJSONObject("changedDevices");
        assertEquals(2, changed.length());
        assertEquals("[]", changed.getJSONArray("changed").toString());
        assertEquals("[]", changed.getJSONArray("left").toString());
        assertEquals(50, params.getJSONObject("oneTimeKeysCounts").getInt("signed_curve25519"));
    }

    @Test
    public void toDeviceWithoutAStoreOrWithAnErrorIsRefused() throws Exception {
        crate.answer = RECEIVED;
        assertFalse(receive(COUNTS, 5000));
        assertTrue("native never called", crate.requests.isEmpty());
        assertFalse(machineOpen());
        assertEquals("no file created", 0, folder.getRoot().list().length);

        store();
        for (int i = 0; i < 3; i++) {
            JSONArray answers = new JSONArray(RECEIVED);
            answers.put(i, new JSONObject().put("error", new JSONObject().put("code", "StoreError")));
            crate.answer = answers.toString();
            assertFalse("answer " + i, receive(COUNTS, 5000));
        }
        crate.answer = "[{\"result\":{}},{\"result\":false}]";
        assertFalse("short answer", receive(COUNTS, 5000));
        crate.answer = "not JSON";
        assertFalse(receive(COUNTS, 5000));
        crate.failure = new IllegalStateException("stale library");
        assertFalse(receive(COUNTS, 5000));
        assertEquals(6, crate.requests.size());
    }

    @Test
    public void toDeviceCountsThatAreNotAnObjectAreNotSent() throws Exception {
        store();
        crate.answer = RECEIVED;
        for (String counts : new String[] { "[]", "5", "null", "", "{", null }) assertFalse(String.valueOf(counts), receive(counts, 5000));
        assertFalse(decryption().receiveToDevice(USER, DEVICE, null, COUNTS, 5000));
        assertTrue("native never called", crate.requests.isEmpty());
        assertFalse(machineOpen());
    }

    @Test
    public void toDeviceObeysTheTimeout() throws Exception {
        store();
        crate.answer = RECEIVED;
        assertFalse(receive(COUNTS, 0));
        assertTrue("native never called", crate.requests.isEmpty());
        assertFalse(machineOpen());

        crate.release = new CountDownLatch(1);
        long started = System.nanoTime();
        assertFalse(receive(COUNTS, 200));
        long waited = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
        assertTrue("waited " + waited + " ms", waited >= 200 && waited < 4000);
        crate.release.countDown();
        machineIdle();
        assertArrayEquals(new byte[32], crate.key);
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await(5, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }
}
