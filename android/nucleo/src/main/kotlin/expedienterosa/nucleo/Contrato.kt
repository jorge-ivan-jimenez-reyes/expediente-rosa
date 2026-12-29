package expedienterosa.nucleo

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

// Lo que viaja entre el teléfono y la API. Las reglas están en SPEC.md, «Contrato común de las
// plataformas»; las pruebas comparan estos tipos con contrato/ejemplos/.

/** Versión de `POST /sync` que habla este teléfono. */
const val PROTOCOLO = 1

/** Un opcional vacío no se manda: la API rechaza `null`. */
val JsonContrato = Json {
    classDiscriminator = "tipo"
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = false
    // Un valor nuevo del servidor en un campo con valor por omisión no tira lo demás.
    coerceInputValues = true
}

@Serializable
data class PeticionSync(val dispositivo: String, val eventos: List<Evento>, val protocolo: Int? = null)

/** [llave] se pone al capturar y no cambia en los reintentos: con ella el servidor no aplica dos veces lo mismo. */
@Serializable
sealed interface Evento {
    val llave: String

    @Serializable @SerialName("alta")
    data class DeAlta(override val llave: String, val paciente: Paciente) : Evento

    @Serializable @SerialName("estudio")
    data class DeEstudio(override val llave: String, val estudio: Estudio) : Evento

    @Serializable @SerialName("visita")
    data class DeVisita(override val llave: String, val visita: Visita) : Evento

    @Serializable @SerialName("actualizacion")
    data class DeActualizacion(override val llave: String, val actualizacion: Actualizacion) : Evento

    @Serializable @SerialName("consentimiento")
    data class DeConsentimiento(override val llave: String, val consentimiento: Consentimiento) : Evento
}

@Serializable
data class Paciente(
    val id: String,
    val folio: String,
    val nombre: String,
    val apellidoPaterno: String,
    val apellidoMaterno: String? = null,
    /** AAAA-MM-DD */
    val nacimiento: String? = null,
    /** La que tenía en [edadEn] (AAAA-MM-DD). Siempre van juntas. */
    val edad: Int? = null,
    val edadEn: String? = null,
    val comunidad: String,
    val municipio: String? = null,
    /** Fecha ISO en que la paciente aceptó. */
    val consentimiento: String,
    val creadaPor: String,
    val creada: String,
    val entidadNacimiento: String? = null,
    /** El que da la organización. Cómo se llama lo dice `etiquetas.idExterno`. */
    val idExterno: String? = null,
)

@Serializable
data class Estudio(
    val id: String,
    val pacienteId: String,
    val tipo: TipoEstudio,
    val fecha: String,
    val resultado: ResultadoEstudio = ResultadoEstudio.PENDIENTE,
    val nota: String? = null,
    val registradoPor: String,
    val visitaId: String? = null,
    /** Texto libre: «BI-RADS 4», «Bethesda: LSIL». */
    val clasificacion: String? = null,
    val conducta: Conducta? = null,
    val etapa: Etapa? = null,
)

@Serializable
enum class TipoEstudio(val codigo: String, val nombre: String) {
    @SerialName("mastografia") MASTOGRAFIA("mastografia", "Mastografía"),
    @SerialName("ultrasonido") ULTRASONIDO("ultrasonido", "Ultrasonido"),
    @SerialName("papanicolaou") PAPANICOLAOU("papanicolaou", "Papanicolaou"),
    @SerialName("exploracion") EXPLORACION("exploracion", "Exploración"),
}

@Serializable
enum class ResultadoEstudio(val codigo: String, val nombre: String) {
    @SerialName("pendiente") PENDIENTE("pendiente", "Pendiente"),
    @SerialName("normal") NORMAL("normal", "Normal"),
    @SerialName("anormal") ANORMAL("anormal", "Anormal"),
}

@Serializable
enum class Conducta(val codigo: String, val nombre: String) {
    @SerialName("rutina-1-anio") RUTINA_1_ANIO("rutina-1-anio", "Rutina en 1 año"),
    @SerialName("mastografia-tamizaje") MASTOGRAFIA_TAMIZAJE("mastografia-tamizaje", "Mastografía de tamizaje"),
    @SerialName("imagen-complementaria") IMAGEN_COMPLEMENTARIA("imagen-complementaria", "Imagen complementaria"),
    @SerialName("evaluacion-6-meses") EVALUACION_6_MESES("evaluacion-6-meses", "Evaluación en 6 meses"),
    @SerialName("referencia") REFERENCIA("referencia", "Referencia"),
}

@Serializable
enum class Etapa(val codigo: String, val nombre: String) {
    @SerialName("tomado") TOMADO("tomado", "Tomado"),
    @SerialName("en-laboratorio") EN_LABORATORIO("en-laboratorio", "En laboratorio"),
    @SerialName("interpretado") INTERPRETADO("interpretado", "Interpretado"),
    @SerialName("avisado") AVISADO("avisado", "Avisada"),
}

@Serializable
data class Visita(
    val id: String,
    val pacienteId: String,
    val fecha: String,
    val comunidad: String,
    val motivo: String? = null,
    val registradaPor: String,
    /** Entidad federativa de la jornada. */
    val estado: String? = null,
    val jornada: String? = null,
)

