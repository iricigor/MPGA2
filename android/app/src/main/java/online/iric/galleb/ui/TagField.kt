package online.iric.galleb.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.InputChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import online.iric.galleb.R
import online.iric.galleb.gallery.TAG_LENGTH
import online.iric.galleb.gallery.TAG_LIMIT
import online.iric.galleb.gallery.addTags
import online.iric.galleb.gallery.suggestTags

enum class TagProblem(@StringRes val text: Int, val limit: Int) {
    TooLong(R.string.tag_too_long, TAG_LENGTH),
    TooMany(R.string.too_many_tags, TAG_LIMIT),
}

/**
 * The tags that the user writes in a [TagField].
 *
 * @property known the tags of the album.
 */
class TagInput(
    tags: MutableState<ArrayList<String>>,
    typed: MutableState<String>,
    problem: MutableState<TagProblem?>,
    val known: List<String>,
) {
    // Android saves an ArrayList, but not every other kind of list.
    private var chosen by tags
    val tags: List<String> get() = chosen
    var typed by typed
        private set
    var problem by problem
        private set

    /** Adds the tags in the [text], which is what the field shows unless something else is taken. */
    fun take(text: String = typed): Boolean = add(text).also { if (it) typed = "" }

    fun remove(tag: String) {
        chosen = ArrayList(tags - tag)
        problem = null
    }

    /** A comma ends a tag. */
    fun type(text: String) {
        val end = text.lastIndexOf(',')
        typed = if (end >= 0 && add(text.take(end))) text.drop(end + 1).trimStart() else text
        if (end < 0) problem = null
    }

    private fun add(text: String): Boolean {
        val next = addTags(tags, text, known)
        problem = when {
            next.any { it.length > TAG_LENGTH } -> TagProblem.TooLong
            next.size > TAG_LIMIT -> TagProblem.TooMany
            else -> null
        }
        if (problem == null) chosen = ArrayList(next)
        return problem == null
    }
}

@Composable
fun rememberTagInput(tags: List<String>, known: List<String>): TagInput {
    val chosen = rememberSaveable { mutableStateOf(ArrayList(tags)) }
    val typed = rememberSaveable { mutableStateOf("") }
    val problem = rememberSaveable { mutableStateOf<TagProblem?>(null) }
    return remember(chosen, typed, problem, known) { TagInput(chosen, typed, problem, known) }
}

/**
 * Takes tags, and offers those that the album already has.
 *
 * @param without the tags that make no sense to offer.
 * @param error what else is wrong.
 */
@Composable
fun TagField(
    input: TagInput,
    label: String,
    advice: String,
    enabled: Boolean = true,
    without: List<String> = emptyList(),
    error: String? = null,
) {
    val problem = input.problem?.let { stringResource(it.text, it.limit) } ?: error
    OutlinedTextField(
        input.typed,
        input::type,
        Modifier.fillMaxWidth(),
        enabled = enabled,
        label = { Text(label) },
        supportingText = { Text(problem ?: advice, Modifier.announced()) },
        isError = problem != null,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions { if (input.typed.isBlank()) defaultKeyboardAction(ImeAction.Done) else input.take() },
        singleLine = true,
    )
    val suggestions = remember(input.known, input.tags, input.typed, without) {
        suggestTags(input.known, input.tags + without, input.typed)
    }
    if (suggestions.isNotEmpty()) {
        Column {
            MutedText(stringResource(R.string.tag_suggestions))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                suggestions.forEach { tag ->
                    SuggestionChip({ input.take(tag) }, { Text(tag) }, enabled = enabled)
                }
            }
        }
    }
    if (input.tags.isNotEmpty()) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            input.tags.forEach { tag ->
                InputChip(
                    selected = false,
                    onClick = { input.remove(tag) },
                    label = { Text(tag) },
                    enabled = enabled,
                    trailingIcon = { AppSymbol(R.drawable.close, stringResource(R.string.remove_tag), 18.dp) },
                )
            }
        }
    }
}
