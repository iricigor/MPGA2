package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.ImageLoader
import online.iric.galleb.R
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoComment
import online.iric.galleb.gallery.Reactions
import online.iric.galleb.gallery.ResponseRules
import online.iric.galleb.gallery.Uploader
import online.iric.galleb.ui.theme.palette

/** Lies on a photo of the grid that somebody reacted to or commented on. */
@Composable
fun ResponseBadge(photo: Photo, modifier: Modifier) {
    val counts = listOf(
        Triple(photo.reactionCount, R.drawable.reaction, R.plurals.reactions),
        Triple(photo.commentCount, R.drawable.comment, R.plurals.comments),
    ).filter { (count) -> count > 0 }
    if (counts.isEmpty()) return
    val description = counts.map { (count, _, name) -> pluralStringResource(name, count, count) }.joinToString()
    Row(
        modifier
            .padding(4.dp)
            .background(Color.Black.copy(alpha = 0.65f), CircleShape)
            .padding(horizontal = 8.dp, vertical = 4.dp)
            .clearAndSetSemantics { contentDescription = description },
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        for ((count, icon) in counts) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                CompositionLocalProvider(LocalContentColor provides Color.White) { AppSymbol(icon, size = 15.dp) }
                Text(count.toString(), color = Color.White, fontSize = 12.8.sp)
            }
        }
    }
}

/** What members did with the photo, for the end of its information panel. Loads it whenever it appears. */
@Composable
fun ResponseSection(controller: ResponsesController, rules: ResponseRules, images: ImageLoader) {
    var showsPeople by rememberSaveable { mutableStateOf(false) }
    key(controller) {
        LaunchedEffect(Unit) { controller.load() }
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            HorizontalDivider(Modifier.padding(vertical = 4.dp), color = palette.border)
            Reactions(controller.reactions, rules, images, showsPeople, onShowPeople = { showsPeople = it })
            HorizontalDivider(Modifier.padding(vertical = 4.dp), color = palette.border)
            Comments(controller.comments, rules, images)
        }
    }
}

@Composable
private fun Reactions(
    controller: ReactionsController,
    rules: ResponseRules,
    images: ImageLoader,
    showsPeople: Boolean,
    onShowPeople: (Boolean) -> Unit,
) {
    val reactions = controller.reactions
    val problem = controller.problem
    Heading(stringResource(R.string.reactions), 17.6.sp)
    DisableSelection {
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(6.dp)) {
            for (reaction in rules.reactions) {
                ReactionButton(
                    reaction,
                    count = reactions?.items.orEmpty().count { it.reaction == reaction },
                    isMine = reactions?.mine == reaction,
                    onChoose = { controller.choose(reaction) },
                    Modifier.weight(1f, fill = false),
                )
            }
        }
    }
    if (problem != null) {
        val reason = problem.text()
        ErrorText(if (controller.isRefused) stringResource(R.string.reaction_refused, reason) else reason)
        if (!controller.isRefused) ToolButton(stringResource(R.string.retry), controller::load)
    }
    if (reactions != null && reactions.items.isNotEmpty()) People(reactions, images, showsPeople, onShowPeople)
}

@Composable
private fun ReactionButton(reaction: String, count: Int, isMine: Boolean, onChoose: () -> Unit, modifier: Modifier) {
    val name = reactionName(reaction)
    val description = if (count == 0) name else pluralStringResource(R.plurals.reaction_people, count, name, count)
    val shape = RoundedCornerShape(8.dp)
    Column(
        modifier
            .width(72.dp)
            .heightIn(min = 56.dp)
            .clip(shape)
            .background(if (isMine) palette.accent.copy(alpha = 0.22f) else Color.Transparent)
            .border(if (isMine) 2.dp else 1.dp, if (isMine) palette.accent else palette.controlBorder, shape)
            .toggleable(isMine, role = Role.Button) { onChoose() }
            .semantics { contentDescription = description }
            .padding(vertical = 4.dp),
        Arrangement.Center,
        Alignment.CenterHorizontally,
    ) {
        Text(reaction, Modifier.clearAndSetSemantics { }, fontSize = 20.sp, maxLines = 1)
        // Keeps its line, so that the buttons do not change their height.
        Text(
            if (count == 0) "" else count.toString(),
            Modifier.clearAndSetSemantics { },
            fontSize = 12.8.sp,
            fontWeight = if (isMine) FontWeight.Bold else FontWeight.Normal,
            maxLines = 1,
        )
    }
}

