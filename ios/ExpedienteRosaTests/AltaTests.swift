import XCTest
import SwiftData
@testable import ExpedienteRosa

/// El alta no inventa datos: la edad o la fecha de nacimiento las pone quien captura.
@MainActor
final class AltaTests: XCTestCase {
    private var completa: DatosAlta {
        DatosAlta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"))
    }

    func testSinEdadFaltaLaEdad() {
        var d = DatosAlta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", comunidad: "Prueba"))
        XCTAssertEqual(d.faltan, ["edad"])
        d.edad = "65"
        XCTAssertEqual(d.faltan, [])
        XCTAssertEqual(d.paciente.edad, 65)
    }

    func testUnaEdadImposibleNoPasa() {
        for mala in ["", "4", "11", "111", "abc"] {
            var d = completa; d.edad = mala
            XCTAssertEqual(d.faltan, ["edad"], mala)
        }
    }

    func testDecirQueSabeSuFechaObligaAElegirla() {
        var d = completa
        d.sabeFecha = true
        XCTAssertEqual(d.faltan, ["fecha de nacimiento"])
        d.nacimiento = FechasIA.fecha("1979-03-02")!
        XCTAssertEqual(d.faltan, [])
        XCTAssertEqual(d.paciente.nacimiento, "1979-03-02")
        XCTAssertNil(d.paciente.edad)
    }

    func testElRepositorioTampocoGuardaSinEdadNiFecha() throws {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        XCTAssertThrowsError(try Repositorio(contexto: c.mainContext).alta(
            NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", comunidad: "Prueba"), firma: .demo, texto: .demo)) {
            XCTAssertEqual($0 as? Repositorio.Falla, .faltaEdad)
        }
    }

    // MARK: Lo que sale no lleva nada que el servidor rechace sin remedio

    private func json(_ ev: EventoPendiente, _ campo: String) throws -> [String: Any] {
        let todo = try JSONSerialization.jsonObject(with: JSONEncoder().encode(try XCTUnwrap(ev.dto))) as? [String: Any]
        return try XCTUnwrap(todo?[campo] as? [String: Any])
    }

    /// El servidor rechaza `consentimiento: ""` con dato-invalido y sin reintento: esa alta no saldría nunca.
    func testElAltaSiempreSaleConLaFechaEnQueFirmo() throws {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        let r = Repositorio(contexto: c.mainContext)
        try r.alta(completa.paciente, firma: .demo, texto: .demo)
        let alta = try XCTUnwrap(try c.mainContext.fetch(FetchDescriptor<EventoPendiente>()).first { $0.tipo == "alta" })
        let fecha = try XCTUnwrap(try json(alta, "paciente")["consentimiento"] as? String)
        XCTAssertNotNil(ISO.fecha(fecha), "«\(fecha)» no es una fecha")
    }

    func testSinFechaDeFirmaNoSeArmaUnAlta() throws {
        let sinFirma = Paciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, edadEn: Dia.hoy, comunidad: "Prueba", creadaPor: "enf")
        XCTAssertThrowsError(try sinFirma.dtoDeAlta()) { XCTAssertEqual($0 as? Repositorio.Falla, .sinFirma) }
        sinFirma.consentimiento = .now
        XCTAssertNotNil(ISO.fecha(try sinFirma.dtoDeAlta().consentimiento))
    }

    func testCorregirUnAltaSinFechaDeFirmaNoLaVuelveAMandarVacia() throws {
        let c = try ModelContainer(for: Schema(Esquema.modelos), configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        let r = Repositorio(contexto: c.mainContext)
        let p = try r.alta(completa.paciente, firma: .demo, texto: .demo)
        let alta = try XCTUnwrap(try c.mainContext.fetch(FetchDescriptor<EventoPendiente>()).first { $0.tipo == "alta" })
        let antes = alta.payload
        p.consentimiento = nil
        XCTAssertThrowsError(try r.corregirAlta(alta, p, ["nombre": "Erminia"])) { XCTAssertEqual($0 as? Repositorio.Falla, .sinFirma) }
        XCTAssertEqual(alta.payload, antes)
        XCTAssertEqual(p.nombre, "Herminia", "no se quedó a medio corregir")
    }

    /// `fichaOriginal`, igual que quién interpretó, lo pone el servidor: si viaja, responde campo-desconocido.
    func testUnEstudioYUnaVisitaSalenSinFichaOriginal() throws {
        let e = EstudioDTO(id: "e-1", pacienteId: "p-b", tipo: "mastografia", fecha: "2026-12-01T10:00:00Z", resultado: "normal", nota: nil,
                           registradoPor: "enf", visitaId: "v-1", interpretadoPor: "med", interpretadoEn: "2026-12-01T10:00:00Z", fichaOriginal: "p-b")
        let estudio = try json(EventoPendiente(tipo: "estudio", payload: try JSONEncoder().encode(e)), "estudio")
        XCTAssertEqual(Set(estudio.keys), ["id", "pacienteId", "tipo", "fecha", "resultado", "registradoPor", "visitaId"])
        XCTAssertEqual(estudio["pacienteId"] as? String, "p-b", "viaja con la ficha en la que se capturó")

        let v = VisitaDTO(id: "v-1", pacienteId: "p-b", fecha: "2026-12-01T10:00:00Z", comunidad: "Prueba", motivo: nil, registradaPor: "enf", fichaOriginal: "p-b")
        let visita = try json(EventoPendiente(tipo: "visita", payload: try JSONEncoder().encode(v)), "visita")
        XCTAssertEqual(Set(visita.keys), ["id", "pacienteId", "fecha", "comunidad", "registradaPor"])
    }
}
