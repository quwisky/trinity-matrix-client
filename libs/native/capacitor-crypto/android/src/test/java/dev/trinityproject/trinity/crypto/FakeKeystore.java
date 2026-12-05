package dev.trinityproject.trinity.crypto;

import java.security.GeneralSecurityException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/**
 * An in-memory Keystore. Scripted answers to `find` come first: `null` is a lookup Android
 * answered "not there" (its own failures included), an exception one that failed loudly.
 */
class FakeKeystore implements KeystoreWrappingKey.Keystore {
    private static final Object MISSING = new Object();

    final Map<String, SecretKey> keys = new ConcurrentHashMap<>();
    final AtomicInteger finds = new AtomicInteger();
    final AtomicInteger generated = new AtomicInteger();
    /** Thrown by `aliases` when set. */
    volatile GeneralSecurityException listingFailure;
    /** Handed out by the next `generate` instead of a fresh key, when set. */
    volatile SecretKey nextGenerated;
    private final Deque<Object> script = new ArrayDeque<>();

    @Override
    public SecretKey find(String alias) throws GeneralSecurityException {
        finds.incrementAndGet();
        Object next;
        synchronized (script) {
            next = script.isEmpty() ? keys.get(alias) : script.poll();
        }
        if (next instanceof GeneralSecurityException) throw (GeneralSecurityException) next;
        if (next instanceof RuntimeException) throw (RuntimeException) next;
        return next == MISSING ? null : (SecretKey) next;
    }

    @Override
    public SecretKey generate(String alias) {
        generated.incrementAndGet();
        SecretKey key = nextGenerated != null ? nextGenerated : aes();
        nextGenerated = null;
        keys.put(alias, key);
        return key;
    }

    @Override
    public void delete(String alias) {
        keys.remove(alias);
    }

    @Override
    public List<String> aliases() throws GeneralSecurityException {
        if (listingFailure != null) throw listingFailure;
        return new ArrayList<>(keys.keySet());
    }

    void answer(Object... answers) {
        synchronized (script) {
            for (Object answer : answers) script.add(answer == null ? MISSING : answer);
        }
    }

    static SecretKey aes() {
        try {
            KeyGenerator generator = KeyGenerator.getInstance("AES");
            generator.init(256);
            return generator.generateKey();
        } catch (GeneralSecurityException error) {
            throw new IllegalStateException(error);
        }
    }
}
