package online.iric.galleb.ui

import android.content.res.Resources
import android.text.format.DateFormat
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import online.iric.galleb.R
import online.iric.galleb.gallery.BestDate
import online.iric.galleb.gallery.DateSource
import online.iric.galleb.gallery.isUncertain

internal val Resources.locale: Locale get() = configuration.locales[0]

/** How complete dates are written. Months and years without a day are not affected. */
enum class DateStyle {
    European, Iso, Phone;

    fun format(date: LocalDate, locale: Locale): String = when (this) {
        European -> DateTimeFormatter.ofPattern("dd.MM.yyyy", Locale.ROOT).format(date)
        Iso -> DateTimeFormatter.ISO_LOCAL_DATE.format(date)
        Phone -> DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG).withLocale(locale).format(date)
    }
}

/** The choice of the user, which [ViewSettings] keeps. Dates are written in many places that cannot reach those. */
internal var dateStyle by mutableStateOf(DateStyle.European)

/** @param value yyyy, yyyy-mm or yyyy-mm-dd, which is written as precisely as that. A time after the day is left out. */
fun Resources.formatDate(value: String): String = when (value.length) {
    4 -> value
    7 -> DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "yMMMM"), locale).format(YearMonth.parse(value))
    else -> dateStyle.format(LocalDate.parse(value.take(10)), locale)
}

/** @return the date and time of an ISO instant where the phone is, or null when there is none. */
fun Resources.formatMoment(instant: String): String? = if (instant.isEmpty()) {
    null
} else {
    val moment = Instant.parse(instant).atZone(ZoneId.systemDefault())
    val time = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).format(moment)
    "${dateStyle.format(moment.toLocalDate(), locale)}, $time"
}

/** @param month from 1 to 12. */
fun Resources.monthName(month: Int): String =
    DateTimeFormatter.ofPattern("LLLL", locale).format(YearMonth.of(2000, month)).replaceFirstChar { it.titlecase(locale) }

/** The name of a period, by its key. */
fun Resources.periodLabel(key: String?): String = if (key == null) getString(R.string.date_none) else formatDate(key)

/** The date of an album as precisely as it is known. A date that was only inferred is never shown as a day. */
fun Resources.albumDateLabel(date: BestDate?): String = when (date?.source) {
    null -> ""
    DateSource.Album -> formatDate(date.value)
    DateSource.Uploaded, DateSource.Created -> getString(R.string.date_added, formatDate(date.value.take(7)))
    else -> formatDate(date.value.take(7))
}

fun Resources.sourceLabel(source: DateSource): String = getString(
    when (source) {
        DateSource.Assigned -> R.string.date_assigned
        DateSource.Captured -> R.string.date_captured
        DateSource.Album -> R.string.date_album
        DateSource.File -> R.string.date_file
        DateSource.Uploaded -> R.string.date_uploaded
        DateSource.Created -> R.string.date_created
    },
)

/** Tells how sure the dates of the photos in one month are, unless all of them are known. */
fun Resources.estimateHint(dates: List<BestDate?>): String {
    val uncertain = dates.filter { it.isUncertain }
    val source = uncertain.firstOrNull()?.source
    return when {
        source == null -> ""
        uncertain.size < dates.size -> getString(R.string.dates_partly_estimated)
        uncertain.all { it?.source == source } -> sourceLabel(source)
        else -> getString(R.string.dates_estimated)
    }
}