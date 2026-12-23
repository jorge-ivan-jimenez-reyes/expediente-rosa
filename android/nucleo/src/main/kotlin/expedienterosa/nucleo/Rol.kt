package expedienterosa.nucleo

/** Qué puede hacer cada cuenta en el teléfono. Quien decide de verdad es el servidor: ver «Qué recibe cada rol» en SPEC.md. */
enum class Rol(val codigo: String, val nombre: String, val permisos: String) {
    ENFERMERIA("enfermeria", "Enfermería", "Captura y registra. No ve resultados."),
    MEDICO("medico", "Médico", "Ve resultados y agrega estudios."),
    COORDINACION("coordinacion", "Coordinación", "Ve resultados y revisa duplicados.");

    val veResultados get() = this != ENFERMERIA
    val agregaEstudios get() = this == MEDICO
    val registraVisitas get() = this == ENFERMERIA
    val corrigeDatos get() = this == ENFERMERIA
    val revisaDuplicados get() = this == COORDINACION
}
