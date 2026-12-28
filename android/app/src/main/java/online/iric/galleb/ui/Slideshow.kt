package online.iric.galleb.ui

import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlin.random.Random
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import online.iric.galleb.R
import online.iric.galleb.gallery.Photo

/** How long a slideshow waits for a photo that does not load. */
private val PATIENCE = 15.seconds

/** Lies on photos of any color, with white on it. */
val photoOverlay = Color(0xA6141414)

private val overlayShape = RoundedCornerShape(12.dp)

/**
 * A slideshow in the photo viewer.
 *
 * @param first the photo that a shuffled slideshow begins with.
 * @param seed tells one shuffled order from another.
 */
@Stable
class Slideshow(isOn: Boolean, first: String, isPlaying: Boolean = isOn, seed: Int = Random.nextInt(), endedAt: String? = null) {
    var isOn by mutableStateOf(isOn)
        private set
    var isPlaying by mutableStateOf(isPlaying)
        private set
    var first by mutableStateOf(first)
        private set
    var seed by mutableIntStateOf(seed)
        private set

    /** The last photo, once it had its time and nothing follows. */
    private var endedAt by mutableStateOf(endedAt)

    fun start(photo: Photo) {
        shuffle(photo)
        isOn = true
        isPlaying = true
        endedAt = null
    }

    fun stop() {
        isOn = false
        isPlaying = false
    }

    fun pause() {
        isPlaying = false
    }

    fun play() {
        isPlaying = true
        endedAt = null
    }

    fun end(photo: Photo) {
        isPlaying = false
        endedAt = photo.id
    }

    fun hasEnded(photo: Photo) = isOn && endedAt == photo.id

    /** Makes another order, which begins with this photo so that all others are still to come. */
    fun shuffle(photo: Photo) {
        first = photo.id
        seed = Random.nextInt()
    }

    companion object {
        val Saver = listSaver<Slideshow, Any?>(
            save = { listOf(it.isOn, it.first, it.isPlaying, it.seed, it.endedAt) },
            restore = { (isOn, first, isPlaying, seed, endedAt) ->
                Slideshow(isOn as Boolean, first as String, isPlaying as Boolean, seed as Int, endedAt as String?)
            },
        )
    }
}

/**
 * The photos in one of many random orders. The same [seed] gives the same order again, in which photos that come and
 * go leave the others in their places.
 */
fun shuffled(photos: List<Photo>, first: String, seed: Int): List<Photo> {
    val (start, others) = photos.partition { it.id == first }
    return start + others.sortedBy { Random(seed xor it.id.hashCode()).nextLong() }
}

/** Goes on once the photo was on the screen for long enough. The time in the background does not count. */
@Composable
fun SlideshowTimer(photo: Photo, isLoaded: Boolean, isHeld: Boolean, seconds: Int, onNext: () -> Unit) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val currentOnNext by rememberUpdatedState(onNext)
    LaunchedEffect(photo.id, isLoaded, isHeld, seconds) {
        if (isHeld) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            delay(if (isLoaded) seconds.seconds else PATIENCE)
            currentOnNext()
        }
    }
}

/** What stands below the photos of a slideshow: the caption, and the buttons while they are shown. */
@Composable
fun SlideshowPanel(
    slideshow: Slideshow,
    photo: Photo,
    views: ViewSettings,
    showsControls: Boolean,
    onPlay: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val caption = photo.description?.caption.orEmpty()
    val label = Modifier
        .widthIn(max = 640.dp)
        .background(photoOverlay, overlayShape)
        .padding(horizontal = 14.dp, vertical = 8.dp)
    Column(
        modifier.fillMaxWidth().padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (slideshow.hasEnded(photo)) {
            Text(stringResource(R.string.slideshow_ended), label.announced(), color = Color.White)
        }
        if (views.slideshowCaptions && caption.isNotEmpty()) {
            Text(caption, label, color = Color.White, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center, maxLines = 6)
        }
        AnimatedVisibility(showsControls) { SlideshowControls(slideshow, photo, views, onPlay) }
    }
}

@Composable
private fun SlideshowControls(slideshow: Slideshow, photo: Photo, views: ViewSettings, onPlay: () -> Unit) {
    // Someone who uses keys can pause right away. Touch leaves the focus alone.
    val play = remember { FocusRequester() }
    LaunchedEffect(play) { play.requestFocus() }
    CompositionLocalProvider(LocalContentColor provides Color.White) {
        FlowRow(Modifier.clip(overlayShape).background(photoOverlay), horizontalArrangement = Arrangement.Center) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconAction(
                    if (slideshow.isPlaying) R.drawable.pause else R.drawable.play,
                    stringResource(if (slideshow.isPlaying) R.string.slideshow_pause else R.string.slideshow_play),
                    { if (slideshow.isPlaying) slideshow.pause() else onPlay() },
                    Modifier.focusRequester(play),
                )
                Row(Modifier.selectableGroup()) {
                    ViewSettings.SLIDESHOW_SECONDS.forEach { seconds ->
                        val isSelected = seconds == views.slideshowSeconds
                        val description = stringResource(R.string.slideshow_seconds_per_photo, seconds)
                        Choice(isSelected, Modifier.selectable(isSelected, role = Role.RadioButton) { views.slideshowSeconds = seconds }) {
                            Text(
                                stringResource(R.string.slideshow_seconds, seconds),
                                Modifier.clearAndSetSemantics { contentDescription = description },
                            )
                        }
                    }
                }
            }
            Row {
                Toggle(R.drawable.shuffle, stringResource(R.string.slideshow_shuffle), views.slideshowShuffle) {
                    slideshow.shuffle(photo)
                    views.slideshowShuffle = it
                }
                Toggle(R.drawable.repeat, stringResource(R.string.slideshow_repeat), views.slideshowRepeat) { views.slideshowRepeat = it }
                Toggle(R.drawable.captions, stringResource(R.string.slideshow_captions), views.slideshowCaptions) {
                    views.slideshowCaptions = it
                }
            }
        }
    }
}

@Composable
private fun Toggle(@DrawableRes icon: Int, label: String, isOn: Boolean, onChange: (Boolean) -> Unit) =
    Choice(isOn, Modifier.toggleable(isOn, role = Role.Switch, onValueChange = onChange)) { AppSymbol(icon, label) }

@Composable
private fun Choice(isChosen: Boolean, modifier: Modifier, content: @Composable () -> Unit) {
    Box(modifier.defaultMinSize(48.dp, 48.dp).padding(4.dp), propagateMinConstraints = true) {
        Box(
            Modifier.background(if (isChosen) Color.White else Color.Transparent, RoundedCornerShape(8.dp)).padding(horizontal = 6.dp),
            contentAlignment = Alignment.Center,
        ) {
            CompositionLocalProvider(LocalContentColor provides if (isChosen) Color.Black else Color.White, content)
        }
    }
}
