package app.nexus.tv

import java.util.Calendar

fun nowSeconds(): Long = System.currentTimeMillis() / 1000

/** A length: « 1:02:33 » */
fun stamp(seconds: Double): String {
    val s = seconds.toLong().coerceAtLeast(0)
    val rest = "%02d".format(s % 60)
    return if (s >= 3600) "${s / 3600}:${"%02d".format(s % 3600 / 60)}:$rest" else "${s / 60}:$rest"
}

/** The time of day at a moment (seconds since 1970): « 20:55 » */
fun hourAt(seconds: Long): String = Calendar.getInstance().run {
    timeInMillis = seconds * 1000
    "${get(Calendar.HOUR_OF_DAY)}:${"%02d".format(get(Calendar.MINUTE))}"
}
