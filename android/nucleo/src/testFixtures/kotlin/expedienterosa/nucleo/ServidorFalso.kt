package expedienterosa.nucleo

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.net.InetSocketAddress
import java.net.URLDecoder
import java.util.concurrent.Executors

/**
 * Un servidor de verdad (HTTP) con las reglas del «Contrato común», para probar el teléfono mientras la API no
 * las tiene todas. No sustituye a la prueba contra la API: `ServidorFalsoTest` lo compara con
 * `contrato/ejemplos/protocolo-1.json`, pero solo la API dice qué hace la API.
 */
class ServidorFalso(puerto: Int = 0) : AutoCloseable {
    private class Guardado(val contenido: JsonObject, val resultado: JsonObject)
    data class Cuerpo(val metodo: String, val ruta: String, val texto: String)

    private val http = HttpServer.create(InetSocketAddress("127.0.0.1", puerto), 0)
    private val hilos = Executors.newCachedThreadPool()
    val url get() = "http://127.0.0.1:${http.address.port}/api"

    var epoca = "epoca-1"
    /** Contesta 409 si el teléfono manda otra época. Uno viejo ignora el campo. */
    var revisaEpoca = true
    var pacientes = linkedMapOf<String, JsonObject>()
    var registros = linkedMapOf<String, JsonObject>()
    private var llaves = mutableMapOf<String, Guardado>()
    /** Cada alta como llegó: con ella se reconoce el reenvío aunque ya se haya corregido. */
    private var altas = mutableMapOf<String, JsonObject>()
    val decisiones = mutableListOf<Decision>()
    val pares = mutableListOf<ParDuplicado>()
    val jornadas = mutableListOf<Jornada>()
    var organizacion: JsonElement = JsonContrato.encodeToJsonElement(Organizacion.serializer(), ORGANIZACION)
    /** token → cuenta. Entrar con cualquier contraseña distinta de «mala» crea uno. */
    val sesiones = java.util.concurrent.ConcurrentHashMap<String, Cuenta>()
    val pedidos = java.util.Collections.synchronizedList(mutableListOf<Cuerpo>())

    /** Contesta esto en vez de lo normal, si no devuelve `null`. */
    @Volatile var enVezDe: (Cuerpo) -> Pair<Int, String>? = { null }
    /** Hace el trabajo pero corta antes de contestar. */
    @Volatile var perderRespuesta: (Cuerpo) -> Boolean = { false }

    init {
        http.executor = hilos
        http.createContext("/") { x -> x.use(::atender) }
        http.start()
    }

    override fun close() {
        http.stop(0)
        hilos.shutdownNow()
    }

    fun estudiosDe(paciente: String) = registros.values.filter { it.texto("pacienteId") == paciente && "tipo" in it }

    @Synchronized fun respaldo(): () -> Unit {
        val p = LinkedHashMap(pacientes); val r = LinkedHashMap(registros); val l = HashMap(llaves); val a = HashMap(altas); val d = decisiones.toList()
        return {
            synchronized(this) {
                pacientes = p; registros = r; llaves = l; altas = a
                decisiones.clear(); decisiones += d
                epoca = "epoca-${System.nanoTime()}"
            }
        }
    }

    private fun atender(x: HttpExchange) {
        val texto = x.requestBody.readBytes().decodeToString()
        val pedido = Cuerpo(x.requestMethod, x.requestURI.toString().removePrefix("/api"), texto)
        pedidos += pedido
        val (codigo, cuerpo) = enVezDe(pedido) ?: synchronized(this) { responder(x, pedido) }
        // Cerrar sin contestar: al cliente se le corta la conexión.
        if (perderRespuesta(pedido)) return
        val bytes = cuerpo.toByteArray()
        x.responseHeaders.add("Content-Type", "application/json")
        if (x.requestURI.path.startsWith("/api/pacientes")) x.responseHeaders.add("X-Epoca", epoca)
        x.sendResponseHeaders(codigo, if (bytes.isEmpty() || codigo == 304) -1 else bytes.size.toLong())
        if (bytes.isNotEmpty() && codigo != 304) x.responseBody.write(bytes)
    }

