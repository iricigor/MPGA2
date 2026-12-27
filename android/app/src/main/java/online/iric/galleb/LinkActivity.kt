package online.iric.galleb

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import online.iric.galleb.gallery.GalleryLink

/**
 * Takes a link from another app, and passes it on to [MainActivity]. It shows nothing itself.
 *
 * The app then comes to the front as if its icon was tapped, so what is open in it stays open: an upload, or a sign-in
 * page in the browser.
 */
class LinkActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        GalleryLink.parse(intent.dataString)?.let { (application as GallebApplication).services.link.value = it }
        val main = Intent.makeMainActivity(ComponentName(this, MainActivity::class.java))
        startActivity(main.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }
}
