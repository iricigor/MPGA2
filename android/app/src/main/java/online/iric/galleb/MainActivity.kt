package online.iric.galleb

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.ui.GallebApp

class MainActivity : ComponentActivity() {
    private val services get() = (application as GallebApplication).services

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (isSecondCopy()) {
            finish()
            return
        }
        enableEdgeToEdge()
        services.link.compareAndSet(null, GalleryLink.parse(savedInstanceState?.getString(LINK)))
        setContent { GallebApp(services) }
    }

    /** Android may remove the app from memory while the user signs in with the browser. */
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(LINK, services.link.value?.address)
    }

    /**
     * If the app was first opened by the installer, its icon starts it once more on older Android versions.
     * The second copy would cover the first one, and a sign-in page that is still open.
     */
    private fun isSecondCopy() = !isTaskRoot && intent.hasCategory(Intent.CATEGORY_LAUNCHER)

    private companion object {
        const val LINK = "link"
    }
}
