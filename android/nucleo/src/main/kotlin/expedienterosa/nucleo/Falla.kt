package expedienterosa.nucleo

private const val SE_REINTENTA = "Se vuelve a intentar solo al volver la señal. También puedes tocar «Sincronizar»."

/** Por qué no se pudo hablar con el servidor, con el texto listo para la pantalla. */
enum class TipoFalla(val mensaje: String, val queHacer: String = SE_REINTENTA) {
    SIN_SERVIDOR("No se pudo llegar al servidor."),
    /** Un wifi con página de entrada contesta 200 con su propio HTML. */
    NO_ES_ROSA("Contestó algo que no es de Expediente Rosa. Revisa si el wifi pide entrar en una página."),
    SERVIDOR_CON_PROBLEMAS("El servidor tuvo un problema."),
    SERVIDOR_VIEJO("El servidor es de una versión anterior a esta app.", "Avisa a coordinación. Lo capturado sigue en el teléfono."),
    APP_VIEJA("Esta app es de una versión anterior al servidor.", "Actualiza la app. No la borres: lo capturado sigue aquí."),
    RESPUESTA_INCOMPLETA("El servidor no confirmó todos los registros."),
    SESION_VENCIDA("La sesión ya no vale.", "Vuelve a entrar para mandar lo capturado."),
    SIN_PERMISO("Tu cuenta no tiene permiso para esto.", "Avisa a coordinación para que revise tu cuenta."),
    ESPERAR("El servidor pidió esperar.", "Espera unos minutos y toca «Sincronizar»."),
    NO_EXISTE("El servidor no lo encontró."),
    /** 400 o 413: algo de lo que se mandó no se pudo leer. */
    NO_SE_ACEPTO("El servidor no aceptó lo que se mandó.", "Avisa a coordinación."),
    /** Sin espacio, casi siempre. Lo que ya estaba guardado no se toca. */
    TELEFONO_LLENO("No se pudo guardar en el teléfono.", "Libera espacio e inténtalo otra vez. Lo que ya estaba guardado sigue aquí."),
    /** 409: alguien decidió otra cosa antes. */
    CHOCA("Alguien decidió otra cosa antes.", "Vale la decisión que ya estaba en el servidor."),
}

/**
 * [detalle] es lo que contestó el servidor, si trae un texto para la persona. [epoca], la de la base que hay hoy: el
 * teléfono mandó la de otra y no se aplicó nada.
 */
class Falla(val tipo: TipoFalla, val detalle: String? = null, causa: Throwable? = null, val epoca: String? = null) : Exception(detalle ?: tipo.mensaje, causa) {
    val mensaje: String get() = detalle ?: tipo.mensaje
}

/** Lo escrito no se puede guardar. El mensaje es para la pantalla. */
class DatoInvalido(mensaje: String) : Exception(mensaje)
