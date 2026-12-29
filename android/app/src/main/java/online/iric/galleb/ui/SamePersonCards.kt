package online.iric.galleb.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import online.iric.galleb.R
import online.iric.galleb.gallery.HumanPerson
import online.iric.galleb.gallery.isSamePerson
import online.iric.galleb.recognition.SamePerson
import online.iric.galleb.ui.theme.palette

/** How many questions appear at once. Every answer makes room for the next one. */
private const val QUESTIONS_AT_ONCE = 6

/** Compares the album with the others for as long as this is on the screen. */
@Composable
fun FollowAcross(across: AcrossController, gallery: GalleryViewModel) {
    // Tells for which albums recognition is on.
    val albums by gallery.albums.state.collectAsStateWithLifecycle()
    LaunchedEffect(gallery) { if (gallery.albums.state.value.data == null) gallery.albums.refresh() }
    LaunchedEffect(across, albums.data, across.loadKey) { if (albums.data != null) across.load() }
    LaunchedEffect(across, albums.data, across.compareKey) { across.compare() }
}

/** Asks whether people of other albums are the same as those of this one. Only a "yes" connects them. */
fun LazyGridScope.samePersonCards(across: AcrossController, albumId: String, images: ImageLoader, attempt: Int) {
    val questions = across.questions
    val problem = across.answer?.problem
    if (questions.isEmpty() && problem == null) return
    item(key = "same-title", contentType = "title") {
        Column {
            SectionTitle(R.string.same_title, R.string.same_about)
            if (problem != null) ErrorText(problem.text())
        }
    }
    items(
        questions.take(QUESTIONS_AT_ONCE),
        key = { "same-${it.here(albumId).id}-${it.other.main.id}" },
        contentType = { "same" },
    ) { question ->
        SamePersonCard(question, albumId, images, attempt, isBusy = across.isAnswering) { across.answer(question, it) }
    }
    if (questions.size > QUESTIONS_AT_ONCE) {
        item(key = "same-more", contentType = "same-more") {
            MutedText(stringResource(R.string.same_more, questions.size - QUESTIONS_AT_ONCE))
        }
    }
}

@Composable
private fun SamePersonCard(
    question: SamePerson,
    albumId: String,
    images: ImageLoader,
    attempt: Int,
    isBusy: Boolean,
    onReply: (Reply) -> Unit,
) {
    val here = question.here(albumId)
    val there = question.other.main
    val isSameName = isSamePerson(here.name, there.name)
    val both = if (isSameName) stringResource(R.string.same_quoted, here.name) else stringResource(R.string.same_both, here.name, there.name)
    Column(
        Modifier
            .padding(bottom = 12.dp)
            .fillMaxWidth()
            .border(1.dp, palette.border, RoundedCornerShape(12.dp))
            .padding(16.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        Heading(
            if (isSameName) stringResource(R.string.same_question, here.name)
            else stringResource(R.string.same_question_names, here.name, there.name),
            17.6.sp,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Side(here, albums = 1, images, attempt, Modifier.weight(1f))
            Side(there, question.other.people.size, images, attempt, Modifier.weight(1f))
        }
        MutedText(stringResource(if (question.byName) R.string.same_by_name else R.string.same_by_face))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Answer(R.string.recognition_yes, stringResource(if (isSameName) R.string.same_yes_one else R.string.same_yes_both, both), isBusy) { onReply(Reply.Yes) }
            Answer(R.string.recognition_no, stringResource(if (isSameName) R.string.same_no_one else R.string.same_no_both, both), isBusy) { onReply(Reply.No) }
            Answer(R.string.same_later, stringResource(R.string.same_later_about, both), isBusy) { onReply(Reply.Later) }
        }
    }
}

@Composable
private fun Answer(text: Int, spoken: String, isBusy: Boolean, onClick: () -> Unit) =
    ActionButton(stringResource(text), onClick, Modifier.semantics { contentDescription = spoken }, enabled = !isBusy)

@Composable
private fun Side(person: HumanPerson, albums: Int, images: ImageLoader, attempt: Int, modifier: Modifier) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        FaceImage(person.albumId, person.face, images, attempt, Modifier.padding(bottom = 8.dp).size(88.dp))
        Text(person.name, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
        val place = if (albums > 1) stringResource(R.string.same_albums, person.albumTitle, albums - 1) else person.albumTitle
        Text(place, color = palette.muted, fontSize = 14.4.sp, textAlign = TextAlign.Center)
    }
}

/** Tells what became of the last answer. A problem stays above the questions instead. */
@Composable
fun SamePersonMessage(across: AcrossController) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val answer = across.answer?.takeIf { it.problem == null } ?: return
    LaunchedEffect(answer) {
        val (here, there) = answer.here to answer.there
        context.tell(
            when (answer.reply) {
                Reply.Yes -> resources.getString(R.string.person_connected, here.name, there.name, there.albumTitle)
                Reply.No -> resources.getString(R.string.same_not, here.name, there.name, there.albumTitle)
                Reply.Later -> resources.getString(R.string.same_postponed)
            },
        )
        across.clear()
    }
}
