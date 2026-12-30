package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import online.iric.galleb.R
import online.iric.galleb.gallery.MatchStrength
import online.iric.galleb.ui.theme.palette

/**
 * @param isFiltered whether only the filters prevent guesses. A note says so.
 * @param photos the lines of the page that show the guesses.
 */
internal fun LazyGridScope.guesses(
    state: GuessesState, isFiltered: Boolean, controller: GuessesController, heading: FocusRequester, photos: LazyGridScope.() -> Unit,
) {
    if (isFiltered) {
        item(key = "guesses-filtered") {
            Column(Modifier.fillMaxWidth().padding(top = 40.dp, bottom = 12.dp)) {
                Heading(stringResource(R.string.guesses), 20.sp)
                MutedText(stringResource(R.string.guesses_filtered), Modifier.padding(vertical = 8.dp).announced())
            }
        }
        return
    }
    if (!state.isShown) return
    item(key = "guesses") { AboutGuesses(state, controller, heading) }
    photos()
    if (state.hasMore) item(key = "guesses-more") {
        val label = when {
            !state.hasOnlyWeakLeft -> R.string.guesses_more
            state.showsWeak -> R.string.guesses_more_weak
            else -> R.string.guesses_weak
        }
        ActionButton(stringResource(label), controller::more, Modifier.padding(top = 20.dp))
    }
}

@Composable
private fun AboutGuesses(state: GuessesState, controller: GuessesController, heading: FocusRequester) {
    val problem = state.problem
    Column(Modifier.fillMaxWidth().padding(top = 40.dp, bottom = 12.dp)) {
        Heading(stringResource(R.string.guesses), 20.sp, Modifier.focusRequester(heading).focusable())
        MutedText(stringResource(R.string.guesses_note), Modifier.padding(vertical = 8.dp))
        state.understood?.let { MutedText(stringResource(R.string.guesses_understood, it), Modifier.padding(bottom = 8.dp)) }
        val hint = state.hint
        if (hint != null) {
            MutedText(hint, Modifier.announced())
        } else if (problem != null) {
            MessageBox(stringResource(R.string.guesses_problem, problem.text()), palette.error, Modifier.announced())
        } else {
            val status = when {
                state.isRunning -> stringResource(R.string.guesses_running)
                state.found.isEmpty() -> stringResource(R.string.search_nothing)
                else -> total(state)
            }
            MutedText(status, Modifier.announced())
        }
        if (state.waiting > 0) {
            MutedText(pluralStringResource(R.plurals.guesses_waiting, state.waiting, state.waiting), Modifier.announced())
        }
        if (problem != null && hint == null) ActionButton(stringResource(R.string.retry), controller::retry, Modifier.padding(top = 8.dp))
    }
}

/** How many photos are on the page. */
@Composable
private fun total(state: GuessesState): String {
    val weak = state.photos.count { it.match == MatchStrength.Weak }
    val others = state.photos.size - weak
    val weakMatches = pluralStringResource(R.plurals.weak_matches, weak, weak)
    return when {
        state.photos.isEmpty() -> stringResource(R.string.guesses_only_weak)
        others == 0 -> weakMatches
        weak > 0 -> stringResource(R.string.guesses_and_weak, photoCount(others), weakMatches)
        state.hasOnlyWeakLeft && state.photos.none { it.match == MatchStrength.Strong } ->
            stringResource(R.string.guesses_none_strong, photoCount(others))
        else -> photoCount(others)
    }
}

/** How well a photo matches, on the photo itself. */
@Composable
fun MatchBadge(match: MatchStrength) {
    val label = when (match) {
        MatchStrength.Strong -> R.string.match_strong
        MatchStrength.Possible -> R.string.match_possible
        MatchStrength.Weak -> R.string.match_weak
    }
    Text(
        stringResource(label),
        Modifier
            .padding(4.dp)
            .background(Color.Black.copy(alpha = 0.7f), RoundedCornerShape(12.dp))
            .padding(horizontal = 8.dp, vertical = 3.dp),
        color = Color.White,
        fontSize = 12.8.sp,
        lineHeight = 17.sp,
    )
}
