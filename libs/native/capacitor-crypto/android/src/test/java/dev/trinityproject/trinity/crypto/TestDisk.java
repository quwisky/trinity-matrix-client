package dev.trinityproject.trinity.crypto;

import java.io.File;
import java.io.IOException;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CopyOnWriteArraySet;

/** The real file system, except that a stat of a path in `failing` fails as EIO would. */
final class TestDisk implements CryptoStores.Disk {
    final Set<File> failing = new CopyOnWriteArraySet<>();
    final List<File> synced = new CopyOnWriteArrayList<>();

    @Override
    public boolean exists(File file) throws IOException {
        if (failing.contains(file)) throw new IOException("EIO");
        return file.exists();
    }

    @Override
    public void sync(File directory) {
        synced.add(directory);
    }
}
