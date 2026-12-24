package expedienterosa.nucleo

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.Clock
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.TextStyle
import java.util.Locale
import java.util.UUID

/** Lo escrito en el alta. Todo empieza vacío: un valor puesto por la app se guardaría como si lo hubiera dicho la paciente. */
@kotlinx.serialization.Serializable
data class NuevaPaciente(
    val nombre: String = "",
    val apellidoPaterno: String = "",
    val apellidoMaterno: String = "",
    val sabeFecha: Boolean = false,
    /** AAAA-MM-DD, o lo que se lleve escrito. */
    val nacimiento: String = "",
    val edad: String = "",
    val comunidad: String = "",
    val municipio: String = "",
    val entidadNacimiento: String = "",
    val idExterno: String = "",
) {
    /** Qué falta, con las palabras del botón «Falta: …». */
    fun faltan(organizacion: Organizacion, hoy: LocalDate): List<String> = buildList {
        if (nombre.isBlank()) add("nombre")
        if (apellidoPaterno.isBlank()) add("apellido paterno")
        if (comunidad.isBlank()) add("comunidad")
        if (sabeFecha) {
            if (!nacimientoSirve(nacimiento, hoy)) add("fecha de nacimiento")
        } else if (edad.trim().toIntOrNull() !in EDADES) {
            add("edad de ${EDADES.first} a ${EDADES.last}")
        }
        val f = organizacion.formulario
        if (f.municipio == Campo.OBLIGATORIO && municipio.isBlank()) add("municipio")
        if (f.entidadNacimiento == Campo.OBLIGATORIO && entidadNacimiento.isBlank()) add("entidad de nacimiento")
        if (f.idExterno == Campo.OBLIGATORIO && idExterno.isBlank()) add(organizacion.etiquetas.idExterno)
    }

    /** Si dice de quién es lo mismo que [otra]: con otros datos, una firma ya tomada no vale. */
    fun esLaMismaQue(otra: NuevaPaciente): Boolean = identidad == otra.identidad

    private val identidad
        get() = listOf(nombre, apellidoPaterno, apellidoMaterno, if (sabeFecha) nacimiento else edad, comunidad, entidadNacimiento, idExterno).map { it.trim() } + sabeFecha

    companion object {
        /** Las mismas que pide el iPhone en el alta. */
        val EDADES = 12..110
    }
}

internal fun nacimientoSirve(texto: String, hoy: LocalDate): Boolean =
    runCatching { LocalDate.parse(texto.trim()) }.getOrNull()?.let { it <= hoy && it.year >= hoy.year - 120 } == true

data class NuevoEstudio(
    val tipo: TipoEstudio,
    val resultado: ResultadoEstudio = ResultadoEstudio.PENDIENTE,
    val clasificacion: String = "",
    val conducta: Conducta? = null,
    val nota: String = "",
)

/**
 * Guarda lo que captura la persona. Cada registro queda junto con su evento en la misma transacción:
 * o quedan los dos o ninguno.
 */
