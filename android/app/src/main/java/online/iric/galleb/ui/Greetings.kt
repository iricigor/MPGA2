package online.iric.galleb.ui

import androidx.annotation.StringRes
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import java.time.LocalTime
import kotlin.random.Random
import online.iric.galleb.R
import online.iric.galleb.ui.theme.palette

enum class Greeting(@StringRes val plain: Int, @StringRes val named: Int) {
    Hello(R.string.greeting_hello, R.string.greeting_hello_named),
    WelcomeBack(R.string.greeting_welcome_back, R.string.greeting_welcome_back_named),
    Morning(R.string.greeting_morning, R.string.greeting_morning_named),
}

/** Keeps one random greeting for the whole visit, unless the morning ends. */
class VisitGreeting(private val random: Random = Random.Default) {
    private var greeting: Greeting? = null

    fun at(hour: Int = LocalTime.now().hour): Greeting {
        val isMorning = hour in 5..11
        return greeting?.takeIf { isMorning || it != Greeting.Morning }
            ?: Greeting.entries.filter { isMorning || it != Greeting.Morning }.random(random).also { greeting = it }
    }
}

/** @param firstName is empty when it is not known. */
@Composable
fun GreetingText(greeting: Greeting, firstName: String, modifier: Modifier = Modifier) {
    Text(
        if (firstName.isEmpty()) stringResource(greeting.plain) else stringResource(greeting.named, firstName),
        modifier,
        color = palette.accent,
        fontSize = 20.sp,
        fontWeight = FontWeight.SemiBold,
        lineHeight = 1.25.em,
        // A very long name must not push the albums off the screen.
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
    )
}
