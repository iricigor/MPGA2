package online.iric.galleb.updates

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import online.iric.galleb.BuildConfig

interface AppUpdates {
    val enabled: Boolean
    val versionName: String
    suspend fun check(): UpdateRelease?
    suspend fun download(release: UpdateRelease, progress: (Long) -> Unit): File
}

class AndroidUpdates(private val context: Context) : AppUpdates {
    private val client = UpdateClient()
    override val enabled = !BuildConfig.DEBUG
    override val versionName = BuildConfig.VERSION_NAME

    override suspend fun check(): UpdateRelease? = client.latest()

    override suspend fun download(release: UpdateRelease, progress: (Long) -> Unit): File = withContext(Dispatchers.IO) {
        val directory = File(context.cacheDir, "updates")
        if (!directory.isDirectory && !directory.mkdirs()) throw UpdateException(UpdateProblem.Storage)
        // Never delete a recent APK that the system installer may still be reading.
        directory.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86_400_000L }
            ?.forEach { if (!it.delete()) throw UpdateException(UpdateProblem.Storage) }
        val file = try {
            File.createTempFile("galleb-", ".apk", directory)
        } catch (_: IOException) {
            throw UpdateException(UpdateProblem.Storage)
        }
        var verified = false
        try {
            client.download(release, file, progress)
            verify(file, release)
            verified = true
            file
        } finally {
            if (!verified) file.delete()
        }
    }

    @Suppress("DEPRECATION")
    private fun verify(file: File, release: UpdateRelease) {
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        val archive = context.packageManager.getPackageArchiveInfo(file.absolutePath, flags)
            ?: throw UpdateException(UpdateProblem.InvalidApk)
        val installed = context.packageManager.getPackageInfo(context.packageName, flags)
        fun PackageInfo.code(): Long = if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()
        fun PackageInfo.signers() =
            if (Build.VERSION.SDK_INT >= 28) signingInfo?.apkContentsSigners?.toSet() else signatures?.toSet()
        val signers = installed.signers()
        if (archive.packageName != context.packageName || archive.code() != release.versionCode.toLong() ||
            archive.code() <= installed.code() || archive.versionName != release.versionName ||
            archive.applicationInfo?.let {
                it.minSdkVersion > Build.VERSION.SDK_INT || it.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
            } != false || signers.isNullOrEmpty() || archive.signers() != signers
        ) throw UpdateException(UpdateProblem.InvalidApk)
    }
}

fun canInstallUpdates(context: Context): Boolean = context.packageManager.canRequestPackageInstalls()

fun updatePermissionIntent(context: Context): Intent =
    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))

@Suppress("DEPRECATION")
fun updateInstallIntent(context: Context, file: File): Intent {
    if (!file.isFile) throw UpdateException(UpdateProblem.Storage)
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", file)
    return Intent(Intent.ACTION_INSTALL_PACKAGE).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        flags = Intent.FLAG_GRANT_READ_URI_PERMISSION
        putExtra(Intent.EXTRA_RETURN_RESULT, true)
    }
}