    private fun responder(x: HttpExchange, p: Cuerpo): Pair<Int, String> {
        val ruta = p.ruta.substringBefore('?')
        val consulta = p.ruta.substringAfter('?', "").split('&').filter { '=' in it }
            .associate { it.substringBefore('=') to URLDecoder.decode(it.substringAfter('='), "UTF-8") }
        if (ruta == "/organizacion") return 200 to organizacion.toString()
        if (ruta == "/sesion" && p.metodo == "POST") return entrar(x, p.texto)
        val token = x.requestHeaders.getFirst("Authorization")?.removePrefix("Bearer ")
        val cuenta = token?.let { sesiones[it] } ?: return 401 to """{"error":"sin sesión"}"""
        fun coordinacion() = cuenta.rol == "coordinacion"
        return when {
            ruta == "/sesion" -> 200 to """{"ok":true}""".also { sesiones.remove(token) }
            ruta == "/sync" -> sincronizar(p.texto, cuenta)
            ruta == "/pacientes" -> {
                val clave = claveComunidad(consulta["comunidad"].orEmpty())
                val lista = JsonArray(pacientes.values.filter { "fusionadaEn" !in it && claveComunidad(it.texto("comunidad")!!) == clave }.map { completa(it, cuenta) }).toString()
                val etag = "\"${lista.hashCode()}\""
                x.responseHeaders.add("ETag", etag)
                if (x.requestHeaders.getFirst("If-None-Match") == etag) 304 to "" else 200 to lista
            }
            ruta.startsWith("/pacientes/") -> pacientes[ruta.removePrefix("/pacientes/")]?.let { 200 to completa(it, cuenta).toString() } ?: (404 to """{"error":"no existe"}""")
            ruta == "/decisiones" -> {
                val desde = consulta["desde"]
                val limite = consulta["limite"]?.toInt() ?: 500
                val conocido = desde == null || desde == "0-0" || decisiones.any { it.cursor == desde }
                if (!conocido) 400 to """{"error":"Ese cursor no es de esta lista.","reiniciar":true}""" else {
                    val resto = decisiones.drop(decisiones.indexOfFirst { it.cursor == desde } + 1)
                    val pagina = resto.take(limite)
                    200 to JsonContrato.encodeToString(PaginaDecisiones(epoca, pagina, pagina.lastOrNull()?.cursor ?: desde ?: "0-0", resto.size > pagina.size))
                }
            }
            ruta == "/jornadas" -> 200 to JsonContrato.encodeToString(jornadas.toList())
            ruta == "/duplicados" -> if (!coordinacion()) 403 to """{"error":"no"}""" else {
                val inicio = consulta["cursor"]?.toInt() ?: 0
                val limite = consulta["limite"]?.toInt() ?: 50
                val fin = inicio + limite
                200 to JsonContrato.encodeToString(PaginaDuplicados(pares.drop(inicio).take(limite), pares.size, fin.toString().takeIf { fin < pares.size }))
            }
            ruta == "/duplicados/resolver" -> if (!coordinacion()) 403 to """{"error":"no"}""" else resolver(JsonContrato.parseToJsonElement(p.texto).jsonObject)
            else -> 404 to """{"error":"no existe"}"""
        }
    }

    private fun entrar(x: HttpExchange, texto: String): Pair<Int, String> {
        val o = JsonContrato.parseToJsonElement(texto).jsonObject
        val usuario = o.texto("usuario")!!
        if (o.texto("contrasena") == "mala") return 401 to """{"error":"El usuario o la contraseña no coinciden."}"""
        val rol = usuario.substringBefore('-')
        val cuenta = Cuenta(usuario, rol, "Persona Ficticia de ${rol.replaceFirstChar { it.uppercase() }}")
        val token = "token-${System.nanoTime()}"
        sesiones[token] = cuenta
        x.responseHeaders.add("Set-Cookie", "sesion=$token; Path=/api; HttpOnly")
        x.responseHeaders.add("Set-Cookie", "dispositivo-abc=aparato-1; Path=/api/sesion; HttpOnly")
        return 200 to JsonContrato.encodeToString(Entrada(token, cuenta))
    }

