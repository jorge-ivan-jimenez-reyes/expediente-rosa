package expedienterosa.nucleo

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Test
import java.time.ZoneOffset

class ParaPantallasTest {
    private fun ficha(nombre: String, paterno: String, comunidad: String) =
        Ficha(Paciente("$nombre$paterno", "ER-1", nombre, paterno, comunidad = comunidad, consentimiento = "", creadaPor = "", creada = ""))

    @Test fun `toda clasificación anormal que se ofrece entra a seguimiento`() {
        for (tipo in TipoEstudio.entries) for (c in Clasificacion.opciones(tipo)) {
            val s = Clasificacion.sugerencia(c)!!
            val plazo = Seguimiento.decidir(tipo.codigo, (s.resultado ?: ResultadoEstudio.PENDIENTE).codigo, c, s.conducta.codigo)?.plazo
            val esperado = when {
                c in listOf("BI-RADS 0", "BI-RADS 1", "BI-RADS 2", "Bethesda: NILM") -> null
                c == "BI-RADS 3" -> "6-meses"
                else -> "15-dias"
            }
            assertEquals(esperado, plazo, c)
        }
    }

    @Test fun `los estudios cuelgan de su visita y los sueltos no se pierden`() {
        val zona = ZoneOffset.ofHours(-6)
        val v = Visita("v", "p", "2026-12-24T01:00:00Z", "C", registradaPor = "x") // la noche del 23 en el teléfono
        fun e(id: String, visita: String?, fecha: String) = EstudioLocal(id, "p", "mastografia", fecha, visitaId = visita)
        val g = agruparVisitas(listOf(v), listOf(e("1", "v", "2026-12-23"), e("2", null, "2025-01-01"), e("3", "no-bajó", "2025-01-01"), e("4", null, "ilegible")), zona)
        assertEquals(listOf("2026-12-23", "2025-01-01", "null"), g.map { it.dia.toString() })
        assertEquals(listOf(listOf("1"), listOf("2", "3"), listOf("4")), g.map { grupo -> grupo.estudios.map { it.id } })
    }

    @Test fun `las de la comunidad van por apellido y se filtran al escribir`() {
        val fichas = listOf(ficha("Rosa", "Zárate", "San José"), ficha("Ana", "Ávila", "san jose "), ficha("Eva", "Bravo", "San José"), ficha("Luz", "Cruz", "Otra"))
        assertEquals(listOf("Ávila", "Bravo", "Zárate"), yaVinieron(fichas, "San Jose", "").map { it.paciente.apellidoPaterno })
        assertEquals(listOf("Zárate"), yaVinieron(fichas, "San José", "ros zar").map { it.paciente.apellidoPaterno })
        assertEquals(0, yaVinieron(fichas, " ", "").size)
    }

    @Test fun `la fecha se escribe con números`() {
        assertEquals("1974-03-12", FechaEscrita.aIso("12031974"))
        assertEquals("31021974", FechaEscrita.aIso("31021974"))
        assertEquals("1203", FechaEscrita.aIso("1203"))
        assertEquals("12031974", FechaEscrita.aDigitos("1974-03-12"))
        assertFalse(nacimientoSirve(FechaEscrita.aIso("12031974").reversed(), java.time.LocalDate.parse("2026-12-23")))
    }

    @Test fun `cada motivo de rechazo se explica`() {
        for (motivo in listOf(null, "danado", "paciente-pendiente", "campo-desconocido:x", "dato-invalido:paciente.nombre", "error-interno", "otro")) {
            assertEquals(true, explicarRechazo(motivo, "visita").endsWith("."), "$motivo")
        }
        assertEquals("El servidor no aceptó el dato «nombre». Corrígelo en «Editar datos» y se vuelve a mandar.", explicarRechazo("dato-invalido:paciente.nombre", "alta"))
    }
}
