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
            XCTAssertEqual(hoja.estudios.count, h.estudios.count, h.archivo)
            for (leido, (tipo, fecha, resultado)) in zip(hoja.estudios, h.estudios) {
                XCTAssertEqual(leido.tipo, tipo, h.archivo)
                XCTAssertEqual(FechasIA.texto(leido.fecha), fecha, h.archivo)
                XCTAssertEqual(leido.resultado, resultado, h.archivo)
            }
        }
    }

    func testDictadoConModelo() async throws {
        try XCTSkipUnless(Inteligencia.disponible, "Foundation Models no disponible: \(Inteligencia.motivo)")
        let dictado = await Inteligencia.dictarEstudio("mastografía normal, regresa en un año")
        let e = try XCTUnwrap(dictado)
        XCTAssertEqual(e.tipo, .mastografia)
        XCTAssertEqual(e.resultado, .normal)
    }

    func testResumenYExplicacionConModelo() async throws {
        try XCTSkipUnless(Inteligencia.disponible, "Foundation Models no disponible: \(Inteligencia.motivo)")
        let resumido = await Inteligencia.resumir(datos: [
            EstudioParaResumen(tipo: .ultrasonido, fecha: FechasIA.fecha("2024-03-12")!, resultado: .anormal, nota: "nódulo 1 cm"),
            EstudioParaResumen(tipo: .mastografia, fecha: FechasIA.fecha("2022-11-05")!, resultado: .normal),
        ])
        // nil es válido: el modelo escribió algo que no cuadra con el historial y no se muestra.
        if let resumido { XCTAssertLessThanOrEqual(resumido.split(whereSeparator: \.isNewline).count, 3) }
        let q = NuevaPaciente(nombre: "Ma. Guadalupe", apellidoPaterno: "Hdz", apellidoMaterno: "López", edad: 49, comunidad: "Metlatónoc")
        let c = NuevaPaciente(nombre: "María Guadalupe", apellidoPaterno: "Hernández", apellidoMaterno: "López", edad: 47, comunidad: "Metlatónoc")
        let explicado = await Inteligencia.explicar(buscada: q, candidata: c, puntaje: 0.91, razones: ["misma comunidad"])
        let linea = try XCTUnwrap(explicado)
        XCTAssertEqual(linea.split(whereSeparator: \.isNewline).count, 1)
    }
}