@Serializable
data class Actualizacion(
    val pacienteId: String,
    val campos: CamposEditables,
    val versionBase: Int,
    val autor: String,
    /**
     * Lo que se tenía a la vista en cada campo de [campos], con `null` donde no había nada. Se pone al capturar y no se
     * vuelve a calcular. Es JSON y no [CamposEditables] porque aquí un `null` sí viaja. Lo de versiones anteriores no lo trae.
     */
    val visto: JsonObject? = null,
)

/** Solo viajan los que cambiaron; al menos uno. */
@Serializable
data class CamposEditables(
    val nombre: String? = null,
    val apellidoPaterno: String? = null,
    val apellidoMaterno: String? = null,
    val nacimiento: String? = null,
    val edad: Int? = null,
    val edadEn: String? = null,
    val comunidad: String? = null,
    val municipio: String? = null,
    val entidadNacimiento: String? = null,
    val idExterno: String? = null,
)

/** Lo que la paciente aceptó, con qué texto y su firma. Va en la cola después de su alta. */
@Serializable
data class Consentimiento(
    val id: String,
    val pacienteId: String,
    val version: String,
    /** SHA-256 de los párrafos que se le mostraron: ver [TextoConsentimiento.huella]. */
    val huellaTexto: String,
    val aceptado: String,
    val registradoPor: String,
    val firma: Firma,
)

@Serializable
data class RespuestaSync(
    val protocolo: Int? = null,
    val epoca: String? = null,
    val resultados: List<ResultadoEvento> = emptyList(),
    val posiblesDuplicados: List<PosibleDuplicado> = emptyList(),
)

/** [estado] es texto y no enum: uno que no conocemos no confirma nada, y el evento se queda en la cola. */
@Serializable
data class ResultadoEvento(
    val llave: String? = null,
    val estado: String,
    val conflictoId: String? = null,
    val motivo: String? = null,
    val reintentable: Boolean = false,
    val redirigidoA: String? = null,
    /** Traía el resultado de un papanicolaou que esta cuenta no puede afirmar: lo tiene que leer patología. */
    val porConfirmar: Boolean = false,
)

@Serializable
data class PosibleDuplicado(val pacienteId: String, val con: String, val puntaje: Double, val razones: List<String>)

// Lo que baja. Los campos que pueden cambiar de valores van como texto, para que un tipo nuevo no tire la bajada.

@Serializable
data class PacienteRemota(
    val id: String,
    val folio: String = "",
    val nombre: String,
    val apellidoPaterno: String,
    val apellidoMaterno: String? = null,
    val nacimiento: String? = null,
    val edad: Int? = null,
    val edadEn: String? = null,
    val comunidad: String,
    val municipio: String? = null,
    val consentimiento: String? = null,
    val creadaPor: String = "",
    val creada: String = "",
    val entidadNacimiento: String? = null,
    val idExterno: String? = null,
    val version: Int = 1,
    val fusionadaEn: String? = null,
    val consentimientoVersion: String? = null,
    val firmaGuardada: Boolean = false,
    val estudios: List<EstudioLocal> = emptyList(),
    val visitas: List<Visita> = emptyList(),
)

/** Un estudio como está en el teléfono. [resultado] es `null` si el servidor no lo mandó: no es «pendiente» ni «normal». */
@Serializable
data class EstudioLocal(
    val id: String,
    val pacienteId: String,
    val tipo: String,
    val fecha: String,
    val resultado: String? = null,
    val nota: String? = null,
    val registradoPor: String = "",
    val visitaId: String? = null,
    val clasificacion: String? = null,
    val conducta: String? = null,
    val etapa: String? = null,
    val interpretadoPor: String? = null,
    val interpretadoEn: String? = null,
    val avisadoPor: String? = null,
    val avisadoEn: String? = null,
)

@Serializable
data class PaginaDecisiones(val epoca: String? = null, val decisiones: List<Decision>, val cursor: String? = null, val hayMas: Boolean = false)

/** Lo que coordinación decidió sobre dos fichas. En `unir` queda [a]. */
@Serializable
data class Decision(val cursor: String, val tipo: String, val a: String, val b: String, val cuando: String = "")

@Serializable
data class PaginaDuplicados(val pares: List<ParDuplicado>, val total: Int = 0, val siguiente: String? = null)

@Serializable
data class ParDuplicado(
    val llave: String,
    val puntaje: Double,
    /** Separadas por comas, como las manda la API. */
    val razones: String = "",
    val a: PacienteRemota? = null,
    val b: PacienteRemota? = null,
)

/** Jornada que coordinación programó. */
@Serializable
data class Jornada(
    val id: String,
    val comunidad: String,
    val estado: String = "",
    val municipio: String? = null,
    /** AAAA-MM-DD */
    val fecha: String,
    val nota: String? = null,
    val pacientesPrevias: Int = 0,
    val estudiosPendientes: Int = 0,
)

@Serializable
data class Cuenta(val login: String, val rol: String, val nombre: String, val cedula: String? = null) {
    val rolApp: Rol? get() = Rol.entries.firstOrNull { it.codigo == rol }
}

@Serializable
data class Entrada(val token: String, val cuenta: Cuenta)