@Composable
private fun People(reactions: Reactions, images: ImageLoader, isOpen: Boolean, onOpen: (Boolean) -> Unit) {
    val state = stringResource(if (isOpen) R.string.people_shown else R.string.people_hidden)
    DisableSelection {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .clickable(role = Role.Button) { onOpen(!isOpen) }
                .semantics { stateDescription = state },
            Arrangement.SpaceBetween,
            Alignment.CenterVertically,
        ) {
            Text(stringResource(R.string.reaction_who))
            Box(Modifier.rotate(if (isOpen) 180f else 0f)) { AppSymbol(R.drawable.chevron_down, size = 20.dp) }
        }
    }
    if (!isOpen) return
    for (item in reactions.items) {
        val name = reactionName(item.reaction)
        Row(
            Modifier.fillMaxWidth().semantics(mergeDescendants = true) { },
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
        ) {
            val person = item.person.orFormer()
            Picture(person, images, 28.dp)
            Text(person.label(), Modifier.weight(1f))
            Text(item.reaction, Modifier.clearAndSetSemantics { contentDescription = name }, fontSize = 18.sp)
        }
    }
}

@Composable
private fun Comments(controller: CommentsController, rules: ResponseRules, images: ImageLoader) {
    var deletedId by rememberSaveable { mutableStateOf<String?>(null) }
    // Not saved, so that turning the phone does not open the keyboard.
    var openedId by remember { mutableStateOf<String?>(null) }
    val items = controller.items
    val problem = controller.problem
    val list = @Composable { comments: List<PhotoComment> ->
        for (comment in comments) {
            key(comment.id) {
                Comment(
                    comment, controller, rules, images,
                    takesFocus = openedId == comment.id,
                    onEdit = {
                        openedId = comment.id
                        controller.edit(comment)
                    },
                    onDelete = {
                        controller.clear()
                        deletedId = comment.id
                    },
                )
            }
        }
    }
    Heading(stringResource(R.string.comments), 17.6.sp)
    if (controller.notice == CommentNotice.Deleted) NoticeText(stringResource(R.string.comment_deleted))
    list(items.orEmpty())
    when {
        problem != null -> {
            ErrorText(problem.text())
            ToolButton(stringResource(R.string.retry), controller::retry)
        }
        items == null || controller.isLoading && controller.hasMore -> NoticeText(stringResource(R.string.comments_loading))
        controller.hasMore -> ToolButton(stringResource(R.string.comments_more), controller::loadMore)
        items.isEmpty() -> MutedText(stringResource(R.string.comments_none))
    }
    list(controller.added)
    CommentField(
        stringResource(R.string.comment_new), controller.draft, { controller.draft = it }, rules.commentLength,
        controller.refusal?.takeIf { it.commentId == null },
        isBusy = controller.isSaving,
        action = stringResource(R.string.comment_post),
        onSend = { controller.post(rules.commentLength) },
        content = items?.size to controller.added.size,
        notice = stringResource(R.string.comment_posted).takeIf { controller.notice == CommentNotice.Posted },
    )
    deletedId?.let(controller::find)?.let { comment ->
        DeleteComment(comment, controller) {
            deletedId = null
        }
    }
}

@Composable
private fun Comment(
    comment: PhotoComment,
    controller: CommentsController,
    rules: ResponseRules,
    images: ImageLoader,
    takesFocus: Boolean,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    val author = comment.author.orFormer()
    val edit = controller.edits[comment.id]
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
        Picture(author, images, 28.dp)
        Column(Modifier.weight(1f)) {
            Column(Modifier.semantics(mergeDescendants = true) { }) {
                Text(author.label(), fontWeight = FontWeight.SemiBold)
                MutedText(
                    joinFacts(
                        LocalResources.current.formatMoment(comment.createdAt),
                        if (comment.editedAt.isEmpty()) null else stringResource(R.string.comment_edited),
                    ),
                )
                if (edit == null) Text(comment.text, Modifier.padding(top = 4.dp))
            }
            if (edit != null) {
                CommentField(
                    stringResource(R.string.comment_edit), edit, { controller.changeEdit(comment.id, it) }, rules.commentLength,
                    controller.refusal?.takeIf { it.commentId == comment.id },
                    isBusy = controller.isSaving,
                    action = stringResource(R.string.save),
                    onSend = { controller.saveEdit(comment.id, rules.commentLength) },
                    onCancel = { controller.cancelEdit(comment.id) },
                    takesFocus = takesFocus,
                )
            } else if (comment.canEdit || comment.canDelete) {
                CommentActions(comment, onEdit, onDelete)
            }
            if (controller.notice == CommentNotice.Saved(comment.id)) NoticeText(stringResource(R.string.comment_saved))
        }
    }
}

