package online.iric.galleb

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.takeWhile
import kotlinx.coroutines.launch
import online.iric.galleb.recognition.FaceScan
import online.iric.galleb.recognition.FaceScans
import online.iric.galleb.recognition.ScanStep
import online.iric.galleb.ui.heading
import online.iric.galleb.ui.progress
import online.iric.galleb.ui.text

/** Keeps the app alive while [FaceScans] works, and shows the progress outside of the app. */
class FaceScanService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val scans get() = (application as GallebApplication).services.scans
    private val wakeLock by lazy {
        getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "galleb:scan")
            .apply { setReferenceCounted(false) }
    }
    private var following: Job? = null
    private var lastStart = 0

    override fun onBind(intent: Intent): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStart = startId
        when (intent?.action) {
            PAUSE -> scans.pause()
            CONTINUE -> scans.resume()
            CANCEL -> scans.clear()
        }
        if (following?.isActive != true) {
            val scan = scans.state.value
            if (scan != null && scan.isRunning && enterForeground(scan)) {
                following = scope.launch { follow() }
            } else {
                stopSelf(startId)
            }
        }
        return START_NOT_STICKY
    }

    /** @return false when Android does not allow it, for example after many hours of work on one day. */
    @SuppressLint("InlinedApi") // ServiceCompat leaves the type out where Android does not know it.
    private fun enterForeground(scan: FaceScan): Boolean {
        val channel = NotificationChannel(CHANNEL, getString(R.string.scan_channel), NotificationManager.IMPORTANCE_LOW)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        return try {
            ServiceCompat.startForeground(this, PROGRESS, progress(scan), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            true
        } catch (_: IllegalStateException) {
            false
        }
    }

    private suspend fun follow() {
        scans.state.takeWhile { it?.isRunning == true }.collect { scan ->
            if (scan == null) return@collect
            // Without this, the scan may stop soon after the screen turns off. It is not needed while the user decides.
            if (scan.isWaiting) wakeLock.release() else wakeLock.acquire(10.minutes.inWholeMilliseconds)
            show(PROGRESS, progress(scan))
            // Android ignores notifications that change too often.
            delay(500.milliseconds)
        }
        end()
    }

    private fun end() {
        val scan = scans.state.value
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        val step = scan?.step
        if (step is ScanStep.End && !scans.isWatched) show(RESULT, result(getString(step.heading), step.text(resources)))
        stopSelf(lastStart)
    }

    /** Android limits how long this service may run on one day, and then expects it to end within seconds. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        val scan = scans.state.value
        following?.cancel()
        scans.pause()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        if (scan?.isRunning == true) show(RESULT, result(getString(R.string.scan_paused), getString(R.string.scan_continue_in_app)))
        stopSelf(lastStart)
    }

    override fun onDestroy() {
        scope.cancel()
        wakeLock.release()
        super.onDestroy()
    }

    @SuppressLint("MissingPermission")
    private fun show(id: Int, notification: Notification) {
        if (DownloadService.canNotify(this)) NotificationManagerCompat.from(this).notify(id, notification)
    }

    private fun progress(scan: FaceScan): Notification {
        val (done, total) = scan.step.progress()
        return notification()
            .setContentTitle(getString(scan.step.heading, scan.album.title))
            .setContentText(scan.step.text(resources))
            .setProgress(total, done, total == 0)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .apply {
                if (scan.isWaiting) addAction(R.drawable.play, getString(R.string.scan_continue), command(CONTINUE))
                else if (scan.step is ScanStep.Scanning) addAction(R.drawable.pause, getString(R.string.scan_pause), command(PAUSE))
            }
            .addAction(R.drawable.close, getString(R.string.scan_cancel), command(CANCEL))
            .build()
    }

    private fun result(title: String, text: String): Notification = notification()
        .setContentTitle(title)
        .setContentText(text)
        .setStyle(NotificationCompat.BigTextStyle().bigText(text))
        .setAutoCancel(true)
        .build()

    private fun command(action: String): PendingIntent =
        PendingIntent.getService(this, 0, Intent(this, FaceScanService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)

    private fun notification() = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.person)
        .setOnlyAlertOnce(true)
        .setContentIntent(
            packageManager.getLaunchIntentForPackage(packageName)?.let {
                PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
            },
        )

    companion object {
        private const val CHANNEL = "scans"
        private const val PAUSE = "online.iric.galleb.PAUSE_SCAN"
        private const val CONTINUE = "online.iric.galleb.CONTINUE_SCAN"
        private const val CANCEL = "online.iric.galleb.CANCEL_SCAN"
        private const val PROGRESS = 3
        private const val RESULT = 4

        /** Works only while the app is on the screen. */
        fun start(context: Context) {
            try {
                context.startService(Intent(context, FaceScanService::class.java))
            } catch (_: IllegalStateException) {
                // The user left at the same moment. The scan still goes on until Android needs the memory.
            }
        }

        /** Takes the notification of the end away, because the app shows the same. */
        fun forgetResult(context: Context) = NotificationManagerCompat.from(context).cancel(RESULT)
    }
}
