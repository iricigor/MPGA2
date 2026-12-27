package online.iric.galleb

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import online.iric.galleb.ui.GallebApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (isSecondCopy()) {
            finish()
            return
        }
        enableEdgeToEdge()
        val services = (application as GallebApplication).services
        setContent { GallebApp(services) }
    }

    /**
     * If the app was first opened by the installer, its icon starts it once more on older Android versions.
     * The second copy would cover the first one, and a sign-in page that is still open.
     */
    private fun isSecondCopy() = !isTaskRoot && intent.hasCategory(Intent.CATEGORY_LAUNCHER)
}
