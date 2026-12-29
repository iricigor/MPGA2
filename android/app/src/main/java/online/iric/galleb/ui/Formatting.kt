package online.iric.galleb.ui

import android.content.res.Resources
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import java.util.Locale
import kotlin.math.roundToInt
import online.iric.galleb.R
import online.iric.galleb.auth.Account
import online.iric.galleb.auth.Provider
import online.iric.galleb.auth.SessionState
import online.iric.galleb.auth.demoAccount
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Member
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role

/** Joins the facts that are known. */
fun joinFacts(vararg facts: String?): String = facts.filterNot { it.isNullOrBlank() }.joinToString(" · ")

/** Up to two first letters. */
fun initials(name: String): String =
    name.split(Regex("\\s+")).filter { it.isNotEmpty() }.take(2)
        .joinToString("") { String(Character.toChars(it.codePointAt(0))) }
        .uppercase()

fun fileSize(bytes: Long): String = when {
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> "${(bytes / 1024.0).roundToInt()} KB"
    bytes < 1024 * 1024 * 1024 -> String.format(Locale.ROOT, "%.1f MB", bytes / (1024.0 * 1024.0))
    else -> String.format(Locale.ROOT, "%.1f GB", bytes / (1024.0 * 1024.0 * 1024.0))
}

/**
 * The provider that the user signed in with, or every linked one when that is not known.
 *
 * @param linked the names that Clerk gives the providers.
 */
fun signInProviders(linked: List<String>, used: Provider?): List<Provider> {
    val providers = linked.mapNotNull { name -> Provider.entries.find { name.contains(it.name, ignoreCase = true) } }.distinct()
    return if (used in providers) listOfNotNull(used) else providers
}

@Composable
fun photoCount(count: Int): String =
    if (count == 0) stringResource(R.string.cover_empty) else pluralStringResource(R.plurals.photos, count, count)

@Composable
fun Role.label(): String = label(LocalResources.current)

fun Role.label(resources: Resources): String = resources.getString(
    when (this) {
        Role.Admin -> R.string.role_admin
        Role.Contributor -> R.string.role_contributor
        Role.Reader -> R.string.role_reader
    },
)

/** What giving access to a person did. */
fun Member.addedText(resources: Resources): String = when (previousRole) {
    null -> resources.getString(R.string.member_added, name)
    role -> resources.getString(R.string.member_renamed, name)
    else -> resources.getString(R.string.member_role_changed, name, role.label(resources), previousRole.label(resources))
}

@Composable
fun Account.displayName(): String = name.ifEmpty { email.ifEmpty { stringResource(R.string.current_user) } }

@Composable
fun Account.displayEmail(): String = email.ifEmpty { stringResource(R.string.no_email) }

@Composable
fun Account.providerText(used: Provider?): String {
    if (this == demoAccount) return stringResource(R.string.demo_provider)
    val names = signInProviders(linkedProviders, used).map {
        stringResource(
            when (it) {
                Provider.Microsoft -> R.string.provider_microsoft
                Provider.Google -> R.string.provider_google
            },
        )
    }
    return when (names.size) {
        0 -> stringResource(R.string.provider_unknown)
        1 -> names.single()
        else -> stringResource(R.string.provider_linked, names.joinToString(" / "))
    }
}

@Composable
fun SessionState.Notice.text(): String = when (this) {
    SessionState.Notice.SessionEnded -> stringResource(R.string.session_ended)
    SessionState.Notice.Incomplete -> stringResource(R.string.sign_in_incomplete)
    SessionState.Notice.Offline -> stringResource(R.string.problem_offline)
    is SessionState.Notice.Failed -> {
        val reason = message.orEmpty().trim().trimEnd('.')
        if (reason.isEmpty()) stringResource(R.string.sign_in_failed) else stringResource(R.string.sign_in_failed_reason, reason)
    }
}

@Composable
fun Problem.text(): String = text(LocalResources.current)

fun Problem.text(resources: Resources): String = when (this) {
    Problem.Offline -> resources.getString(R.string.problem_offline)
    Problem.NoAccess -> resources.getString(R.string.no_access_title)
    is Problem.SignedOut -> message ?: resources.getString(R.string.problem_signed_out)
    is Problem.Failed -> message ?: resources.getString(R.string.problem_failed, status)
    is Problem.DescriptionChanged -> resources.getString(R.string.description_changed)
    is Problem.PhotoEdited -> resources.getString(R.string.photo_edited)
    Problem.InvalidResponse -> resources.getString(R.string.problem_invalid_response)
}

/** Why an image could not be shown, in a few words when the gallery gave no reason. */
@Composable
fun imageProblem(cause: Throwable): String = when (val problem = (cause as? GalleryException)?.problem) {
    null, Problem.Offline -> stringResource(R.string.problem_photo)
    else -> problem.text()
}
