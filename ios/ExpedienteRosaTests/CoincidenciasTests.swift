import XCTest
@testable import ExpedienteRosa

// Los casos viven en contrato/casos-coincidencias.json y los leen también TypeScript y Kotlin.
final class CoincidenciasTests: XCTestCase {
    private struct Casos: Decodable {
        struct Ficha: Decodable {
            var nombre: String, apellidoPaterno: String
            var apellidoMaterno: String?, nacimiento: String?, edad: Int?, edadEn: String?, comunidad: String?

            /// Sin `edadEn`, la edad es la que tenía el año del caso.
            func datos(hoy: Int) -> DatosPaciente {
                DatosPaciente(nombre: nombre, apellidoPaterno: apellidoPaterno, apellidoMaterno: apellidoMaterno,
                              nacimiento: nacimiento, edad: edad, edadEn: edadEn ?? "\(hoy)-06-15", comunidad: comunidad)
            }
        }
        struct Texto: Decodable { var texto: String, esperado: String }
        struct Palabra: Decodable { var palabra: String, esperado: String }
        struct Par: Decodable { var a: String, b: String, esperado: Double }
        struct Llaves: Decodable { var hoy: Int, paciente: Ficha, esperado: [String] }
        struct Comparacion: Decodable { var id: String, hoy: Int, a: Ficha, b: Ficha, puntaje: Double, posible: Bool, razones: [String] }
        var umbral: Double, normalizar: [Texto], fonetica: [Palabra], jaroWinkler: [Par], llavesBloque: [Llaves], llavesBusqueda: [Llaves], comparar: [Comparacion]
    }

    private func casos() throws -> Casos {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "casos-coincidencias", withExtension: "json"))
        return try JSONDecoder().decode(Casos.self, from: Data(contentsOf: url))
    }

    func testPiezasIgualQueElContrato() throws {
        let c = try casos()
        XCTAssertEqual(Coincidencias.UMBRAL_POSIBLE, c.umbral)
        for x in c.normalizar { XCTAssertEqual(Coincidencias.normalizar(x.texto), x.esperado, x.texto) }
        for x in c.fonetica { XCTAssertEqual(Coincidencias.fonetica(x.palabra), x.esperado, x.palabra) }
        for x in c.jaroWinkler { XCTAssertEqual(Coincidencias.jaroWinkler(x.a, x.b), x.esperado, "\(x.a) / \(x.b)") }
        for x in c.llavesBloque {
            XCTAssertEqual(Coincidencias.llavesBloque(x.paciente.datos(hoy: x.hoy)), x.esperado, x.paciente.apellidoPaterno)
        }
        for x in c.llavesBusqueda {
            XCTAssertEqual(Coincidencias.llavesBusqueda(x.paciente.datos(hoy: x.hoy)), x.esperado, x.paciente.apellidoPaterno)
        }
    }

    func testCompararIgualQueElContrato() throws {
        for x in try casos().comparar {
            let r = Coincidencias.comparar(x.a.datos(hoy: x.hoy), x.b.datos(hoy: x.hoy))
            XCTAssertEqual(r.puntaje, x.puntaje, x.id)
            XCTAssertEqual(r.razones, x.razones, x.id)
            XCTAssertEqual(r.puntaje >= Coincidencias.UMBRAL_POSIBLE, x.posible, x.id)
        }
    }

    // MARK: buscar sobre Paciente (sin SwiftData: los @Model se pueden crear sin contenedor)

    func testBuscarOrdenaYFiltra() {
        let misma = Paciente(nombre: "María Guadalupe", apellidoPaterno: "Hernández", apellidoMaterno: "Belasquez",
                             nacimiento: "1979-03-02", comunidad: "Tuxpan", creadaPor: "test")
        let madre = Paciente(nombre: "Guadalupe", apellidoPaterno: "Hernández", apellidoMaterno: "Velázquez",
                             nacimiento: "1950-01-01", comunidad: "Tuxpan", creadaPor: "test")
        let otra = Paciente(nombre: "Carmen", apellidoPaterno: "Ramírez", edad: 47, comunidad: "Tuxpan", creadaPor: "test")
        let fusionada = Paciente(nombre: "Ma. Guadalupe", apellidoPaterno: "Hdz", apellidoMaterno: "Velazquez",
                                 nacimiento: "1979-03-02", comunidad: "Tuxpan", creadaPor: "test")
        fusionada.fusionadaEn = misma.id

        let q = NuevaPaciente(nombre: "Ma. Lupe", apellidoPaterno: "Hdz", apellidoMaterno: "Velázquez", edad: 47, comunidad: "Tuxpan")
        let r = Coincidencias.buscar(q, en: [otra, madre, fusionada, misma])
        XCTAssertEqual(r.map(\.id), [misma.id])
        XCTAssertEqual(r.first?.puntaje ?? 0, 1, accuracy: 0.0005)
    }
}
