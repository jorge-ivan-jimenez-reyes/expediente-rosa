import ImageIO
import XCTest
@testable import ExpedienteRosa

/// Carril D. Hojas ficticias en Hojas/ (dibujadas con un script; nombres inventados).
/// Aquí no se llama al modelo; esas pruebas están en ModeloRealTests.
final class InteligenciaTests: XCTestCase {
    struct Esperado {
        var archivo: String
        var nombre: String, paterno: String, materno: String?
        var nacimiento: String?, edad: Int?, comunidad: String
        var estudios: [(TipoEstudio, String, Resultado)]   // tipo, fecha AAAA-MM-DD, resultado
    }

    static let hojas: [Esperado] = [
        Esperado(archivo: "hoja1", nombre: "MARÍA GUADALUPE", paterno: "HERNÁNDEZ", materno: "LÓPEZ",
                 nacimiento: nil, edad: 47, comunidad: "METLATÓNOC",
                 estudios: [(.mastografia, "2024-03-12", .normal), (.papanicolaou, "2024-03-12", .pendiente)]),
        Esperado(archivo: "hoja2", nombre: "Juana Ma.", paterno: "Gómez", materno: "Santiago",
                 nacimiento: "1968-07-03", edad: nil, comunidad: "San Martín Peras",
                 estudios: [(.ultrasonido, "2023-08-20", .anormal), (.exploracion, "2023-08-20", .anormal)]),
        Esperado(archivo: "hoja3", nombre: "Rosa Isela", paterno: "Vásquez", materno: nil,
                 nacimiento: nil, edad: 52, comunidad: "Huejuquilla",
                 estudios: [(.mastografia, "2022-11-05", .normal), (.papanicolaou, "2022-11-05", .normal),
                            (.mastografia, "2025-02-14", .normal)]),
    ]

    static func imagen(_ nombre: String) throws -> CGImage {
        let b = Bundle(for: InteligenciaTests.self)
        let url = try XCTUnwrap(b.url(forResource: nombre, withExtension: "png")
                                ?? b.url(forResource: nombre, withExtension: "png", subdirectory: "Hojas"),
                                "\(nombre).png no está en el bundle de pruebas")
        let src = try XCTUnwrap(CGImageSourceCreateWithURL(url as CFURL, nil))
        return try XCTUnwrap(CGImageSourceCreateImageAtIndex(src, 0, nil))
    }

    func testVisionLeeLasTresHojas() async throws {
        for h in Self.hojas {
            let texto = RevisionHoja.plegar(try await LectorTexto.leer(try Self.imagen(h.archivo)))
            for palabra in [h.paterno, h.comunidad] {
                XCTAssertTrue(RevisionHoja.aparece(palabra, en: texto), "\(h.archivo): Vision no leyó «\(palabra)»")
            }
        }
    }

    func testRevisionCorrigeLoQueElModeloInventa() {
        let texto = """
            Paciente: Rosa Isela Vásquez
            Edad: 52 Comunidad: Huejuquilla
            05/11/2022 Mastografía - normal
            20/08/2023 Ultrasonido de mama: ANORMAL
            Dra. Itzel Romero
            """
        // Salida real que dio el modelo en una corrida: nombre cortado, materno repetido,
        // nacimiento inventado, fecha con día y mes volteados, ANORMAL como normal y la firma como nota.
        let g = HojaGenerada(
            paciente: PacienteGenerada(nombreTalCual: "Rosa Isela Vásquez", nombre: "Rosa", apellidoPaterno: "Vásquez",
                                       apellidoMaterno: "Vásquez", nacimiento: "1970-05-11", edad: nil,
                                       comunidad: "Huejuquilla", municipio: nil),
            estudios: [EstudioGenerado(tipo: .mastografia, fecha: "2022-05-11", resultado: .normal, nota: "Mastografía - normal"),
                       EstudioGenerado(tipo: .ultrasonido, fecha: "2023-08-20", resultado: .normal, nota: "Dra. Itzel Romero")])
        let (p, estudios) = RevisionHoja.revisar(g, texto: texto)
        XCTAssertEqual(p.nombre, "Rosa Isela")
        XCTAssertEqual(p.apellidoPaterno, "Vásquez")
        XCTAssertNil(p.apellidoMaterno)
        XCTAssertNil(p.nacimiento)
        XCTAssertEqual(p.edad, 52)
        XCTAssertEqual(FechasIA.texto(estudios[0].fecha), "2022-11-05")
        XCTAssertNil(estudios[0].nota)
        XCTAssertEqual(estudios[1].resultado, .anormal)
        XCTAssertNil(estudios[1].nota)
    }

    func testUnResumenQueInventaNoSeMuestra() {
        let mastografia = EstudioParaResumen(tipo: .mastografia, fecha: FechasIA.fecha("2026-12-23")!, resultado: .pendiente)
        let ultrasonido = EstudioParaResumen(tipo: .ultrasonido, fecha: FechasIA.fecha("2024-03-12")!, resultado: .anormal, nota: "nódulo 1 cm")
        // Salida real del modelo con una sola mastografía en el historial.
        XCTAssertFalse(RevisionResumen.esFiel("""
            Mastografía: 2026-12-23, resultado pendiente
            Pruebas de sangre: 2026-11-15, ningún resultado anormal
            Examen de orina: 2026-11-05, ningún resultado anormal
            """, a: [mastografia]))
        XCTAssertTrue(RevisionResumen.esFiel("Mastografía: 2026-12-23, resultado pendiente", a: [mastografia]))
        XCTAssertFalse(RevisionResumen.esFiel("Mastografía: 2026-12-23, resultado normal", a: [mastografia]), "cambió el resultado")
        XCTAssertFalse(RevisionResumen.esFiel("Mastografía: 2025-12-23, pendiente", a: [mastografia]), "cambió la fecha")
        XCTAssertFalse(RevisionResumen.esFiel("Mastografía pendiente", a: [mastografia, ultrasonido]), "calló el anormal")
        XCTAssertTrue(RevisionResumen.esFiel("Ultrasonido del 2024-03-12 anormal, nódulo de 1 cm\nMastografía pendiente", a: [mastografia, ultrasonido]))
    }

    func testSinModeloTodoDevuelveNil() async throws {
        try XCTSkipIf(Inteligencia.disponible, "Hay modelo: esta prueba es para el respaldo sin modelo")
        let hoja = await Inteligencia.interpretarHoja(texto: "Nombre: Ana Pérez")
        XCTAssertEqual(hoja.textoCrudo, "Nombre: Ana Pérez")
        XCTAssertNil(hoja.paciente)
        let dictado = await Inteligencia.dictarEstudio("mastografía normal")
        XCTAssertNil(dictado)
        let resumen = await Inteligencia.resumir(datos: [EstudioParaResumen(tipo: .mastografia, fecha: .now, resultado: .normal)])
        XCTAssertNil(resumen)
    }
}