    fun resolver(o: JsonObject): Pair<Int, String> {
        val a = o.texto("a")!!; val b = o.texto("b")!!; val unir = o.texto("decision") == "unir"
        val vistas = o["versiones"]?.jsonObject
        if (vistas != null && listOf("a" to a, "b" to b).any { (cual, id) -> vistas[cual]!!.jsonPrimitive.int != pacientes[id]!!["version"]!!.jsonPrimitive.int }) {
            return 409 to """{"error":"Una de las dos fichas cambió desde que la viste. Revísalas otra vez."}"""
        }
        if (pacientes[a]?.contains("fusionadaEn") == true || pacientes[b]?.contains("fusionadaEn") == true) return 409 to """{"error":"Una de las dos fichas ya se había unido."}"""
        decidir(if (unir) "unir" else "separar", a, b)
        pares.removeAll { setOf(it.a?.id, it.b?.id) == setOf(a, b) }
        return 200 to """{"ok":true}"""
    }

    /** Lo que hace coordinación desde otro lado. */
    @Synchronized fun decidir(tipo: String, a: String, b: String) {
        if (tipo == "unir") {
            pacientes.computeIfPresent(b) { _, p -> JsonObject(p + ("fusionadaEn" to JsonPrimitive(a))) }
            registros.replaceAll { _, r -> if (r.texto("pacienteId") == b) JsonObject(r + ("pacienteId" to JsonPrimitive(a))) else r }
        }
        decisiones += Decision("${decisiones.size + 1}-0", tipo, a, b, "2026-12-23T10:00:00Z")
    }

    private fun completa(p: JsonObject, cuenta: Cuenta): JsonObject {
        val suyos = registros.values.filter { it.texto("pacienteId") == p.texto("id") }
        val visibles = setOf("id", "pacienteId", "tipo", "fecha", "registradoPor", "visitaId", "etapa", "avisadoPor", "avisadoEn")
        val estudios = suyos.filter { "tipo" in it }.map { e -> if (cuenta.rol == "enfermeria") JsonObject(e.filterKeys { it in visibles }) else e }
        return JsonObject(
            p + mapOf(
                "estudios" to JsonArray(estudios),
                "visitas" to JsonArray(suyos.filter { "registradaPor" in it }),
                "firmaGuardada" to JsonPrimitive(suyos.any { "firma" in it }),
            ),
        )
    }

    private fun sincronizar(texto: String, cuenta: Cuenta): Pair<Int, String> {
        val peticion = runCatching { JsonContrato.parseToJsonElement(texto).jsonObject }.getOrNull() ?: return 400 to """{"error":"no es JSON"}"""
        if (peticion["protocolo"]?.jsonPrimitive?.intOrNull != PROTOCOLO) return 426 to """{"error":"Actualiza","minimo":1,"maximo":1}"""
        if (revisaEpoca && peticion.texto("epoca").let { it != null && it != epoca }) return 409 to """{"error":"La base es otra.","epoca":"$epoca"}"""
        val resultados = peticion["eventos"]!!.jsonArray.map { it.jsonObject }.map { evento ->
            val r = aplicar(evento)
            // Lo que enfermería afirma de un papanicolaou queda por confirmar.
            val e = evento["estudio"]?.jsonObject?.takeIf { it.texto("tipo") == "papanicolaou" && cuenta.rol == "enfermeria" }
            val afirma = e != null && (e.texto("resultado") ?: "pendiente") != "pendiente"
            // Como dice el SPEC: entra pendiente y en laboratorio, y lo que afirmaba queda aparte.
            if (afirma && r.texto("estado") == "aplicado") registros.computeIfPresent(e!!.texto("id")!!) { _, g ->
                JsonObject(g - setOf("clasificacion", "conducta", "nota") + mapOf("resultado" to JsonPrimitive("pendiente"), "etapa" to JsonPrimitive("en-laboratorio")))
            }
            if (afirma && r.texto("estado") in setOf("aplicado", "repetido")) JsonObject(r + ("porConfirmar" to JsonPrimitive(true))) else r
        }
        return 200 to buildJsonObject {
            put("protocolo", 1); put("epoca", epoca)
            put("resultados", JsonArray(resultados)); put("posiblesDuplicados", buildJsonArray { })
        }.toString()
    }