@Composable
private fun CommentActions(comment: PhotoComment, onEdit: () -> Unit, onDelete: () -> Unit) {
    val editing = stringResource(R.string.comment_edit_yours)
    val deleting =
        if (comment.author?.isSelf == true) stringResource(R.string.comment_delete_yours)
        else stringResource(R.string.comment_delete_by, comment.writer())
    DisableSelection {
        // Lines up the words of the buttons with the comment.
        Row(Modifier.offset(x = (-12).dp)) {
            if (comment.canEdit) {
                QuietButton(stringResource(R.string.comment_edit_action), onEdit, Modifier.semantics { contentDescription = editing })
            }
            if (comment.canDelete) {
                QuietButton(stringResource(R.string.delete), onDelete, Modifier.semantics { contentDescription = deleting })
            }
        }
    }
}

/**
 * A text field with its buttons. All of them stay above the keyboard while the user is typing.
 *
 * @param content changes when there is something new above the field.
 */
@Composable
private fun CommentField(
    label: String,
    text: String,
    onChange: (String) -> Unit,
    limit: Int,
    refusal: Refusal?,
    isBusy: Boolean,
    action: String,
    onSend: () -> Unit,
    onCancel: (() -> Unit)? = null,
    takesFocus: Boolean = false,
    content: Any? = null,
    notice: String? = null,
) {
    val view = remember { BringIntoViewRequester() }
    val focus = remember { FocusRequester() }
    var isFocused by remember { mutableStateOf(false) }
    // Grows with every line of the text.
    var height by remember { mutableIntStateOf(0) }
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current)
    LaunchedEffect(isFocused, height, keyboard, content, refusal, notice) {
        if (isFocused) {
            // The next frame knows where everything is now.
            withFrameNanos { }
            view.bringIntoView()
        }
    }
    LaunchedEffect(Unit) { if (takesFocus) focus.requestFocus() }
    val hint = when (refusal) {
        is Refusal.Empty -> stringResource(R.string.comment_empty)
        is Refusal.TooLong -> stringResource(R.string.comment_too_long, limit)
        is Refusal.Failed -> refusal.problem.text()
        null -> stringResource(R.string.comment_length, text.length, limit).takeIf { text.length > limit * 0.8 }
    }
    DisableSelection {
        Column(Modifier.fillMaxWidth().bringIntoViewRequester(view).onSizeChanged { height = it.height }) {
            OutlinedTextField(
                text,
                onChange,
                Modifier.fillMaxWidth().focusRequester(focus).onFocusChanged { isFocused = it.isFocused },
                label = { Text(label) },
                supportingText = hint?.let {
                    { Text(it, if (refusal != null) Modifier.announced() else Modifier) }
                },
                isError = refusal != null || text.length > limit,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                maxLines = 6,
            )
            Row(Modifier.fillMaxWidth().padding(top = 4.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                ActionButton(action, onSend, isPrimary = true, enabled = !isBusy)
                if (onCancel != null) QuietButton(stringResource(R.string.cancel), onCancel, enabled = !isBusy)
                if (notice != null) NoticeText(notice)
            }
        }
    }
}

@Composable
private fun DeleteComment(comment: PhotoComment, controller: CommentsController, onClose: () -> Unit) {
    val isBusy = controller.isSaving
    val failure = controller.refusal as? Refusal.Failed
    val close = {
        controller.clear()
        onClose()
    }
    AlertDialog(
        onDismissRequest = { if (!isBusy) close() },
        title = { Text(stringResource(R.string.comment_delete_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    if (comment.author?.isSelf == true) stringResource(R.string.comment_delete_text_yours)
                    else stringResource(R.string.comment_delete_text, comment.writer()),
                )
                if (failure?.commentId == comment.id) ErrorText(failure.problem.text())
            }
        },
        confirmButton = {
            Button(enabled = !isBusy, onClick = { controller.delete(comment.id, onClose) }) { Text(stringResource(R.string.delete)) }
        },
        dismissButton = { TextButton(enabled = !isBusy, onClick = close) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
private fun ErrorText(text: String) = Text(text, Modifier.announced(), color = palette.error.text)

@Composable
private fun NoticeText(text: String) = MutedText(text, Modifier.announced())

/** Somebody who never had a public name still gets a line. */
@Composable
private fun Uploader?.orFormer() = this ?: Uploader("", stringResource(R.string.former_member))

@Composable
private fun PhotoComment.writer() = author?.name ?: stringResource(R.string.former_member_by)

@Composable
private fun reactionName(reaction: String): String = when (reaction) {
    "❤️" -> stringResource(R.string.reaction_like)
    "😂" -> stringResource(R.string.reaction_funny)
    "😮" -> stringResource(R.string.reaction_wow)
    "👏" -> stringResource(R.string.reaction_well_done)
    "🎉" -> stringResource(R.string.reaction_celebrate)
    "😢" -> stringResource(R.string.reaction_sad)
    else -> reaction
}