import XCTest
import SwiftData
@testable import ExpedienteRosa

/// Abrir lo guardado: nunca una base vacía en lugar de la que no abrió.
@MainActor
final class AlmacenTests: XCTestCase {
    private func carpeta() throws -> URL {
        let c = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: c, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: c) }
        return c
    }

    /// `almacen-v1.store` lo escribió la app de antes de `EsquemaV1`: una paciente, su visita, su estudio y tres eventos por mandar.
    /// Si esta prueba falla después de cambiar un modelo, falta `EsquemaV2` y su paso en `PlanMigracion`.
    func testAbreLoQueGuardoLaVersionAnterior() throws {
        let origen = try XCTUnwrap(Bundle(for: AlmacenTests.self).url(forResource: "almacen-v1", withExtension: "store"))
        let url = try carpeta().appending(path: "default.store")
        try FileManager.default.copyItem(at: origen, to: url)

        let almacen = Almacen(url: url)
        let contexto = try XCTUnwrap(almacen.contenedor, almacen.falla ?? "").mainContext
        let p = try XCTUnwrap(try contexto.fetch(FetchDescriptor<Paciente>()).first)
        XCTAssertEqual(p.nombreCompleto, "Herminia Zacarías")
        XCTAssertEqual(p.consentimientoFirmado, Data("trazo-ficticio".utf8))
        XCTAssertEqual(try contexto.fetchCount(FetchDescriptor<Estudio>()), 1)
        let cola = try contexto.fetch(FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado)]))
        XCTAssertEqual(cola.compactMap(Sincronizador.dto(de:)).map(\.tipo), ["alta", "visita", "estudio"])
    }

    func testSiNoAbreLoDiceYNoTocaElArchivo() throws {
        let url = try carpeta().appending(path: "default.store")
        let danado = Data(repeating: 7, count: 8192)
        try danado.write(to: url)

        let almacen = Almacen(url: url)
        XCTAssertNil(almacen.contenedor)
        XCTAssertNotNil(almacen.falla)
        XCTAssertEqual(try Data(contentsOf: url), danado)
    }

    /// Pasa si el teléfono seguía bloqueado o sin espacio: al volver a intentar abre lo mismo.
    func testVolverAIntentarAbreCuandoYaSePuede() throws {
        let url = try carpeta().appending(path: "default.store")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false)
        let almacen = Almacen(url: url)
        XCTAssertNil(almacen.contenedor)
        try FileManager.default.removeItem(at: url)
        almacen.abrir()
        XCTAssertNotNil(almacen.contenedor)
        XCTAssertNil(almacen.falla)
    }
}
