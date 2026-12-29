package online.iric.galleb.ui

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.mutableStateOf
import kotlin.properties.ReadWriteProperty
import kotlin.reflect.KProperty

enum class AlbumsView { List, Grid, Timeline }

enum class AlbumSort { Newest, Oldest, Name }

/** When a photo in an album shows who uploaded it. */
enum class UploaderView { Hover, Always, Never }

/** How this phone shows albums and photos. */
class ViewSettings(context: Context) {
    private val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    var albumsView by Choice(preferences, "albums", AlbumsView.entries, AlbumsView.List)
    var albumSort by Choice(preferences, "sort", AlbumSort.entries, AlbumSort.Newest)

    /** The wanted height of a row of photos, in the pixels of the website. */
    var photoSize by Choice(preferences, "photo-size", PHOTO_SIZES, 200)

    /** Whether photos are cropped to squares, rather than shown as a whole. */
    var squarePhotos by Choice(preferences, "square", listOf(false, true), false)

    var uploaderView by Choice(preferences, "uploader", UploaderView.entries, UploaderView.Hover)

    /** Whether the user's own photos stay without an uploader. */
    var uploaderOthersOnly by Choice(preferences, "uploader-others-only", listOf(false, true), true)

    /** How long a slideshow stays on a photo. */
    var slideshowSeconds by Choice(preferences, "slideshow-seconds", SLIDESHOW_SECONDS, 5)
    var slideshowShuffle by Choice(preferences, "slideshow-shuffle", listOf(false, true), false)
    var slideshowRepeat by Choice(preferences, "slideshow-repeat", listOf(false, true), false)
    var slideshowCaptions by Choice(preferences, "slideshow-captions", listOf(false, true), true)

    /** Whether the user agreed to load the map from its service. */
    var showsMap by Choice(preferences, "map", listOf(false, true), false)
    var showsOnThisDay by Choice(preferences, "on-this-day", listOf(false, true), true)

    var greeting by Choice(preferences, "greeting", GreetingChoice.entries, GreetingChoice.Varied)

    /** Which sections of the menu are open. */
    var menuTimeline by Choice(preferences, "menu-timeline", listOf(false, true), true)
    var menuAlbums by Choice(preferences, "menu-albums", listOf(false, true), true)

    private var savedDateStyle by Choice(preferences, "date-style", DateStyle.entries, DateStyle.European)
    var dates: DateStyle
        get() = savedDateStyle
        set(value) {
            savedDateStyle = value
            dateStyle = value
        }

    init {
        dateStyle = savedDateStyle
    }

    companion object {
        const val PREFERENCES = "views"
        val PHOTO_SIZES = (120..320 step 40).toList()
        val SLIDESHOW_SECONDS = listOf(3, 5, 10)
    }
}

/** One of the [options], which is kept when the app closes. */
private class Choice<T>(
    private val preferences: SharedPreferences,
    private val name: String,
    options: List<T>,
    default: T,
) : ReadWriteProperty<Any?, T> {
    private val state = mutableStateOf(
        preferences.getString(name, null).let { saved -> options.find { it.toString() == saved } } ?: default,
    )

    override fun getValue(thisRef: Any?, property: KProperty<*>): T = state.value

    override fun setValue(thisRef: Any?, property: KProperty<*>, value: T) {
        preferences.edit().putString(name, value.toString()).apply()
        state.value = value
    }
}
