package expedienterosa.nucleo

import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder

/** Un secreto guardado en el teléfono: el token y la cookie de aparato conocido. En la app va cifrado con Keystore. */
interface Secretos {
    fun leer(llave: String): String?
    /** `null` lo borra. */
    fun guardar(llave: String, valor: String?)
}

/** Pacientes que bajaron. [ilegibles] son las que esta versión no pudo leer: la bajada no se da por completa. */
/** [pacientes] es `null` si nada cambió desde el ETag que se mandó. [epoca] dice de qué base es. */
data class Bajada(val pacientes: List<PacienteRemota>?, val ilegibles: Int, val etag: String?, val epoca: String?)

/**
 * Cliente HTTP de la API. Bloquea; se llama fuera del hilo principal. Lanza [Falla].
 * [base] termina en `/api` y solo puede ser `http` si [permitirHttp] (variante de desarrollo).
 */
class ClienteApi(
    private val base: String,
    private val secretos: Secretos,
    private val permitirHttp: Boolean = false,
    private val esperaMs: Int = 30_000,
) {
    init {
        require(base.startsWith("https://") || (permitirHttp && base.startsWith("http://"))) { "La API tiene que ser https" }
    }

    /** El servidor ya no aceptó esta sesión (el token). No es lo mismo que no tener señal. */
    @Volatile var alVencer: (token: String) -> Unit = {}

    @Serializable private data class Credenciales(val usuario: String, val contrasena: String)
    @Serializable private data class ErrorServidor(val error: String, val reiniciar: Boolean = false, val epoca: String? = null)
    @Serializable private data class Versiones(val a: Int, val b: Int)
    @Serializable private data class Resolver(val a: String, val b: String, val decision: String, val versiones: Versiones)

    private class Respuesta(val codigo: Int, val cuerpo: ByteArray, val etag: String?, val epoca: String?)

    fun entrar(usuario: String, contrasena: String): Entrada {
        val r = pedir("POST", "/sesion", JsonContrato.encodeToString(Credenciales(usuario, contrasena)), sesion = false)
        if (r.codigo in 400..499) throw Falla(TipoFalla.SIN_PERMISO, errorDe(r)?.error ?: "No se pudo entrar. Inténtalo otra vez.")
        return leer(Entrada.serializer(), r)
    }

    /** Cierra la sesión de [token] en el servidor. Si no hay señal no importa: del teléfono ya se borró. */
    fun salir(token: String) {
        try {
            pedir("DELETE", "/sesion", token = token)
        } catch (_: Falla) {
        }
    }

    fun organizacion(): Organizacion = leer(Organizacion.serializer(), pedir("GET", "/organizacion", sesion = false))

    /** Los bytes del logo: `data:image/…;base64,` o una ruta del mismo servidor. Nunca de otro sitio. */
    fun logo(logo: String): ByteArray? {
        if (logo.startsWith("data:image/")) {
            val datos = logo.substringAfter(";base64,", "").ifEmpty { return null }
            return runCatching { java.util.Base64.getDecoder().decode(datos) }.getOrNull()
        }
        if (!logo.startsWith("/") || logo.startsWith("//")) return null
        val u = URI(base)
        return pedir("GET", logo, sesion = false, raiz = "${u.scheme}://${u.rawAuthority}").takeIf { it.codigo == 200 }?.cuerpo
    }

    fun sincronizar(cuerpo: String): RespuestaSync {
        val r = pedir("POST", "/sync", cuerpo)
        if (r.codigo == 400 || r.codigo == 413) throw Falla(TipoFalla.NO_SE_ACEPTO)
        return leer(RespuestaSync.serializer(), r)
    }

    fun pacientes(comunidad: String, etag: String?): Bajada {
        val r = pedir("GET", "/pacientes?comunidad=${codificar(comunidad)}", etag = etag)
        if (r.codigo == 304) return Bajada(null, 0, etag, r.epoca)
        // Una por una: una ficha con un dato que esta versión no entiende no deja sin las demás.
        val lista = leer(JsonArray.serializer(), r)
        val leidas = lista.mapNotNull { runCatching { JsonContrato.decodeFromJsonElement(PacienteRemota.serializer(), it) }.getOrNull() }
        return Bajada(leidas, lista.size - leidas.size, r.etag, r.epoca)
    }

    fun paciente(id: String): PacienteRemota = leer(PacienteRemota.serializer(), pedir("GET", "/pacientes/${codificar(id)}"))

    /** `null` si el servidor ya no reconoce ese cursor y hay que empezar de cero. */
    fun decisiones(desde: String?): PaginaDecisiones? {
        val r = pedir("GET", "/decisiones?limite=500" + desde?.let { "&desde=${codificar(it)}" }.orEmpty())
        if (r.codigo == 400 && desde != null && errorDe(r)?.reiniciar == true) return null
        return leer(PaginaDecisiones.serializer(), r)
    }

    fun jornadas(desde: String, dias: Int): List<Jornada> =
        leer(ListSerializer(Jornada.serializer()), pedir("GET", "/jornadas?desde=${codificar(desde)}&dias=$dias"))

    fun duplicados(cursor: String?): PaginaDuplicados =
        leer(PaginaDuplicados.serializer(), pedir("GET", "/duplicados?limite=50" + cursor?.let { "&cursor=${codificar(it)}" }.orEmpty()))

    /** Al unir queda [a]. Van las versiones que vio quien decide: si alguna cambió, el servidor contesta 409. */
    fun resolver(a: PacienteRemota, b: PacienteRemota, unir: Boolean) {
        val cuerpo = Resolver(a.id, b.id, if (unir) "unir" else "separar", Versiones(a.version, b.version))
        exigir(pedir("POST", "/duplicados/resolver", JsonContrato.encodeToString(cuerpo)))
    }

    private fun <T> leer(como: DeserializationStrategy<T>, r: Respuesta): T {
        exigir(r)
        return try {
            JsonContrato.decodeFromString(como, r.cuerpo.decodeToString())
        } catch (e: IllegalArgumentException) {
            // Sin la causa: el texto del error de kotlinx trae pedazos del JSON, con datos de pacientes.
            throw Falla(TipoFalla.NO_ES_ROSA)
        }
    }

    private fun exigir(r: Respuesta) {
        val tipo = when (r.codigo) {
            in 200..299 -> return
            in 300..399 -> TipoFalla.NO_ES_ROSA
            401 -> TipoFalla.SESION_VENCIDA
            403 -> TipoFalla.SIN_PERMISO
            404 -> TipoFalla.NO_EXISTE
            409 -> errorDe(r).let { throw Falla(TipoFalla.CHOCA, it?.error, epoca = it?.epoca) }
            426 -> TipoFalla.APP_VIEJA
            429 -> TipoFalla.ESPERAR
            in 500..599 -> TipoFalla.SERVIDOR_CON_PROBLEMAS
            else -> TipoFalla.NO_SE_ACEPTO
        }
        throw Falla(tipo)
    }

    private fun errorDe(r: Respuesta): ErrorServidor? =
        runCatching { JsonContrato.decodeFromString<ErrorServidor>(r.cuerpo.decodeToString()) }.getOrNull()

    private fun pedir(
        metodo: String, ruta: String, cuerpo: String? = null, etag: String? = null, sesion: Boolean = true,
        token: String? = secretos.leer(TOKEN), raiz: String = base,
    ): Respuesta {
        try {
            val c = URI(raiz + ruta).toURL().openConnection() as HttpURLConnection
            try {
                c.requestMethod = metodo
                c.connectTimeout = esperaMs
                c.readTimeout = esperaMs
                // Seguir una redirección podría mandar el token o un expediente a otro sitio.
                c.instanceFollowRedirects = false
                c.useCaches = false
                c.setRequestProperty("Accept", "application/json")
                if (sesion) c.setRequestProperty("Authorization", "Bearer ${token ?: throw Falla(TipoFalla.SESION_VENCIDA)}")
                if (ruta == "/sesion") secretos.leer(APARATO)?.let { c.setRequestProperty("Cookie", it) }
                etag?.let { c.setRequestProperty("If-None-Match", it) }
                if (cuerpo != null) {
                    c.setRequestProperty("Content-Type", "application/json")
                    c.doOutput = true
                    // Sin setFixedLengthStreamingMode: con él, un 401 sale como error de red y no como contraseña mala.
                    c.outputStream.use { it.write(cuerpo.toByteArray()) }
                }
                val codigo = c.responseCode
                if (metodo == "POST" && ruta == "/sesion" && codigo == 200) recordarAparato(c)
                if (codigo == 401 && sesion && token != null) alVencer(token)
                val datos = (if (codigo >= 400) c.errorStream else c.inputStream)?.use { it.readBytes() } ?: ByteArray(0)
                return Respuesta(codigo, datos, c.getHeaderField("ETag"), c.getHeaderField("X-Epoca"))
            } finally {
                c.disconnect()
            }
        } catch (e: IOException) {
            throw Falla(TipoFalla.SIN_SERVIDOR, causa = e)
        }
    }

    /** La cookie `dispositivo-…` le da a este teléfono su propio límite de intentos al entrar. La de `sesion` es del panel. */
    private fun recordarAparato(c: HttpURLConnection) {
        c.headerFields.filterKeys { it.equals("Set-Cookie", ignoreCase = true) }.values.flatten()
            .firstOrNull { it.startsWith("dispositivo-") }
            ?.let { secretos.guardar(APARATO, it.substringBefore(';')) }
    }

    companion object {
        const val TOKEN = "token"
        const val APARATO = "aparato"
        private fun codificar(texto: String) = URLEncoder.encode(texto, "UTF-8").replace("+", "%20")
    }
}
