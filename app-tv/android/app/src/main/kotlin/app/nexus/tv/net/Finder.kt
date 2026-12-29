package app.nexus.tv.net

import android.content.Context
import android.net.ConnectivityManager
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import java.net.Inet4Address

/** Nexus on this network: every address like the television's own is asked if it is one (/api/health, port 3001) */
class Finder(private val context: Context, private val api: Api) {
    suspend fun look(found: (String) -> Unit) {
        val own = ownAddress() ?: return
        val near = own.substringBeforeLast('.')
        val me = own.substringAfterLast('.')
        for (some in (1..254).filter { it.toString() != me }.chunked(48)) {
            coroutineScope {
                some.map { n -> async { "http://$near.$n:3001".let { if (api.isNexus(it, 2)) found(it) } } }.awaitAll()
            }
        }
    }

    private fun ownAddress(): String? {
        val network = context.getSystemService(ConnectivityManager::class.java) ?: return null
        return network.getLinkProperties(network.activeNetwork ?: return null)?.linkAddresses
            ?.map { it.address }?.firstOrNull { it is Inet4Address && it.isSiteLocalAddress }?.hostAddress
    }
}
