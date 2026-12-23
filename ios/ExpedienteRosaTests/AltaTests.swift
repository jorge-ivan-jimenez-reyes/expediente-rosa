import XCTest
import SwiftData
@testable import ExpedienteRosa

/// El alta no inventa datos: la edad o la fecha de nacimiento las pone quien captura.
@MainActor
final class AltaTests: XCTestCase {
    private var completa: DatosAlta {
        var d = DatosAlta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", edad: 47, comunidad: "Prueba"))
        d.hayFirma = true
        return d
    }

    func testSinEdadFaltaLaEdad() {
        var d = DatosAlta(NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", comunidad: "Prueba"))
        d.hayFirma = true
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
            NuevaPaciente(nombre: "Herminia", apellidoPaterno: "Zacarías", comunidad: "Prueba"), firma: Data("f".utf8))) {
            XCTAssertEqual($0 as? Repositorio.Falla, .faltaEdad)
        }
    }
}