    /** Un evento, como lo contesta el protocolo 1. */
    fun aplicar(evento: JsonObject): JsonObject {
        val llave = evento.texto("llave")
        fun resultado(estado: String, vararg mas: Pair<String, JsonElement>) = JsonObject(mapOf("llave" to (llave?.let(::JsonPrimitive) ?: JsonNull), "estado" to JsonPrimitive(estado)) + mas)
        motivoDeRechazo(evento)?.let { return resultado("rechazado", "motivo" to JsonPrimitive(it), "reintentable" to JsonPrimitive(false)) }
        val conflicto = { resultado("conflicto", "conflictoId" to JsonPrimitive("conflicto-${evento.toString().hashCode()}")) }
        llaves[llave]?.let {
            if (it.contenido != evento) return conflicto()
            return if (it.resultado.texto("estado") == "conflicto") it.resultado else JsonObject(it.resultado + ("estado" to JsonPrimitive("repetido")))
        }
        val tipo = evento.texto("tipo")!!
        val dato = evento[DENTRO.getValue(tipo)]!!.jsonObject
        val r = if (tipo == "alta") {
            val id = dato.texto("id")!!
            when (altas[id]) {
                null -> { pacientes[id] = JsonObject(dato + ("version" to JsonPrimitive(1))); altas[id] = dato; resultado("aplicado") }
                dato -> resultado("repetido")
                else -> conflicto()
            }
        } else {
            val nombrada = dato.texto("pacienteId")!!
            if (nombrada !in pacientes) return resultado("rechazado", "motivo" to JsonPrimitive("paciente-pendiente"), "reintentable" to JsonPrimitive(true))
            var viva = nombrada
            while (true) viva = pacientes[viva]?.texto("fusionadaEn") ?: break
            val redirigido = if (viva == nombrada) emptyArray() else arrayOf<Pair<String, JsonElement>>("redirigidoA" to JsonPrimitive(viva))
            if (tipo == "actualizacion") {
                val hoy = pacientes[nombrada]!!
                // Tras restaurar un respaldo, la misma versión puede ser otra historia: manda lo que se tenía a la vista.
                val cambioDesdeQueSeVio = dato["visto"]?.jsonObject?.let { visto -> (dato["campos"]!!.jsonObject.keys - "edadEn").any { hoy.loQueDice(it) != visto.loQueDice(it) } } == true
                if (dato["versionBase"]!!.jsonPrimitive.int != hoy["version"]!!.jsonPrimitive.int || cambioDesdeQueSeVio) conflicto() else {
                    for (id in setOf(nombrada, viva)) pacientes[id] = JsonObject(pacientes[id]!! + dato["campos"]!!.jsonObject + ("version" to JsonPrimitive(pacientes[id]!!["version"]!!.jsonPrimitive.int + 1)))
                    resultado("aplicado", *redirigido)
                }
            } else {
                val id = dato.texto("id")!!
                val puesto = JsonObject(dato + ("pacienteId" to JsonPrimitive(viva)))
                when (registros[id]) {
                    null -> { registros[id] = puesto; resultado("aplicado", *redirigido) }
                    puesto -> resultado("repetido", *redirigido)
                    else -> conflicto()
                }
            }
        }
        if (llave != null) llaves[llave] = Guardado(evento, r)
        return r
    }

