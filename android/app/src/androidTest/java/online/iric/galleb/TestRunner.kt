package online.iric.galleb

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
import android.os.Parcel
import androidx.test.runner.AndroidJUnitRunner
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.HttpUrl.Companion.toHttpUrl
import online.iric.galleb.gallery.galleryHttpClient

/** Runs the app without Clerk and without a network. */
class TestRunner : AndroidJUnitRunner() {
    override fun newApplication(loader: ClassLoader, className: String, context: Context): Application =
        super.newApplication(loader, TestApplication::class.java.name, context)

    /** Android keeps a copy of what was saved. Without it, the restarted activity gets the very same objects. */
    override fun callActivityOnSaveInstanceState(activity: Activity, outState: Bundle) {
        super.callActivityOnSaveInstanceState(activity, outState)
        val parcel = Parcel.obtain()
        try {
            parcel.writeBundle(outState)
            parcel.setDataPosition(0)
            outState.clear()
            outState.putAll(checkNotNull(parcel.readBundle(activity.classLoader)))
        } finally {
            parcel.recycle()
        }
    }
}

class TestApplication : GallebApplication() {
    override fun createServices() = fakeServices(FakeSignIn(), FakeGallery())

    /** Has to happen before the test opens the app. */
    fun connect(signIn: FakeSignIn, gallery: FakeGallery) {
        services = fakeServices(signIn, gallery)
    }

    private fun fakeServices(signIn: FakeSignIn, gallery: FakeGallery) = Services(
        authentication = signIn,
        origin = "https://gallery.example".toHttpUrl(),
        http = galleryHttpClient().newBuilder().addInterceptor(gallery).build(),
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
    )
}
