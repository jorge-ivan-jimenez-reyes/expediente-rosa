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
            let texto = try await LectorTexto.leer(try Self.imagen(h.archivo))
            for palabra in [h.paterno, h.comunidad] {
                XCTAssertNotNil(TextoClinico.copia(de: palabra, en: texto), "\(h.archivo): Vision no leyó «\(palabra)»")
            }
            let leidos = RevisionHoja.estudios(en: texto).map { "\($0.tipo) \($0.fecha.map(FechasIA.texto) ?? "-") \($0.resultado?.rawValue ?? "-")" }
            XCTAssertEqual(leidos, h.estudios.map { "\($0.0) \($0.1) \($0.2.rawValue)" }, h.archivo)
        }
    }

    // MARK: Lo que Vision no lee seguro se marca

    /// Vision puede leer mal un número (en el simulador ha leído «05/01/2022» donde dice «05/11/2022»). Lo que no
    /// puede pasar es que una fecha mal leída se muestre como buena.
    func testUnaFechaMalLeidaPorVisionQuedaMarcadaComoDudosa() async throws {
        for h in Self.hojas {
            let lectura = try await LectorTexto.leerConDudas(try Self.imagen(h.archivo))
            let leidos = RevisionHoja.estudios(en: lectura.texto, dudosos: lectura.dudosos)
            XCTAssertEqual(leidos.count, h.estudios.count, "\(h.archivo): no leyó los mismos estudios")
            for (leido, esperado) in zip(leidos, h.estudios) {
                let fecha = leido.fecha.map(FechasIA.texto)
                XCTAssertTrue(fecha == esperado.1 || fecha == nil || leido.fechaDudosa,
                              "\(h.archivo): leyó \(fecha ?? "-") donde dice \(esperado.1) y no lo marcó")
            }
        }
    }

    func testUnNumeroLeidoSinSeguridadEsDudoso() {
        XCTAssertFalse(LectorTexto.esDudoso([("05/11/2022 Papanicolaou - normal", 1), ("05/11/2022 Papanicolaou — normal", 1)]), "solo cambia la raya")
        XCTAssertTrue(LectorTexto.esDudoso([("05/01/2022 Mastografía - normal", 0.5)]), "poca confianza")
        XCTAssertTrue(LectorTexto.esDudoso([("05/01/2022 Mastografía", 1), ("05/11/2022 Mastografía", 1)]), "otra lectura trae otro mes")
        XCTAssertTrue(LectorTexto.esDudoso([("14/02/2025 Mastografía", 1), ("(4/02/2025 Mastografía", 1)]))
        XCTAssertFalse(LectorTexto.esDudoso([("Paciente: Rosa Isela Vásquez", 0.3), ("Paciente: Rosa Isela Vasquez", 0.3)]), "sin números se ve contra el papel")
        XCTAssertFalse(LectorTexto.esDudoso([("12/03/2024", 1), ("12/03/202", 0.5)]), "una lectura peor siempre trae un dígito de menos")
        XCTAssertFalse(LectorTexto.esDudoso([]))
    }

    func testLaFechaDeUnRenglonDudosoSeMarcaYLasDemasNo() {
        let texto = "05/01/2022 Mastografía - normal\n05/11/2022 Papanicolaou - normal\nUltrasonido anormal"
        let e = RevisionHoja.estudios(en: texto, dudosos: ["05/01/2022 Mastografía - normal", "Edad: 52"])
        XCTAssertEqual(e.map(\.fechaDudosa), [true, false, false])
        XCTAssertEqual(RevisionHoja.estudios(en: texto).map(\.fechaDudosa), [false, false, false], "sin dudas de Vision no se marca nada")
    }

    /// Lo que pasó en el simulador: «05/11/2022» escrito a mano se leyó «05/1/2022» con la confianza más alta.
    func testUnaFechaALaQueLePudoFaltarUnDigitoSeMarca() {
        let e = RevisionHoja.estudios(en: "05/11/2022 Mastografía - normal\n05/1/2022 Papanicolaou - normal\n3-07-2024 Ultrasonido anormal")
        XCTAssertEqual(e.map(\.fechaDudosa), [false, true, true])
        XCTAssertEqual(e[1].fecha.map(FechasIA.texto), "2022-01-05", "se muestra lo leído, marcado")
    }

    func testUnNacimientoDudosoNoPasaAlFormulario() {
        let p = NuevaPaciente(nombre: "Juana", apellidoPaterno: "Gómez", nacimiento: "1968-07-03", comunidad: "Prueba")
        XCTAssertNil(RevisionHoja.sinDudas(p, dudosos: ["F. nac.: 03/07/1968"]).nacimiento, "se escribe a mano")
        XCTAssertEqual(RevisionHoja.sinDudas(p, dudosos: ["Edad: 52", "20/08/2023 Ultrasonido"]), p)
        XCTAssertNil(RevisionHoja.sinDudas(p, dudosos: [], texto: "Nombre: Juana Gómez\nF. nac.: 3/7/1968").nacimiento, "pudo faltarle un dígito")
        XCTAssertEqual(RevisionHoja.sinDudas(p, dudosos: [], texto: "F. nac.: 03/07/1968\n5/8/2023 Ultrasonido"), p, "la fecha corta es de otro renglón")
    }

    func testUnNacimientoEscritoCortoNoPasaAunqueVisionEsteSeguro() {
        func generada(_ nacimiento: String) -> PacienteGenerada {
            PacienteGenerada(nombreTalCual: "Ana Ruiz Pérez", nombre: "Ana", apellidoPaterno: "Ruiz", apellidoMaterno: "Pérez",
                             nacimiento: nacimiento, edad: nil, comunidad: "Prueba", municipio: nil)
        }
        let texto = "Nombre: Ana Ruiz Pérez\nFecha de nacimiento: 3/7/1968\nComunidad: Prueba"
        let p = RevisionHoja.paciente(generada("3/7/1968"), texto: texto)
        XCTAssertEqual(p.nacimiento, "1968-07-03", "sin la revisión de dudas, la fecha corta llega")
        XCTAssertNil(RevisionHoja.sinDudas(p, dudosos: [], texto: texto).nacimiento)

        // De un «13/7» el modelo saca un 3 de julio: ese valor no está suelto en la hoja y ya no llega.
        let trece = "Nombre: Ana Ruiz Pérez\nNació el 13/7/1968\nComunidad: Prueba"
        let q = RevisionHoja.paciente(generada("1968-07-03"), texto: trece)
        XCTAssertNil(q.nacimiento)
        XCTAssertNil(RevisionHoja.sinDudas(q, dudosos: [], texto: trece).nacimiento)

        let completa = "Nombre: Ana Ruiz Pérez\nFecha de nacimiento: 03/07/1968\nComunidad: Prueba"
        let r = RevisionHoja.paciente(generada("03/07/1968"), texto: completa)
        XCTAssertEqual(RevisionHoja.sinDudas(r, dudosos: [], texto: completa).nacimiento, "1968-07-03", "una fecha completa sí pasa")
    }

    func testUnaFechaDelModeloNoValeSiEnLaHojaTieneOtroDigitoPegado() {
        XCTAssertNil(RevisionHoja.fechaEscrita("1968-11-03", en: "nacio el 13/11/1968"), "el modelo perdió el 1 de 13")
        XCTAssertNil(RevisionHoja.fechaEscrita("1968-11-03", en: "nacio el 3/11/19680"))
        XCTAssertNil(RevisionHoja.fechaEscrita("1968-03-11", en: "nacio el 111/03/1968"), "tampoco volteada")
        XCTAssertEqual(RevisionHoja.fechaEscrita("1968-11-03", en: "nacio el 3/11/1968."), "3/11/1968")
        XCTAssertEqual(RevisionHoja.fechaEscrita("1968-11-03", en: "13/11/1968 y 03/11/1968"), "03/11/1968", "la segunda sí está suelta")
        XCTAssertEqual(RevisionHoja.fechaEscrita("1968-03-11", en: "nacio el 03/11/1968"), "03/11/1968", "volteada y suelta")
    }

    func testLaComunidadEscritaSinConfirmarSeAvisa() {
        XCTAssertNil(JornadaView.avisoComunidad(borrador: " San Martín ", vigente: "San Martín"))
        XCTAssertEqual(JornadaView.avisoComunidad(borrador: "Huejuquilla", vigente: "San Martín"), "Sin confirmar: sigues en San Martín.")
        XCTAssertEqual(JornadaView.avisoComunidad(borrador: "", vigente: "San Martín"), "Sin confirmar: sigues en San Martín.")
        XCTAssertNotNil(JornadaView.avisoComunidad(borrador: "Huejuquilla", vigente: ""))
    }

    func testLosEstudiosDeLaHojaNoSeGuardanYLaPantallaLoDice() async {
        let hoja = await Inteligencia.interpretarHoja(texto: "Nombre: Ana Ruiz Pérez\nEdad: 52\nMastografía 12/03/2026 normal",
                                                      dudosos: ["Mastografía 12/03/2026 normal"], conModelo: false)
        XCTAssertEqual(hoja.estudios.map(\.fechaDudosa), [true])
        XCTAssertNotNil(hoja.noSeGuarda)
        XCTAssertTrue(EscanearView.experimental.contains("experimental"))
    }

    func testRevisionCorrigeLoQueElModeloInventa() {
        let texto = """
            Paciente: Rosa Isela Vásquez
            Edad: 52 Comunidad: Huejuquilla
            05/11/2022 Mastografía - normal
            20/08/2023 Ultrasonido de mama: ANORMAL
            Dra. Itzel Romero
            """
        // Salida real que dio el modelo en una corrida: nombre cortado, materno repetido y nacimiento inventado.
        let g = PacienteGenerada(nombreTalCual: "Rosa Isela Vásquez", nombre: "Rosa", apellidoPaterno: "Vásquez",
                                 apellidoMaterno: "Vásquez", nacimiento: "1970-05-11", edad: nil,
                                 comunidad: "Huejuquilla", municipio: nil)
        let p = RevisionHoja.paciente(g, texto: texto)
        XCTAssertEqual(p.nombre, "Rosa Isela")
        XCTAssertEqual(p.apellidoPaterno, "Vásquez")
        XCTAssertNil(p.apellidoMaterno)
        XCTAssertNil(p.nacimiento)
        XCTAssertEqual(p.edad, 52)
        let estudios = RevisionHoja.estudios(en: texto)
        XCTAssertEqual(estudios.map(\.tipo), [.mastografia, .ultrasonido])
        XCTAssertEqual(estudios.map(\.resultado), [.normal, .anormal])
        XCTAssertEqual(estudios.map { $0.fecha.map(FechasIA.texto) }, ["2022-11-05", "2023-08-20"])
        XCTAssertFalse(estudios[1].renglon.contains("Itzel"), "la firma no es parte del estudio")
    }

    // MARK: Hoja: nada que no esté en el papel

    func testUnEstudioUnaFechaYUnaNotaQueNoEstanEnElPapelNoEntran() {
        let papel = "Nombre: Ana Ruiz Pérez\nEdad: 52\nComunidad: Tuxpan\nMastografía 12/03/2026 normal"
        let e = RevisionHoja.estudios(en: papel)
        XCTAssertEqual(e, [EstudioDeHoja(tipo: .mastografia, fecha: FechasIA.fecha("2026-03-12"), resultado: .normal,
                                         renglon: "Mastografía 12/03/2026 normal")])
    }

    func testLoQueLaHojaNoDiceClaroQuedaVacio() throws {
        func uno(_ renglon: String) throws -> EstudioDeHoja { try XCTUnwrap(RevisionHoja.estudios(en: renglon).first, renglon) }
        XCTAssertNil(try uno("Mastografía 12/03/2026 no es anormal").resultado)
        XCTAssertNil(try uno("Mastografía 12/03/2026 normal ( ) anormal ( )").resultado, "dice las dos")
        XCTAssertNil(try uno("Mastografía 12/03/2026 normal?").resultado)
        XCTAssertNil(try uno("Exploración 12/03/2026 mama derecha normal").resultado, "solo habla de un lado")
        XCTAssertNil(try uno("Mastografía 12/03/2026 benigno").resultado, "traducirlo a normal es interpretar")
        XCTAssertNil(try uno("Mastografía 12/03/2026 normal BI-RADS 4").resultado, "se contradice")
        XCTAssertNil(try uno("Mastografía normal").fecha, "no se le pone la de hoy ni la de otro renglón")
        XCTAssertNil(try uno("Mastografía 31/02/2026 normal").fecha, "ese día no existe")
        XCTAssertNil(try uno("Mastografía normal, próxima cita 12/03/2090").fecha, "todavía no llega")
        XCTAssertEqual(try uno("Mastografía 12/03/2026 BI-RADS 4").clasificacion, "BI-RADS 4")
        XCTAssertNil(try uno("Mastografía 12/03/2026 BI-RADS 4 o 5").clasificacion)
    }

    func testElResultadoDeUnEstudioNoPasaAlDeJunto() {
        let abajo = RevisionHoja.estudios(en: "Mastografía 12/03/2026\nUltrasonido 13/03/2026 anormal")
        XCTAssertEqual(abajo.map(\.resultado), [nil, .anormal])
        let mismo = RevisionHoja.estudios(en: "Mastografía 12/03/2026 normal   Ultrasonido 13/03/2026 anormal")
        XCTAssertEqual(mismo.map(\.tipo), [.mastografia, .ultrasonido])
        XCTAssertEqual(mismo.map(\.resultado), [.normal, .anormal])
        XCTAssertEqual(mismo.map { $0.fecha.map(FechasIA.texto) }, ["2026-03-12", "2026-03-13"])
    }

    func testLoImpresoEnElFormatoNoEsUnEstudio() {
        XCTAssertEqual(RevisionHoja.estudios(en: """
            JORNADA DE MASTOGRAFÍA 12/03/2026
            16. A la exploración se observa 1. Cuello sano 2. Cuello anormal 3. Lesión
            23. Conducta a seguir 1. Rutina en un año 2. Mastografía de tamizaje 3. Referencia
            Próxima mastografía: 12/03/2026
            Mastografía 12/03/2026 no se hizo
            """), [])
    }

    func testLosDatosDeLaPacienteSalenJuntosDelPapel() {
        func leida(_ g: PacienteGenerada, _ t: String) -> NuevaPaciente { RevisionHoja.paciente(g, texto: t) }
        let papel = "Nombre: Mariana Solís\nMunicipio: San Pedro\nCalle: Tuxpan\nNacida en 1952\nMastografía 03/02/1998 normal"
        let p = leida(PacienteGenerada(nombreTalCual: "Ana Solís", nombre: "Ana", apellidoPaterno: "Solís", apellidoMaterno: nil,
                                       nacimiento: "1998-02-03", edad: 52, comunidad: "San Tuxpan", municipio: nil), papel)
        XCTAssertEqual(p.nombre, "", "«Ana» solo está dentro de «Mariana»")
        XCTAssertEqual(p.comunidad, "", "las palabras están, pero no juntas")
        XCTAssertNil(p.edad, "52 es parte de 1952")
        XCTAssertNil(p.nacimiento, "esa fecha es de la mastografía")
    }

    // MARK: Coincidencia

    @MainActor
    func testLaExplicacionSoloDiceLasRazonesDelMotor() throws {
        let otra = Paciente(nombre: "Rosa", apellidoPaterno: "Santiago", apellidoMaterno: "Peña", nacimiento: nil, edad: 41,
                            comunidad: "San Pedro", creadaPor: "e")
        let c = Candidata(paciente: otra, puntaje: 0.86, razones: ["nombre parecido", "apellido paterno parecido"])
        XCTAssertEqual(c.explicacion, "Nombre parecido · apellido paterno parecido")
        XCTAssertNil(Candidata(paciente: otra, puntaje: 0.83, razones: []).explicacion)
    }

    // MARK: Resumen

    @MainActor
    private func estudio(_ t: TipoEstudio, _ dia: String, _ r: Resultado, _ c: String? = nil, etapa: Etapa? = nil) -> Estudio {
        Estudio(pacienteId: "p", tipo: t, fecha: FechasIA.fecha(dia)!, resultado: r, registradoPor: "m", clasificacion: c, etapa: etapa)
    }

    @MainActor
    func testElResumenDiceElUltimoDeCadaTipoLosAnormalesYLoPendiente() {
        XCTAssertEqual(ResumenHistorial.renglones([
            estudio(.mastografia, "2024-03-12", .normal),
            estudio(.papanicolaou, "2023-01-10", .anormal, "Bethesda: HSIL"),
            estudio(.papanicolaou, "2025-01-10", .pendiente, etapa: .enLaboratorio),
            estudio(.papanicolaou, "2026-11-20", .normal, "Bethesda: NILM"),
            estudio(.mastografia, "2026-11-21", .anormal, "BI-RADS 4"),
        ]), [
            "Mastografía más reciente, 21 nov 2026: anormal, BI-RADS 4",
            "Papanicolaou más reciente, 20 nov 2026: normal, Bethesda: NILM",
            "Papanicolaou anterior, 10 ene 2025: pendiente",
            "Papanicolaou anterior, 10 ene 2023: anormal, Bethesda: HSIL",
        ])
        XCTAssertEqual(ResumenHistorial.renglones([]), [])
    }

    @MainActor
    func testElResumenDiceSiElResultadoNoBajo() {
        XCTAssertEqual(ResumenHistorial.renglones([estudio(.papanicolaou, "2026-11-20", .pendiente, etapa: .interpretado)]),
                       ["Papanicolaou más reciente, 20 nov 2026: ya tiene resultado, pero no está en este teléfono"])
    }

    // MARK: Dictado

    func testElDictadoVaLiteralEnLaNota() {
        for d in ["mastografía normal, regresa en un año", "mastografia birads 0 traer estudios previos", "no se hizo mastografía, no hubo equipo"] {
            XCTAssertEqual(LecturaEstudio.desdeDictado("  \(d)\n").nota, d)
        }
    }

    func testElDictadoSoloLlenaLoQueDiceConTodasSusLetras() {
        func d(_ t: String) -> EstudioLeido { LecturaEstudio.desdeDictado(t) }
        let normal = d("mastografía normal, regresa en un año")
        XCTAssertEqual(normal.tipo, .mastografia); XCTAssertEqual(normal.resultado, .normal); XCTAssertEqual(normal.porRevisar, [])
        let cero = d("mastografia birads 0 traer estudios previos")
        XCTAssertEqual(cero.clasificacion, "BI-RADS 0"); XCTAssertNil(cero.resultado); XCTAssertEqual(cero.porRevisar, [])

        let noHubo = d("no se hizo mastografía, no hubo equipo")
        XCTAssertNil(noHubo.tipo); XCTAssertEqual(noHubo.porRevisar, ["dice que no se hizo"])
        let dos = d("mastografía normal y ultrasonido anormal")
        XCTAssertNil(dos.tipo); XCTAssertNil(dos.resultado); XCTAssertEqual(dos.porRevisar, ["tipo", "resultado"])
        XCTAssertEqual(d("exploración sin hallazgos").porRevisar, ["resultado"])
        for t in ["mastografía no es anormal", "exploración, mama derecha normal", "mastografía normal, izquierda con nódulo"] {
            XCTAssertNil(d(t).resultado, t)
        }
        for t in ["mastografía birads 2 derecha, birads 4 izquierda", "mastografía birads 4 o 5", "mastografía previa birads 2"] {
            XCTAssertNil(d(t).clasificacion, t); XCTAssertEqual(d(t).porRevisar.contains("clasificación"), true, t)
        }
        let choca = d("mastografía normal birads 4")
        XCTAssertNil(choca.resultado); XCTAssertTrue(choca.contradice)
    }

    func testBethesdaYReferenciaNoSeAdivinan() {
        func d(_ t: String) -> EstudioLeido { LecturaEstudio.desdeDictado(t) }
        XCTAssertEqual(d("papanicolaou LSIL").clasificacion, "Bethesda: LSIL")
        XCTAssertEqual(d("citología ASC-H, no se puede descartar lesión de alto grado").clasificacion, "Bethesda: ASC-H")
        XCTAssertNil(d("papanicolaou sin lesión de alto grado").clasificacion)
        XCTAssertNil(d("papanicolaou, VPH negativo").clasificacion, "eso no es NILM")
        XCTAssertTrue(d("mastografía anormal, referir a hospital").referida)
        XCTAssertFalse(d("mastografía normal, no referir").referida)
        XCTAssertFalse(d("mastografía normal, referida por el centro de salud").referida, "de ahí viene, no va")
    }

    func testDeLaHojaDeDiagnosticoNoSeInventaElTipo() {
        XCTAssertNil(LecturaEstudio.desdeTexto("BI-RADS 4").tipo)
        XCTAssertEqual(LecturaEstudio.desdeTexto("BI-RADS 4").porRevisar, ["tipo"])
        let hoja = LecturaEstudio.desdeTexto("""
            Ultrasonido mamario realizado hoy
            22. BIRADS 1. Mama normal 2. Hallazgos benignos 3. Probablemente benignos
            23. Conducta a seguir 1. Rutina 2. Mastografía de tamizaje 3. Referencia
            Notas:
            control en un año.
            """)
        XCTAssertEqual(hoja.tipo, .ultrasonido)
        XCTAssertNil(hoja.clasificacion, "la lista impresa no es el resultado")
        XCTAssertEqual(hoja.nota, "control en un año.")
    }

    func testQuienFirmaLaHojaNoEsLaPaciente() {
        XCTAssertNil(RevisionHoja.pacienteSinModelo("""
            Sin lesiones sólidas.
            Dra. Lucia Méndez (ficticia)
            21. Nombre, firma y cédula profesional de quien realizó estudio _
            """))
        XCTAssertNil(RevisionHoja.pacienteSinModelo("Dr. Andrés Ruiz\nNombre:"))
        XCTAssertNil(RevisionHoja.pacienteSinModelo("21. Nombre, tirma y cédula protes onal\n- Diaenosticc"), "así leyó Vision una hoja sin paciente")
        XCTAssertEqual(RevisionHoja.pacienteSinModelo("2. Nombre_   Rosa María Santiago Cruz")?.apellidoPaterno, "Santiago")
    }

    func testSinModeloLeeLosCamposSeparados() {
        let p = RevisionHoja.pacienteSinModelo("""
            Nombre(s):   MARÍA GUADALUPE
            Apellido paterno:   HERNÁNDEZ
            Apellido materno:   LÓPEZ
            Edad: 47 años   Comunidad: METLATÓNOC
            """)
        XCTAssertEqual(p?.nombre, "MARÍA GUADALUPE"); XCTAssertEqual(p?.apellidoPaterno, "HERNÁNDEZ"); XCTAssertEqual(p?.apellidoMaterno, "LÓPEZ")
        XCTAssertEqual(p?.edad, 47); XCTAssertEqual(p?.comunidad, "METLATÓNOC")
    }

    func testLosDatosSeCopianDelPapelNoDelModelo() {
        let g = PacienteGenerada(nombreTalCual: "juana ma. gomez santiago", nombre: "juana ma.", apellidoPaterno: "gomez", apellidoMaterno: "santiago",
                                 nacimiento: nil, edad: nil, comunidad: "san martin peras", municipio: nil)
        let p = RevisionHoja.paciente(g, texto: "Nombre: Juana Ma. Gómez Santiago\nComunidad: San Martín Peras")
        XCTAssertEqual([p.nombre, p.apellidoPaterno, p.apellidoMaterno, p.comunidad], ["Juana Ma.", "Gómez", "Santiago", "San Martín Peras"])
    }

    func testUnEstadoNoEsElMunicipio() {
        let g = PacienteGenerada(nombreTalCual: "Ana Ruiz", nombre: "Ana", apellidoPaterno: "Ruiz", apellidoMaterno: nil, nacimiento: nil,
                                 edad: nil, comunidad: "Oaxaca", municipio: "Oaxaca")
        let p = RevisionHoja.paciente(g, texto: "Nombre: Ana Ruiz\nEntidad de nacimiento Oaxaca")
        XCTAssertEqual(p.comunidad, ""); XCTAssertNil(p.municipio)
    }

    func testElEstudioAnteriorNoEsElDeHoy() {
        let hoja = "16. Antecedente de mastografía\n16.2 Resultados última mastografía_ BI-RADS 2 benigno."
        let hoy = LecturaEstudio.desdeTexto(hoja)
        XCTAssertNil(hoy.tipo); XCTAssertNil(hoy.clasificacion)
        XCTAssertNil(LecturaEstudio.desdeDictado("la última mastografía salió birads 2").clasificacion)
        // Como estudio previo sí entra, sin fecha y señalado.
        let previo = RevisionHoja.estudios(en: hoja)
        XCTAssertEqual(previo.map(\.clasificacion), ["BI-RADS 2"])
        XCTAssertNil(previo.first?.fecha); XCTAssertNil(previo.first?.resultado)
    }

    func testSinModeloLaHojaSeLeeConReglas() async {
        let hoja = await Inteligencia.interpretarHoja(texto: "Nombre: Ana Pérez\nMastografía 12/03/2026 normal", conModelo: false)
        XCTAssertEqual(hoja.paciente?.nombre, "Ana")
        XCTAssertEqual(hoja.estudios.count, 1)
        XCTAssertFalse(hoja.conModelo)
    }
}
