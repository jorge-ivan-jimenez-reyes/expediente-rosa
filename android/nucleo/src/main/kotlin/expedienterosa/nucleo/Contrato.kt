package expedienterosa.nucleo

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

// Lo que viaja por POST /api/sync. Los límites (largos, rangos, formatos) están en
// contrato/sync.schema.json; aquí solo va la forma, y las pruebas la comparan con contrato/ejemplos/.

/** Un opcional vacío no se manda: la API rechaza `null`. */
val JsonContrato = Json {
    classDiscriminator = "tipo"
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = false
}

@Serializable
data class PeticionSync(val dispositivo: String, val eventos: List<Evento>)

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
    val edad: Int? = null,
    val comunidad: String,
    val municipio: String? = null,
    /** Fecha ISO en que la paciente aceptó. */
    val consentimiento: String,
    val creadaPor: String,
    val creada: String,
    val entidadNacimiento: String? = null,
    val idEira: String? = null,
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
enum class TipoEstudio {
    @SerialName("mastografia") MASTOGRAFIA,
    @SerialName("ultrasonido") ULTRASONIDO,
    @SerialName("papanicolaou") PAPANICOLAOU,
    @SerialName("exploracion") EXPLORACION,
}

@Serializable
enum class ResultadoEstudio {
    @SerialName("pendiente") PENDIENTE,
    @SerialName("normal") NORMAL,
    @SerialName("anormal") ANORMAL,
}

@Serializable
enum class Conducta {
    @SerialName("rutina-1-anio") RUTINA_1_ANIO,
    @SerialName("mastografia-tamizaje") MASTOGRAFIA_TAMIZAJE,
    @SerialName("imagen-complementaria") IMAGEN_COMPLEMENTARIA,
    @SerialName("evaluacion-6-meses") EVALUACION_6_MESES,
    @SerialName("referencia") REFERENCIA,
}

@Serializable
enum class Etapa {
    @SerialName("tomado") TOMADO,
    @SerialName("en-laboratorio") EN_LABORATORIO,
    @SerialName("interpretado") INTERPRETADO,
    @SerialName("avisado") AVISADO,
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
data class Actualizacion(val pacienteId: String, val campos: CamposEditables, val versionBase: Int, val autor: String)

/** Solo viajan los que cambiaron; al menos uno. */
@Serializable
data class CamposEditables(
    val nombre: String? = null,
    val apellidoPaterno: String? = null,
    val apellidoMaterno: String? = null,
    val nacimiento: String? = null,
    val edad: Int? = null,
    val comunidad: String? = null,
    val municipio: String? = null,
    val entidadNacimiento: String? = null,
    val idEira: String? = null,
)

@Serializable
data class RespuestaSync(
    val aplicados: Int,
    val repetidos: Int,
    val posiblesDuplicados: List<PosibleDuplicado>,
    val conflictos: List<CamposEnConflicto> = emptyList(),
)

@Serializable
data class PosibleDuplicado(val pacienteId: String, val con: String, val puntaje: Double, val razones: List<String>)

@Serializable
data class CamposEnConflicto(val pacienteId: String, val campos: List<String>)
