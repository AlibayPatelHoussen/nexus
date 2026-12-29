package app.nexus.tv

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import app.nexus.tv.net.Api
import java.io.IOException

/** Another version of the app, given by Nexus and put in place by the system, which may ask the person first */
class Update(private val context: Context, private val api: Api) {
    /** Has the person let Nexus install its versions? Asked before: the system's own question then forgets what it was for. */
    val allowed get() = Build.VERSION.SDK_INT < 26 || context.packageManager.canRequestPackageInstalls()

    /** `progress`: 0 to 100. Null: the system has it; else what went wrong, in words. */
    suspend fun install(progress: (Int) -> Unit): String? {
        val installer = context.packageManager.packageInstaller
        Installed.session = -1
        // (one the person gave up)
        for (old in installer.mySessions) try { installer.abandonSession(old.sessionId) } catch (_: SecurityException) { /* already gone */ }
        val how = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        how.setAppPackageName(context.packageName)
        if (Build.VERSION.SDK_INT >= 31) how.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = try { installer.createSession(how) } catch (_: IOException) { return FULL }
        Installed.session = id
        var done = false
        try {
            installer.openSession(id).use { session ->
                var said = 0
                val trouble = session.openWrite("nexus", 0, -1).use { out ->
                    api.fetch("/api/tv/app/android") { piece, n, part ->
                        out.write(piece, 0, n)
                        val now = (part * 100).toInt()
                        if (now > said) progress(now.also { said = it })
                    }.also { session.fsync(out) }
                }
                if (trouble != null) return trouble
                val told = Intent(context, Installed::class.java).setAction(Installed.ACTION)
                // (the system adds what became of it)
                val change = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                session.commit(PendingIntent.getBroadcast(context, id, told, PendingIntent.FLAG_UPDATE_CURRENT or change).intentSender)
                done = true
            }
        } catch (_: IOException) {
            return FULL
        } finally {
            if (!done) try { installer.abandonSession(id) } catch (_: SecurityException) { /* already gone */ }
        }
        return null
    }

    private companion object {
        const val FULL = "Il n’y a plus assez de place sur la télévision."
    }
}

/** What becomes of the installation */
class Installed : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION || intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != session) return
        when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val ask: Intent? = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java) else intent.getParcelableExtra(Intent.EXTRA_INTENT)
                if (ask != null) context.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> {}
            else -> trouble(status)
        }
    }

    companion object {
        const val ACTION = "app.nexus.tv.INSTALLED"
        /** The installation on its way: what the system still says of one given up is no longer for anyone */
        var session = -1
        /** Told to the page that asked (null: it is no longer there) */
        var onTrouble: ((String) -> Unit)? = null

        private fun trouble(status: Int) = onTrouble?.invoke(when (status) {
            PackageInstaller.STATUS_FAILURE_ABORTED -> "Mise à jour annulée"
            PackageInstaller.STATUS_FAILURE_STORAGE -> "Il n’y a plus assez de place sur la télévision."
            // (another signature: this app was not given by this Nexus)
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "Cette app vient d’un autre Nexus : désinstalle-la, puis réinstalle-la depuis ton téléphone."
            else -> "La télévision a refusé la mise à jour."
        })
    }
}
