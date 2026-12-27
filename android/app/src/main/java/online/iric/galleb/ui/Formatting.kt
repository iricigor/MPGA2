package online.iric.galleb.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.roundToInt
import online.iric.galleb.R
import online.iric.galleb.auth.Account
import online.iric.galleb.auth.Provider
import online.iric.galleb.auth.SessionState
import online.iric.galleb.auth.demoAccount
import online.iric.galleb.gallery.GalleryException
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
    else -> String.format(Locale.ROOT, "%.1f MB", bytes / (1024.0 * 1024.0))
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
fun longDate(date: LocalDate): String =
    DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG).withLocale(LocalConfiguration.current.locales[0]).format(date)

@Composable
fun photoCount(count: Int): String = pluralStringResource(R.plurals.photos, count, count)

@Composable
fun Role.label(): String = stringResource(
    when (this) {
        Role.Admin -> R.string.role_admin
        Role.Contributor -> R.string.role_contributor
        Role.Reader -> R.string.role_reader
    },
)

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
fun Problem.text(): String = when (this) {
    Problem.Offline -> stringResource(R.string.problem_offline)
    Problem.NoAccess -> stringResource(R.string.no_access_title)
    is Problem.SignedOut -> message ?: stringResource(R.string.problem_signed_out)
    is Problem.Failed -> message ?: stringResource(R.string.problem_failed, status)
    Problem.InvalidResponse -> stringResource(R.string.problem_invalid_response)
}

/** Why an image could not be shown, in a few words when the gallery gave no reason. */
@Composable
fun imageProblem(cause: Throwable): String = when (val problem = (cause as? GalleryException)?.problem) {
    null, Problem.Offline -> stringResource(R.string.problem_photo)
    else -> problem.text()
}
