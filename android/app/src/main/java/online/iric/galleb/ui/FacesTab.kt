package online.iric.galleb.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.ImageLoader
import online.iric.galleb.R
import online.iric.galleb.gallery.Person

internal val CardGap = 8.dp

/** Some people of the album next to each other. */
class PersonRow(val people: List<Person>, val columns: Int)

fun personRows(people: List<Person>, width: Dp): List<PersonRow> {
    val columns = faceColumns(width)
    return people.chunked(columns) { PersonRow(it.toList(), columns) }
}

/** How many faces fit next to each other. */
internal fun faceColumns(width: Dp): Int {
    val card = if (width < 600.dp) 104.dp else 140.dp
    return ((width + CardGap) / (card + CardGap)).toInt().coerceAtLeast(1)
}

/**
 * What stands above the people.
 *
 * @param isWaiting whether recognition has something to show or to do, so that an album without people is not empty.
 */
@Composable
fun FacesTop(
    load: Load<List<Person>>,
    canTag: Boolean,
    isWaiting: Boolean,
    onRetry: () -> Unit,
    onSignOut: () -> Unit,
    recognition: @Composable () -> Unit,
) {
    MutedText(stringResource(R.string.faces_about), Modifier.padding(top = 16.dp, bottom = 16.dp))
    recognition()
    val problem = load.problem
    if (problem != null) ProblemMessage(problem, onRetry, onSignOut)
    val people = load.data
    when {
        people == null -> if (problem == null) EmptyBox(stringResource(R.string.face_loading))
        people.isNotEmpty() || isWaiting -> Unit
        canTag -> EmptyState(stringResource(R.string.faces_empty_advice), stringResource(R.string.faces_empty))
        else -> EmptyBox(stringResource(R.string.faces_empty))
    }
}

fun LazyGridScope.personCards(
    rows: List<PersonRow>,
    albumId: String,
    images: ImageLoader,
    attempt: Int,
    onOpen: (personId: String) -> Unit,
) {
    items(rows, key = { "person-${it.people.first().id}" }, contentType = { "people" }) { row ->
        FaceRow(row.people, row.columns) { _, person, modifier ->
            PersonCard(person, albumId, images, attempt, onOpen = { onOpen(person.id) }, modifier)
        }
    }
}

@Composable
private fun PersonCard(
    person: Person,
    albumId: String,
    images: ImageLoader,
    attempt: Int,
    onOpen: () -> Unit,
    modifier: Modifier,
) {
    Column(
        modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClickLabel = stringResource(R.string.face_open), role = Role.Button, onClick = onOpen)
            .padding(vertical = 8.dp, horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        FaceImage(albumId, person.face, images, attempt, Modifier.padding(bottom = 8.dp).size(88.dp))
        Text(person.name, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, overflow = TextOverflow.Ellipsis, maxLines = 2)
        MutedText(person.presence())
    }
}

/** In how many photos somebody is, or that all of those are in the recycle bin. */
@Composable
fun Person.presence(): String = if (photoCount == 0) stringResource(R.string.person_in_bin) else photoCount(photoCount)