    /** Ejecutable: `./gradlew :nucleo:servidorFalso` para probar la app a mano o en el emulador. */
    companion object {
        private val DENTRO = mapOf("alta" to "paciente", "estudio" to "estudio", "visita" to "visita", "actualizacion" to "actualizacion", "consentimiento" to "consentimiento")
        private val EDITABLES = setOf("nombre", "apellidoPaterno", "apellidoMaterno", "nacimiento", "edad", "edadEn", "comunidad", "municipio", "entidadNacimiento", "idExterno")
        private val CAMPOS = mapOf(
            "paciente" to EDITABLES + setOf("id", "folio", "consentimiento", "creadaPor", "creada"),
            "estudio" to setOf("id", "pacienteId", "tipo", "fecha", "resultado", "nota", "registradoPor", "visitaId", "clasificacion", "conducta", "etapa"),
            "visita" to setOf("id", "pacienteId", "fecha", "comunidad", "motivo", "registradaPor", "estado", "jornada"),
            "actualizacion" to setOf("pacienteId", "campos", "versionBase", "visto", "autor"),
            "consentimiento" to setOf("id", "pacienteId", "version", "huellaTexto", "aceptado", "registradoPor", "firma"),
        )
        private val DIA = Regex("\\d{4}-\\d{2}-\\d{2}")

        private fun JsonObject.texto(campo: String): String? = (this[campo] as? JsonPrimitive)?.takeIf { it.isString }?.content

        /** La edad se compara por el año en que nació: la misma, preguntada otro día, no es otro dato. */
        private fun JsonObject.loQueDice(campo: String): Any? =
            if (campo == "edad") (this["edad"] as? JsonPrimitive)?.intOrNull?.let { (texto("edadEn")?.take(4)?.toInt() ?: 0) - it } else texto(campo)?.ifEmpty { null }

        /** Las reglas del contrato que se pueden revisar sin mirar la base. */
        fun motivoDeRechazo(evento: JsonObject): String? {
            val nombre = DENTRO[evento.texto("tipo")] ?: return "dato-invalido:tipo"
            val dato = evento[nombre] as? JsonObject ?: return "dato-invalido:$nombre"
            (evento.keys - setOf("llave", "tipo", nombre)).firstOrNull()?.let { return "campo-desconocido:$it" }
            (dato.keys - CAMPOS.getValue(nombre)).firstOrNull()?.let { return "campo-desconocido:$it" }
            val editables = if (nombre == "actualizacion") dato["campos"]!!.jsonObject else dato
            if (nombre == "actualizacion") (editables.keys + (dato["visto"]?.jsonObject?.keys.orEmpty()) - EDITABLES).firstOrNull()?.let { return "campo-desconocido:$it" }
            for (campo in listOf("edadEn", "nacimiento")) editables.texto(campo)?.let { if (!DIA.matches(it)) return "dato-invalido:$nombre.$campo" }
            if (nombre == "consentimiento") {
                if (!Regex("[0-9a-f]{64}").matches(dato.texto("huellaTexto").orEmpty())) return "dato-invalido:consentimiento.huellaTexto"
                val trazos = dato["firma"]!!.jsonObject["trazos"]!!.jsonArray
                if (trazos.none { it.jsonArray.size >= 2 } || trazos.size > 200 || trazos.sumOf { it.jsonArray.size } > 5000) return "dato-invalido:consentimiento.firma.trazos"
                trazos.forEachIndexed { t, trazo ->
                    trazo.jsonArray.forEachIndexed { p, punto ->
                        punto.jsonArray.forEachIndexed { e, v -> if (v.jsonPrimitive.doubleOrNull !in 0.0..1.0) return "dato-invalido:consentimiento.firma.trazos.$t.$p.$e" }
                    }
                }
            }
            return null
        }

        private operator fun ClosedFloatingPointRange<Double>.contains(v: Double?) = v != null && v >= start && v <= endInclusive

        val ORGANIZACION = Organizacion(
            nombre = "Organización Ficticia",
            estados = listOf("Oaxaca", "Jalisco"),
            etiquetas = Etiquetas("Número de tarjeta"),
            consentimiento = TextoConsentimiento("prueba-1", "Consentimiento", listOf("Texto ficticio de prueba.", "No es un consentimiento válido."), ficticio = true),
        )

        @JvmStatic fun main(args: Array<String>) {
            val s = ServidorFalso(args.firstOrNull()?.toInt() ?: 8815)
            println("Servidor falso en ${s.url}. Usuarios: enfermeria-1, medico-1, coordinacion-1; cualquier contraseña. Ctrl+C para salir.")
            Thread.currentThread().join()
        }
    }
}
