package online.iric.galleb

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.takeWhile
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import online.iric.galleb.gallery.AlbumDownload
import online.iric.galleb.gallery.AlbumDownloads
import online.iric.galleb.gallery.DownloadOutcome
import online.iric.galleb.ui.heading
import online.iric.galleb.ui.title

/** Keeps the app alive while [AlbumDownloads] works, and shows the progress outside of the app. */
class DownloadService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val downloads get() = (application as GallebApplication).services.downloads
    private val wakeLock by lazy {
        getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "galleb:download")
            .apply { setReferenceCounted(false) }
    }
    private var following: Job? = null
    private var lastStart = 0

    override fun onBind(intent: Intent): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStart = startId
        if (intent?.action == CANCEL) downloads.clear()
        if (following?.isActive != true) {
            val download = downloads.state.value
            if (download != null && downloads.isRunning && enterForeground(download)) {
                following = scope.launch { follow() }
            } else {
                stopSelf(startId)
            }
        }
        return START_NOT_STICKY
    }

    /** @return false when Android does not allow it, for example after many hours of downloads on one day. */
    @SuppressLint("InlinedApi") // ServiceCompat leaves the type out where Android does not know it.
    private fun enterForeground(download: AlbumDownload): Boolean {
        val channel = NotificationChannel(CHANNEL, getString(R.string.download_channel), NotificationManager.IMPORTANCE_LOW)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        return try {
            ServiceCompat.startForeground(this, PROGRESS, progress(download), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            true
        } catch (_: IllegalStateException) {
            false
        }
    }

    private suspend fun follow() {
        downloads.state.takeWhile { it != null && it.outcome == null }.collect { download ->
            // Without this, the connection may sleep soon after the screen turns off.
            wakeLock.acquire(10.minutes.inWholeMilliseconds)
            download?.let { show(PROGRESS, progress(it)) }
            // Android ignores notifications that change too often.
            delay(500.milliseconds)
        }
        end()
    }

    private fun end() {
        val download = downloads.state.value
        val outcome = download?.outcome
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        if (outcome != null && !downloads.isWatched) show(RESULT, result(download, outcome))
        stopSelf(lastStart)
    }

    /** Android limits how long this service may run on one day, and then expects it to end within seconds. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        downloads.finishEarly()
        scope.launch {
            withTimeoutOrNull(3.seconds) { following?.join() } ?: run {
                following?.cancel()
                end()
            }
        }
    }

    override fun onDestroy() {
        scope.cancel()
        wakeLock.release()
        super.onDestroy()
    }

    @SuppressLint("MissingPermission")
    private fun show(id: Int, notification: Notification) {
        if (canNotify(this)) NotificationManagerCompat.from(this).notify(id, notification)
    }

    private fun progress(download: AlbumDownload): Notification {
        val (done, total) = download.progress
        val cancel = Intent(this, DownloadService::class.java).setAction(CANCEL)
        val count = getString(R.string.bulk_of, done, resources.getQuantityString(R.plurals.photos, total, total))
        return notification()
            .setContentTitle(getString(download.title, download.album.title))
            .setContentText(count.takeUnless { download.isPreparing })
            .setProgress(total, done, download.isPreparing)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(
                R.drawable.close, getString(R.string.download_cancel),
                PendingIntent.getService(this, 0, cancel, PendingIntent.FLAG_IMMUTABLE),
            )
            .build()
    }

    private fun result(download: AlbumDownload, outcome: DownloadOutcome): Notification {
        val saved = (outcome as? DownloadOutcome.Finished)?.result?.saved ?: 0
        val text = when {
            outcome !is DownloadOutcome.Finished -> getString(R.string.download_write_failed)
            saved > 0 -> resources.getQuantityString(R.plurals.download_saved, saved, saved, outcome.fileName)
            else -> download.album.title
        }
        return notification()
            .setContentTitle(getString(outcome.heading))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setAutoCancel(true)
            .build()
    }

    private fun notification() = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.download)
        .setOnlyAlertOnce(true)
        .setContentIntent(
            packageManager.getLaunchIntentForPackage(packageName)?.let {
                PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
            },
        )

    companion object {
        private const val CHANNEL = "downloads"
        private const val CANCEL = "online.iric.galleb.CANCEL_DOWNLOAD"
        private const val PROGRESS = 1
        private const val RESULT = 2

        /** Works only while the app is on the screen. */
        fun start(context: Context) {
            try {
                context.startService(Intent(context, DownloadService::class.java))
            } catch (_: IllegalStateException) {
                // The user left at the same moment. The download still goes on until Android needs the memory.
            }
        }

        /** Takes the notification of the end away, because the app shows the same. */
        fun forgetResult(context: Context) = NotificationManagerCompat.from(context).cancel(RESULT)

        fun canNotify(context: Context): Boolean = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    }
}
