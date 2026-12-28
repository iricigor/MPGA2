package online.iric.galleb.ui

import androidx.annotation.StringRes
import java.time.LocalTime
import kotlin.random.Random
import online.iric.galleb.R

enum class GreetingChoice { Varied, Hello, WelcomeBack, Off }

/** Keeps one greeting for the whole visit, unless the choice changes or the morning ends. */
class Greeting(private val random: Random = Random.Default) {
    private var choice: GreetingChoice? = null

    @StringRes
    private var text: Int? = null

    @StringRes
    fun text(wanted: GreetingChoice, hour: Int = LocalTime.now().hour): Int? {
        val isMorning = hour in 5..11
        if (wanted != choice || text == R.string.greeting_morning && !isMorning) {
            choice = wanted
            text = when (wanted) {
                GreetingChoice.Off -> null
                GreetingChoice.Hello -> R.string.greeting_hello
                GreetingChoice.WelcomeBack -> R.string.greeting_welcome_back
                GreetingChoice.Varied -> listOfNotNull(
                    R.string.greeting_hello,
                    R.string.greeting_welcome_back,
                    R.string.greeting_morning.takeIf { isMorning },
                ).random(random)
            }
        }
        return text
    }
}
