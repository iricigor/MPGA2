package online.iric.galleb

import kotlinx.coroutines.CoroutineScope
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import online.iric.galleb.auth.Authentication
import online.iric.galleb.auth.SignInController
import online.iric.galleb.gallery.GalleryApi

/** What the screens need from outside the app. Tests pass their own. */
class Services(authentication: Authentication, origin: HttpUrl, val http: OkHttpClient, scope: CoroutineScope) {
    val signIn = SignInController(authentication, scope)
    val api = GalleryApi(origin, http, authentication::token)
}
