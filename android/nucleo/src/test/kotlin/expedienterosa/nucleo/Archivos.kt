package expedienterosa.nucleo

/** Lee un archivo de la carpeta `contrato/` del repo. */
inline fun <reified T> contrato(archivo: String): T = JsonContrato.decodeFromString(texto(archivo))

fun texto(archivo: String): String =
    checkNotNull(object {}.javaClass.getResource("/$archivo")) { "falta contrato/$archivo" }.readText()
