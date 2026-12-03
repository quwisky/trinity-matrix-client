package dev.trinityproject.trinity;

import java.util.ArrayDeque;

/** How often a dead WebView renderer may be recovered before Android's default ends the app. */
final class RendererRecoveries {
    private static final int MAX_RECOVERIES = 3;
    private static final long WINDOW_MS = 5 * 60_000;

    private final ArrayDeque<Long> recent = new ArrayDeque<>();

    /** Records a recovery at {@code nowMs} if fewer than three happened in the five minutes before. */
    boolean tryRecover(long nowMs) {
        while (!recent.isEmpty() && nowMs - recent.peekFirst() >= WINDOW_MS) recent.pollFirst();
        if (recent.size() >= MAX_RECOVERIES) return false;
        recent.addLast(nowMs);
        return true;
    }
}
