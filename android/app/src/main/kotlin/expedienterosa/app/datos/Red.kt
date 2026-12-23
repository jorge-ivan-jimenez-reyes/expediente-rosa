package expedienterosa.app.datos

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged

/** Hay señal. No promete que el servidor conteste: eso solo se sabe al sincronizar. */
fun Context.haySenal(): Flow<Boolean> = callbackFlow {
    val redes = getSystemService(ConnectivityManager::class.java)
    trySend(redes.getNetworkCapabilities(redes.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true)
    val aviso = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { trySend(true) }
        override fun onLost(network: Network) { trySend(false) }
    }
    redes.registerDefaultNetworkCallback(aviso)
    awaitClose { redes.unregisterNetworkCallback(aviso) }
}.distinctUntilChanged()