class Captura(
    private val almacen: Almacen,
    private val reloj: Clock,
    /** Llaves de los eventos que van hacia el servidor en este momento: ver [Sincronizador]. */
    private val enCamino: Set<String> = emptySet(),
    /** Quién registra. */
    private val cuenta: () -> Cuenta,
) {
    private fun autor() = cuenta().nombre

    /**
     * [deNuevo] es una ficha que el servidor perdió al volver a un respaldo. Conserva su id y su folio, así que lo que
     * esperaba en la cola entra con esta alta. Si el teléfono que la dio de alta la vuelve a mandar, el servidor ve el
     * mismo id con otro contenido y decide coordinación: no quedan dos.
     */
    fun alta(datos: NuevaPaciente, organizacion: Organizacion, firma: Firma, deNuevo: String? = null): Ficha = almacen.enTransaccion {
        val perdida = deNuevo?.let { id ->
            if (id !in almacen.conjunto(Ajuste.NO_ESTAN)) throw DatoInvalido("El servidor ya tiene a esta paciente. No hace falta registrarla otra vez.")
            almacen.ficha(id) ?: throw DatoInvalido("Esta paciente ya no está en el teléfono.")
        }
        val texto = organizacion.consentimiento ?: throw DatoInvalido("Falta bajar el texto de consentimiento. Conéctate y sincroniza.")
        val hoy = reloj.hoy()
        val faltan = datos.faltan(organizacion, hoy)
        if (faltan.isNotEmpty()) throw DatoInvalido("Falta: ${faltan.joinToString(", ")}")
        if (!firma.sirve) throw DatoInvalido("Sin firma de consentimiento no se puede guardar.")

        val ahora = reloj.ahoraIso()
        val quien = autor()
        val formulario = organizacion.formulario
        val paciente = Paciente(
            id = perdida?.id ?: nuevoId(),
            folio = perdida?.paciente?.folio?.ifEmpty { null } ?: nuevoFolio(),
            nombre = datos.nombre.trim(),
            apellidoPaterno = datos.apellidoPaterno.trim(),
            apellidoMaterno = datos.apellidoMaterno.limpio(),
            nacimiento = if (datos.sabeFecha) datos.nacimiento.trim() else null,
            edad = if (datos.sabeFecha) null else datos.edad.trim().toInt(),
            edadEn = if (datos.sabeFecha) null else hoy.toString(),
            comunidad = datos.comunidad.trim(),
            // Un campo que esta organización no usa no viaja, aunque se haya escrito antes de cambiar la configuración.
            // Si vuelve a registrarse conserva el que ya tenía: nadie lo cambió.
            municipio = if (formulario.municipio == Campo.OCULTO) perdida?.let { datos.municipio.limpio() ?: it.paciente.municipio } else datos.municipio.limpio(),
            entidadNacimiento = if (formulario.entidadNacimiento == Campo.OCULTO) perdida?.let { datos.entidadNacimiento.limpio() ?: it.paciente.entidadNacimiento } else datos.entidadNacimiento.limpio(),
            idExterno = if (formulario.idExterno == Campo.OCULTO) perdida?.let { datos.idExterno.limpio() ?: it.paciente.idExterno } else datos.idExterno.limpio(),
            consentimiento = ahora,
            creadaPor = quien,
            creada = ahora,
        )
        if (perdida != null && !puedeSerElla(perdida.paciente, paciente)) {
            throw DatoInvalido("Estos datos parecen de otra persona. Si es ella, déjalos como estaban y corrígelos después. Si no, regístrala como nueva.")
        }
        val consentimiento = Consentimiento(nuevoId(), paciente.id, texto.version, texto.huella, ahora, quien, firma)
        val ficha = Ficha(paciente)
        almacen.guardar(ficha)
        encolar(Evento.DeAlta(nuevoId(), paciente), paciente.id)
        encolar(Evento.DeConsentimiento(nuevoId(), consentimiento), paciente.id, consentimiento.id)
        for (llave in listOf(Ajuste.NO_ESTAN, Ajuste.FICHAS_POR_CONCILIAR)) almacen.quitarDe(llave, setOf(paciente.id))
        ficha
    }

    /** La paciente vino hoy. Si ya hay visita de hoy, la devuelve sin duplicar. */
    fun visita(fichaId: String): Visita = almacen.enTransaccion { visitaDeHoy(fichaId) }

    /** El estudio cuelga de la visita de hoy; si no hay, la crea en la misma transacción. */
    fun estudio(fichaId: String, nuevo: NuevoEstudio): EstudioLocal {
        val nota = nuevo.nota.limpio()
        val clasificacion = nuevo.clasificacion.limpio()
        if ((nota?.length ?: 0) > 500) throw DatoInvalido("La nota no puede pasar de 500 caracteres.")
        if ((clasificacion?.length ?: 0) > 100) throw DatoInvalido("La clasificación no puede pasar de 100 caracteres.")
        return almacen.enTransaccion {
            val visita = visitaDeHoy(fichaId)
            val etapa = when {
                nuevo.resultado != ResultadoEstudio.PENDIENTE -> Etapa.INTERPRETADO
                nuevo.tipo == TipoEstudio.PAPANICOLAOU -> Etapa.EN_LABORATORIO
                else -> Etapa.TOMADO
            }
            val estudio = Estudio(
                nuevoId(), fichaId, nuevo.tipo, reloj.ahoraIso(), nuevo.resultado, nota, autor(), visita.id, clasificacion, nuevo.conducta, etapa,
            )
            val local = estudio.local()
            almacen.guardar(local)
            encolar(Evento.DeEstudio(nuevoId(), estudio), fichaId, estudio.id)
            local
        }
    }

    /**
     * Corrige datos de la paciente. Solo viajan los [campos] que cambiaron, con la versión que la persona tenía
     * enfrente: [vista] es la ficha como estaba al abrir el formulario. Si alguien más la cambió desde entonces,
     * aunque ese cambio ya haya bajado, el servidor no lo pisa y decide coordinación. La versión no basta: al volver a un
     * respaldo se repite con otra historia, y por eso también viaja lo que se tenía a la vista.
     *
     * Si lo que se corrige es un alta que nunca entró, vale la regla del alta nueva: con otra identidad, la paciente
     * vuelve a firmar. Para eso son [firma] y [organizacion].
     */
    fun corregir(vista: Ficha, campos: CamposEditables, firma: Firma? = null, organizacion: Organizacion? = null) {
        val fichaId = vista.id
        val limpios = revisar(campos)
        almacen.enTransaccion {
            val ficha = fichaParaCapturar(fichaId)
            val paciente = ficha.paciente.con(limpios)
            almacen.guardar(ficha.copy(paciente = paciente))

            val suyos = almacen.eventos(EstadoEvento.PENDIENTE).filter { it.pacienteId == fichaId }
            val altaMala = suyos.firstOrNull { it.tipo == "alta" && it.motivo != null && !it.reintentable }
            // De lo guardado por la primera versión no se sabe la cuenta: lo arregla quien esté.
            if (altaMala?.cuenta != null && altaMala.cuenta != cuenta().login) {
                throw DatoInvalido("El alta de esta paciente la capturó ${ficha.paciente.creadaPor} y no ha entrado al servidor. Solo se puede corregir con su cuenta.")
            }
            // Cambiarla ahora perdería la respuesta, y corregir aparte dejaría la firma nueva sin guardar.
            if (altaMala != null && altaMala.llave in enCamino) {
                throw DatoInvalido("El alta de esta paciente se está mandando otra vez. Espera un momento y vuelve a guardar: lo que escribiste y la firma siguen aquí.")
            }
            // Si el último intento se cortó, vale lo último que se supo: la rechazaron. Y si esa vez sí entró, el servidor
            // ve el mismo id con otro contenido y decide coordinación.
            if (altaMala != null) {
                // El servidor no tiene a la paciente: se arregla el alta misma, que si no se rechazaría siempre.
                // Sigue a nombre de quien la capturó; el consentimiento, de quien lo recogió.
                val esOtra = limpios.cambianQuienEs
                val arreglada = paciente.copy(consentimiento = if (esOtra) reloj.ahoraIso() else paciente.consentimiento)
                almacen.guardar(ficha.copy(paciente = arreglada))
                almacen.reemplazar(altaMala.llave, guardado(Evento.DeAlta(nuevoId(), arreglada), fichaId).copy(cuenta = altaMala.cuenta))
                // Aunque ya haya salido: sin el alta, el servidor no lo pudo guardar.
                if (esOtra) volverAFirmar(arreglada, suyos.firstOrNull { it.tipo == "consentimiento" }, firma, organizacion?.consentimiento)
                return@enTransaccion
            }
            // Dos seguidas de la misma persona van juntas, si la primera no ha salido. La de otra persona, o una que ya
            // salió, se queda como está: esta espera en la cola a saber qué pasó con ella.
            val previa = suyos.lastOrNull { it.tipo == "actualizacion" }?.takeIf { !it.enviado && it.cuenta == cuenta().login }
            // Una de antes, que no dice qué se tenía a la vista, también se queda como está.
            val antes = previa?.let { (leerEvento(it.json) as? Evento.DeActualizacion)?.actualizacion }?.takeIf { it.visto != null }
            // Si dice lo mismo que vio, la versión nueva es la de su propia corrección anterior.
            val base = if (ficha.paciente.editables == vista.paciente.editables) ficha.version else vista.version
            val junta = Actualizacion(fichaId, antes?.campos?.con(limpios) ?: limpios, antes?.versionBase ?: base, autor(), JsonObject(visto(vista.paciente, limpios) + antes?.visto.orEmpty()))
            val evento = Evento.DeActualizacion(nuevoId(), junta)
            if (previa != null && antes != null) almacen.reemplazar(previa.llave, guardado(evento, fichaId)) else encolar(evento, fichaId)
            // Se abrió como un alta por corregir y mientras tanto entró: la paciente ya firmó con estos datos.
            if (firma != null) volverAFirmar(paciente.copy(consentimiento = reloj.ahoraIso()), null, firma, organizacion?.consentimiento)
        }
    }

    private fun volverAFirmar(paciente: Paciente, anterior: EventoGuardado?, firma: Firma?, texto: TextoConsentimiento?) {
        if (firma?.sirve != true || texto == null) throw DatoInvalido("Cambiaron los datos de la paciente: tiene que volver a firmar.")
        val c = Consentimiento(nuevoId(), paciente.id, texto.version, texto.huella, paciente.consentimiento, autor(), firma)
        val evento = Evento.DeConsentimiento(nuevoId(), c)
        if (anterior != null) almacen.reemplazar(anterior.llave, guardado(evento, paciente.id, c.id)) else encolar(evento, paciente.id, c.id)
    }

    private fun fichaParaCapturar(id: String): Ficha {
        val ficha = almacen.ficha(id) ?: throw DatoInvalido("Esta paciente ya no está en el teléfono.")
        if (id in almacen.conjunto(Ajuste.NO_ESTAN)) throw DatoInvalido("El servidor volvió a un respaldo y ya no tiene a esta paciente. Vuelve a registrarla con su firma.")
        return ficha
    }

    private fun revisar(c: CamposEditables): CamposEditables {
        fun texto(v: String?, nombre: String): String? {
            if (v == null) return null
            return v.trim().ifEmpty { throw DatoInvalido("$nombre no puede quedar vacío: el dato solo se puede cambiar.") }
        }
        val hoy = reloj.hoy()
        if (c.edad != null && c.edad !in 0..120) throw DatoInvalido("La edad debe estar entre 0 y 120.")
        if (c.nacimiento != null && !nacimientoSirve(c.nacimiento, hoy)) throw DatoInvalido("Revisa la fecha de nacimiento.")
        val limpios = CamposEditables(
            nombre = texto(c.nombre, "El nombre"),
            apellidoPaterno = texto(c.apellidoPaterno, "El apellido paterno"),
            apellidoMaterno = texto(c.apellidoMaterno, "El apellido materno"),
            nacimiento = c.nacimiento?.trim(),
            edad = c.edad,
            edadEn = c.edad?.let { hoy.toString() },
            comunidad = texto(c.comunidad, "La comunidad"),
            municipio = texto(c.municipio, "El municipio"),
            entidadNacimiento = texto(c.entidadNacimiento, "La entidad de nacimiento"),
            idExterno = texto(c.idExterno, "El identificador"),
        )
        if (limpios == CamposEditables()) throw DatoInvalido("No hay cambios que guardar.")
        return limpios
    }

    private fun visitaDeHoy(fichaId: String): Visita {
        val ficha = fichaParaCapturar(fichaId)
        val fichas = almacen.fichas()
        val vivas = Uniones.vivas(fichas)
        val juntas = fichas.map { it.id }.filter { vivas[it] == vivas[fichaId] }
        val hoy = reloj.hoy()
        val dudosas = almacen.conjunto(Ajuste.POR_CONCILIAR)
        almacen.visitas(juntas).filter { diaDe(it.fecha, reloj.zone) == hoy && it.id !in dudosas }
            .maxWithOrNull(compareBy { instanteDe(it.fecha, reloj.zone) })?.let { return it }
        val comunidad = almacen.ajuste(Ajuste.COMUNIDAD)?.limpio() ?: ficha.paciente.comunidad
        val visita = Visita(
            nuevoId(), fichaId, reloj.ahoraIso(), ficha.paciente.comunidad, "jornada de tamizaje", autor(),
            estado = almacen.ajuste(Ajuste.ENTIDAD)?.limpio()?.take(60),
            jornada = nombreJornada(comunidad, hoy).take(120),
        )
        almacen.guardar(visita)
        encolar(Evento.DeVisita(nuevoId(), visita), fichaId, visita.id)
        return visita
    }

    private fun encolar(evento: Evento, pacienteId: String, registroId: String? = null) =
        almacen.agregar(guardado(evento, pacienteId, registroId))

    private fun guardado(evento: Evento, pacienteId: String, registroId: String? = null): EventoGuardado {
        val tipo = when (evento) {
            is Evento.DeAlta -> "alta"
            is Evento.DeEstudio -> "estudio"
            is Evento.DeVisita -> "visita"
            is Evento.DeActualizacion -> "actualizacion"
            is Evento.DeConsentimiento -> "consentimiento"
        }
        return EventoGuardado(evento.llave, JsonContrato.encodeToString<Evento>(evento), tipo, pacienteId, registroId, reloj.millis(), cuenta = cuenta().login)
    }

    companion object {
        private const val LETRAS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        private val azar = java.security.SecureRandom()

        fun nuevoId(): String = UUID.randomUUID().toString()

        /** Folio corto que se genera sin señal, sin 0/O ni 1/I para no confundir al dictarlo. */
        fun nuevoFolio(): String = "ER-" + (1..6).map { LETRAS[azar.nextInt(LETRAS.length)] }.joinToString("")

        /** «San Martín Peras · noviembre 2026». */
        fun nombreJornada(comunidad: String, dia: LocalDate): String =
            "$comunidad · ${YearMonth.from(dia).month.getDisplayName(TextStyle.FULL, Locale.forLanguageTag("es-MX"))} ${dia.year}"
    }
}

