import XCTest
@testable import ExpedienteRosa

/// Contra Foundation Models de verdad: la misma entrada puede dar otra salida, así que no van en la suite normal
/// sino en el plan ModeloReal. Se saltan si el modelo no está (iPhone sin Apple Intelligence).
final class ModeloRealTests: XCTestCase {
    func testLeerHojasConModelo() async throws {
        try XCTSkipUnless(Inteligencia.disponible, "Foundation Models no disponible: \(Inteligencia.motivo)")
        for h in InteligenciaTests.hojas {
            let hoja = try await Inteligencia.leerHoja(try InteligenciaTests.imagen(h.archivo))
            let p = try XCTUnwrap(hoja.paciente, "\(h.archivo): el modelo no devolvió paciente")
            XCTAssertEqual(p.nombre, h.nombre, h.archivo)
            XCTAssertEqual(p.apellidoPaterno, h.paterno, h.archivo)
            XCTAssertEqual(p.apellidoMaterno, h.materno, h.archivo)
            XCTAssertEqual(p.nacimiento, h.nacimiento, h.archivo)
            XCTAssertEqual(p.edad, h.edad, h.archivo)
            XCTAssertEqual(p.comunidad, h.comunidad, h.archivo)
            XCTAssertTrue(hoja.conModelo, h.archivo)
        }
    }

    func testLoQueElModeloDigaDeMasNoEntra() async throws {
        try XCTSkipUnless(Inteligencia.disponible, "Foundation Models no disponible: \(Inteligencia.motivo)")
        let papel = "Nombre: Ana Ruiz\nMastografía 12/03/2026 normal"
        let hoja = await Inteligencia.interpretarHoja(texto: papel)
        let p = try XCTUnwrap(hoja.paciente)
        for dato in [p.nombre, p.apellidoPaterno, p.apellidoMaterno ?? "", p.comunidad, p.municipio ?? ""] where !dato.isEmpty {
            XCTAssertEqual(TextoClinico.copia(de: dato, en: papel), dato)
        }
        XCTAssertNil(p.edad); XCTAssertNil(p.nacimiento)
    }
}
