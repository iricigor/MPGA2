package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.FilterChip
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import online.iric.galleb.R
import online.iric.galleb.gallery.Offer
import online.iric.galleb.gallery.isSamePerson
import online.iric.galleb.gallery.suggestTags
import online.iric.galleb.gallery.tidyName

private const val OFFER_COUNT = 4

/**
 * People of other albums who fit what is being typed.
 *
 * @param current the name that was there before the user typed, which needs no offers.
 */
fun suggestOffers(offers: List<Offer>, typed: String, current: String? = null): List<Offer> {
    val name = tidyName(typed)
    if (name.isEmpty() || current != null && isSamePerson(name, current)) return emptyList()
    return suggestTags(offers.map { it.name }.distinct(), emptyList(), typed)
        .flatMap { found -> offers.filter { it.name == found } }
        .take(OFFER_COUNT)
}

@Composable
fun Offer.text(): String =
    if (albums.size > 2) stringResource(R.string.offer_many, name, albums.first(), albums.size - 1)
    else stringResource(R.string.offer_in, name, listed(albums))

/** For example "A, B and C". */
@Composable
fun listed(items: List<String>): String =
    if (items.size < 2) items.firstOrNull().orEmpty()
    else stringResource(R.string.list_and, items.dropLast(1).joinToString(", "), items.last())

/** @param chosen the one that is only marked, or null when a choice is saved at once. */
@Composable
fun OfferChips(offers: List<Offer>, enabled: Boolean, onChoose: (Offer) -> Unit, isMarking: Boolean = false, chosen: Offer? = null) {
    if (offers.isEmpty()) return
    MutedText(stringResource(R.string.offer_heading))
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        offers.forEach { offer ->
            if (isMarking) FilterChip(offer == chosen, { onChoose(offer) }, { Text(offer.text()) }, enabled = enabled)
            else SuggestionChip({ onChoose(offer) }, { Text(offer.text()) }, enabled = enabled)
        }
    }
}