private fun String.limpio(): String? = trim().ifEmpty { null }

/**
 * Solo los campos distintos a los de [antes]; uno vaciado no viaja, porque la API no deja borrar. [edadVista] es la que
 * salía al abrir el formulario: si se vuelve a calcular, un cumpleaños pasa por algo que escribió la persona.
 */
fun cambios(antes: Paciente, edadVista: Int?, ahora: NuevaPaciente): CamposEditables {
    fun distinto(nuevo: String, viejo: String?) = nuevo.limpio()?.takeIf { it != viejo.orEmpty() }
    return CamposEditables(
        nombre = distinto(ahora.nombre, antes.nombre),
        apellidoPaterno = distinto(ahora.apellidoPaterno, antes.apellidoPaterno),
        apellidoMaterno = distinto(ahora.apellidoMaterno, antes.apellidoMaterno),
        nacimiento = distinto(ahora.nacimiento, antes.nacimiento),
        edad = ahora.edad.trim().toIntOrNull()?.takeIf { it != edadVista },
        comunidad = distinto(ahora.comunidad, antes.comunidad),
        municipio = distinto(ahora.municipio, antes.municipio),
        entidadNacimiento = distinto(ahora.entidadNacimiento, antes.entidadNacimiento),
        idExterno = distinto(ahora.idExterno, antes.idExterno),
    )
}

