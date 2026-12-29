package online.iric.galleb

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.performScrollToNode

private val inMenu = hasAnyAncestor(hasTestTag("menu"))

/** Finds an item of the open menu, and scrolls to it when it is in a section or when the whole menu scrolls. */
@OptIn(ExperimentalTestApi::class)
fun ComposeTestRule.menuItem(text: String): SemanticsNodeInteraction {
    val item = hasText(text) and inMenu
    waitUntilExactlyOneExists(hasTestTag("menu"), 10_000L)
    val lists = onAllNodes(hasScrollToIndexAction() and inMenu)
    repeat(lists.fetchSemanticsNodes().size) { index ->
        runCatching { lists[index].performScrollToNode(item) }
    }
    waitUntilExactlyOneExists(item, 10_000L)
    return onNode(item)
}
