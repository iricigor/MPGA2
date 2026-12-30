package online.iric.galleb.ui

import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import online.iric.galleb.R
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
    val hasMore = state.isCurrent && !state.isRunning && !state.isComplete && state.problem == null && state.photos.isNotEmpty()
    if (hasMore) item(key = "guesses-more") {
        ActionButton(stringResource(R.string.guesses_more), controller::more, Modifier.padding(top = 20.dp))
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
                state.photos.isEmpty() -> stringResource(R.string.search_nothing)
                else -> photoCount(state.photos.size)
            }
            MutedText(status, Modifier.announced())
        }
        if (state.waiting > 0) {
            MutedText(pluralStringResource(R.plurals.guesses_waiting, state.waiting, state.waiting), Modifier.announced())
        }
        if (problem != null && hint == null) ActionButton(stringResource(R.string.retry), controller::retry, Modifier.padding(top = 8.dp))
    }
}