/** Con estos cambios, una firma ya tomada no vale. El municipio no dice quién es: ver [NuevaPaciente.esLaMismaQue]. */
val CamposEditables.cambianQuienEs: Boolean get() = this != CamposEditables(municipio = municipio)

private val Paciente.editables
    get() = CamposEditables(nombre, apellidoPaterno, apellidoMaterno, nacimiento, edad, edadEn, comunidad, municipio, entidadNacimiento, idExterno)

/** Lo que decía [vista] en cada campo de [cambian]. La API no acepta un texto vacío: es no tener nada. */
private fun visto(vista: Paciente, cambian: CamposEditables): JsonObject {
    fun CamposEditables.json() = JsonContrato.encodeToJsonElement(CamposEditables.serializer(), this).jsonObject
    val habia = vista.editables.json()
    return JsonObject(cambian.json().mapValues { (campo, _) -> habia[campo]?.takeIf { it.jsonPrimitive.content.isNotEmpty() } ?: JsonNull })
}

/** Se guarda lo mismo que viaja: así la pantalla no puede decir otra cosa que el evento. */
internal fun Estudio.local(): EstudioLocal =
    JsonContrato.decodeFromJsonElement(EstudioLocal.serializer(), JsonContrato.encodeToJsonElement(Estudio.serializer(), this))

internal fun Paciente.con(c: CamposEditables) = copy(
    nombre = c.nombre ?: nombre,
    apellidoPaterno = c.apellidoPaterno ?: apellidoPaterno,
    apellidoMaterno = c.apellidoMaterno ?: apellidoMaterno,
    nacimiento = c.nacimiento ?: nacimiento,
    edad = c.edad ?: edad,
    edadEn = c.edadEn ?: edadEn,
    comunidad = c.comunidad ?: comunidad,
    municipio = c.municipio ?: municipio,
    entidadNacimiento = c.entidadNacimiento ?: entidadNacimiento,
    idExterno = c.idExterno ?: idExterno,
)

private fun CamposEditables.con(c: CamposEditables) = CamposEditables(
    c.nombre ?: nombre, c.apellidoPaterno ?: apellidoPaterno, c.apellidoMaterno ?: apellidoMaterno, c.nacimiento ?: nacimiento,
    c.edad ?: edad, c.edadEn ?: edadEn, c.comunidad ?: comunidad, c.municipio ?: municipio,
    c.entidadNacimiento ?: entidadNacimiento, c.idExterno ?: idExterno,
)
