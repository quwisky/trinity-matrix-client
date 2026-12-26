package dev.trinityproject.trinity.push

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
import com.getcapacitor.BridgeActivity
import java.util.concurrent.atomic.AtomicInteger

/**
 * How many activities showing Trinity's page are started. A started one can be paused (shade
 * down, split screen) and its page still counts as visible to the web layer.
 */
internal class PagesOnScreen {
    private val count = AtomicInteger()

    fun started() {
        count.incrementAndGet()
    }

    fun stopped() {
        count.updateAndGet { maxOf(0, it - 1) }
    }

    fun any(): Boolean = count.get() > 0
}

internal val pagesOnScreen = PagesOnScreen()

private object PageTracker : Application.ActivityLifecycleCallbacks {
    override fun onActivityStarted(activity: Activity) {
        if (activity is BridgeActivity) pagesOnScreen.started()
    }

    override fun onActivityStopped(activity: Activity) {
        if (activity is BridgeActivity) pagesOnScreen.stopped()
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit

    override fun onActivityResumed(activity: Activity) = Unit

    override fun onActivityPaused(activity: Activity) = Unit

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

    override fun onActivityDestroyed(activity: Activity) = Unit
}

/**
 * Called while an activity builds its bridge, so before that activity starts. A recreated
 * activity calls it again; the one tracker keeps its count.
 */
fun trackPagesOnScreen(context: Context) {
    val application = context.applicationContext as Application
    application.unregisterActivityLifecycleCallbacks(PageTracker)
    application.registerActivityLifecycleCallbacks(PageTracker)
}
