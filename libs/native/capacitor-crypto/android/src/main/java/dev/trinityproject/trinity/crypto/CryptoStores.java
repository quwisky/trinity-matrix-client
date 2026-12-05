package dev.trinityproject.trinity.crypto;

import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import java.io.File;
import java.io.FileDescriptor;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/**
 * Where a machine's store lives: `<noBackupFilesDir>/crypto/<sha256(userId)>/<sha256(deviceId)>`,
 * the layout the Rust engine expects. The wrapped store key sits in the same directory, so
 * deleting the directory deletes both. `no_backup` is never backed up, and the manifest's
 * backup and data extraction rules exclude every domain from backup and device transfer.
 */
final class CryptoStores {
    static final String KEY_FILE = "store-key.wrapped";
    /** The file SQLite creates in the store directory (matrix-sdk-sqlite's crypto store). */
    static final String DATABASE_FILE = "matrix-sdk-crypto.sqlite3";

    /** The file system calls that decide a store's fate, swappable in tests. */
    interface Disk {
        /**
         * Whether `file` is there. Only "no such file" is false: `File.exists()` also answers
         * false when the stat fails (EIO, EACCES, an SELinux denial), and a key file taken for
         * absent gets its store a new key, or its account a new device.
         */
        boolean exists(File file) throws IOException;

        /** Makes a directory's entries durable. */
        void sync(File directory) throws IOException;
    }

    static final Disk ANDROID_DISK = new Disk() {
        @Override
        public boolean exists(File file) throws IOException {
            try {
                Os.lstat(file.getPath());
                return true;
            } catch (ErrnoException error) {
                if (error.errno == OsConstants.ENOENT) return false;
                throw new IOException("could not stat a store file");
            }
        }

        @Override
        public void sync(File directory) throws IOException {
            try {
                FileDescriptor fd = Os.open(directory.getPath(), OsConstants.O_RDONLY, 0);
                try {
                    Os.fsync(fd);
                } finally {
                    Os.close(fd);
                }
            } catch (ErrnoException error) {
                throw new IOException("could not sync the store directory");
            }
        }
    };

    private CryptoStores() {}

    static File directory(File noBackupDir, String userId, String deviceId) {
        return new File(root(noBackupDir), MachineExecutors.key(userId, deviceId));
    }

    /** Every store lives below this directory. */
    static File root(File noBackupDir) {
        return new File(noBackupDir, "crypto");
    }

    /**
     * Deletes each store below `root` whose key (`<user hash>/<device hash>`) `keep` lacks and
     * `idle` lets go, then the user directories left empty. False when a deletion failed, and
     * when `keep` is empty without `noSessions`: an unreadable session registry reads as empty,
     * and must not delete every store.
     */
    static boolean sweep(File root, java.util.Set<String> keep, boolean noSessions, MachineExecutors idle, Disk disk) {
        if (keep.isEmpty() && !noSessions) return false;
        boolean ok = true;
        File[] users = root.listFiles(File::isDirectory);
        if (users == null) return true;
        for (File user : users) {
            File[] devices = user.listFiles(File::isDirectory);
            for (File device : devices == null ? new File[0] : devices) {
                String key = user.getName() + "/" + device.getName();
                if (keep.contains(key)) continue;
                boolean[] deleted = { true };
                idle.ifIdle(key, () -> {
                    try {
                        delete(device, disk);
                    } catch (IOException error) {
                        deleted[0] = false;
                    }
                });
                ok &= deleted[0];
            }
            String[] left = user.list();
            if (left != null && left.length == 0) user.delete();
        }
        return ok;
    }

    /** Every store directory below `root`. */
    static java.util.List<File> stores(File root) {
        java.util.List<File> stores = new java.util.ArrayList<>();
        File[] users = root.listFiles(File::isDirectory);
        for (File user : users == null ? new File[0] : users) {
            File[] devices = user.listFiles(File::isDirectory);
            if (devices != null) stores.addAll(java.util.Arrays.asList(devices));
        }
        return stores;
    }

    /** Binds a wrapped key to its device: the store's path below `no_backup`. */
    static byte[] associatedData(String userId, String deviceId) {
        return ("trinity-crypto-store-key/v1/" + sha256(userId) + "/" + sha256(deviceId)).getBytes(StandardCharsets.UTF_8);
    }

    /**
     * Deletes a store directory and everything in it; nothing there is not an error. Anything
     * left, or that cannot be checked, is: only ENOENT shows a failed delete left nothing.
     */
    static void delete(File directory, Disk disk) throws IOException {
        File[] children = directory.listFiles();
        if (children != null) {
            for (File child : children) {
                if (child.isDirectory()) {
                    delete(child, disk);
                } else if (!child.delete() && disk.exists(child)) {
                    throw new IOException("could not delete a store file");
                }
            }
        }
        if (!directory.delete() && disk.exists(directory)) {
            throw new IOException("could not delete the store directory");
        }
    }

    static String sha256(String value) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                hex.append(Character.forDigit((b >> 4) & 0xf, 16)).append(Character.forDigit(b & 0xf, 16));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }
}
