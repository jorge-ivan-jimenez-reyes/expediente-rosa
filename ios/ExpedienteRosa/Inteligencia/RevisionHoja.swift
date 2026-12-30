import Foundation

/// Un estudio anotado en una hoja. Lo que el renglón no dice claro va en nil y la pantalla lo señala.
struct EstudioDeHoja: Sendable, Hashable {
    var tipo: TipoEstudio
    var fecha: Date?
    var resultado: Resultado?
    var clasificacion: String?
    /// Lo que leyó Vision, sin cambios, para compararlo con el papel.
    var renglon: String
    /// Vision no estaba seguro de los números de ese renglón: la fecha puede ser otra y hay que verla en el papel.
    var fechaDudosa = false
}

/// Lo que se saca de una hoja contra el texto que leyó Vision. Los estudios salen solo con reglas; el modelo del
/// teléfono únicamente separa los datos de la paciente, y lo que no está escrito tal cual en el papel se descarta.
/// Una persona revisa siempre antes de guardar.
enum RevisionHoja {
    // MARK: Paciente

    static func paciente(_ g: PacienteGenerada, texto: String) -> NuevaPaciente {
        let todo = TextoClinico.plegar(texto)
        let lineas = todo.split(whereSeparator: \.isNewline).map(String.init)
        func escrito(_ s: String) -> String { TextoClinico.copia(de: s, en: texto) ?? "" }
        var nombre = TextoIA.limpio(g.nombre)
        let paterno = escrito(TextoIA.limpio(g.apellidoPaterno))
        var materno = TextoIA.opcional(g.apellidoMaterno)

        // "Rosa Isela Vásquez": todo lo que va antes del paterno es nombre de pila; lo de después, materno.
        var palabras = TextoIA.limpio(g.nombreTalCual).split(separator: " ").map(String.init)
        if let etiqueta = palabras.lastIndex(where: { $0.hasSuffix(":") }) { palabras.removeSubrange(...etiqueta) }  // "Nombre:"
        if !paterno.isEmpty, let i = palabras.firstIndex(where: { TextoClinico.plegar($0) == TextoClinico.plegar(paterno) }), i >= 1 {
            nombre = palabras[..<i].joined(separator: " ")
            materno = palabras[(i + 1)...].joined(separator: " ").nilSiVacio
        }
        if let m = materno, TextoClinico.plegar(m) == TextoClinico.plegar(paterno) { materno = nil }

        var comunidad = escrito(TextoIA.limpio(g.comunidad))
        let municipio = TextoIA.opcional(g.municipio).map(sinEstado).map(escrito)?.nilSiVacio
            .flatMap { estados.contains(TextoClinico.plegar($0)) ? nil : $0 }
        // En algunos formatos el estado sale en «Entidad de nacimiento»: un estado no es la comunidad. Ahí la
        // comunidad está en «Residencia habitual».
        if comunidad.isEmpty || estados.contains(TextoClinico.plegar(comunidad)) { comunidad = residencia(en: texto) ?? "" }

        let edad = edad(en: texto) ?? g.edad.flatMap { e in
            deEdad(texto).contains { l in let p = TextoClinico.palabras(l); return p.contains(String(e)) && (p.contains("edad") || p.contains("anos")) } ? e : nil
        }

        // La fecha del modelo solo vale en un renglón que hable de nacimiento, o en el que le sigue.
        let deNacer = lineas.indices.filter { i in lineas[i].contains(#/\bnac/#) || (i > 0 && lineas[i - 1].contains(#/\bnac/#) && TextoClinico.tipos(en: lineas[i]).isEmpty) }
        let nacLeido = primerGrupo(#/(?:f\.?\s*(?:de\s*)?nac[a-z]*\.?|nacimiento|nacio)\s*:?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4})/#, en: todo)
        let nacimiento = (nacLeido ?? TextoIA.opcional(g.nacimiento).flatMap { f in deNacer.lazy.compactMap { fechaEscrita(f, en: lineas[$0]) }.first })
            .flatMap(FechasIA.normalizar)

        return NuevaPaciente(nombre: escrito(nombre), apellidoPaterno: paterno, apellidoMaterno: materno.map(escrito)?.nilSiVacio,
                             nacimiento: nacimiento, edad: edad.flatMap { (0...120).contains($0) ? $0 : nil }, comunidad: comunidad, municipio: municipio)
    }

    /// Renglones donde «edad» puede ser la de la paciente.
    private static func deEdad(_ texto: String) -> [String] {
        TextoClinico.plegar(texto).split(whereSeparator: \.isNewline).map(String.init)
            .filter { l in !["vida sexual", "menarca", "menopau", "vacuna"].contains { l.contains($0) } }
    }

    /// «Edad en años 55» (formatos de papel) antes que cualquier otra «edad».
    private static func edad(en texto: String) -> Int? {
        let lineas = deEdad(texto)
        return (lineas.lazy.compactMap { primerGrupo(#/edad en anos\s*_*\s*(\d{2,3})/#, en: $0) }.first
            ?? lineas.lazy.compactMap { primerGrupo(#/\bedad\s*:?\s*(\d{2,3})(?!\s*anos de)/#, en: $0) }.first).flatMap { Int($0) }
    }

    // MARK: Estudios

    /// Un estudio por cada mención con fecha, resultado o clasificación en su propio renglón. Sin eso, la palabra
    /// suele ser del formato impreso.
    /// `dudosos`: los fragmentos de `LectorTexto.Lectura.dudosos`. Una fecha que salga en uno de ellos queda marcada.
    static func estudios(en texto: String, dudosos: [String] = []) -> [EstudioDeHoja] {
        let fechasDudosas = fechas(en: dudosos)
        let lineas = texto.split(whereSeparator: \.isNewline).map { String($0).trimmingCharacters(in: .whitespaces) }
        // Con la lista Bethesda impresa, el resultado del papanicolaou lo captura el médico.
        let listaBethesda = TextoClinico.plegar(texto).contains("bethesda")
        var salida: [EstudioDeHoja] = []
        for (i, linea) in lineas.enumerated() where !esLista(linea) {
            // «Jornada de mastografía», «Próxima mastografía»: un encabezado o una cita, no un estudio hecho.
            let antes = TextoClinico.palabras(linea).prefix { TextoClinico.tipo(palabra: $0) == nil }
            if antes.contains(where: { p in ["jornada", "proxim", "formato", "solicitud"].contains { p.hasPrefix($0) } }) { continue }
            let tramos = porEstudio(linea)
            for (tipo, tramo) in tramos where !TextoClinico.diceQueNoSeHizo(tramo) {
                var e = EstudioDeHoja(tipo: tipo, renglon: tramo)
                e.fecha = fechaUnica(en: tramo)
                e.fechaDudosa = e.fecha.map { fechasDudosas.contains(FechasIA.texto($0)) || fechaCorta(en: tramo) } ?? false
                if !(tipo == .papanicolaou && listaBethesda) {
                    e.resultado = TextoClinico.resultado(en: tramo)
                    if tipo == .mastografia || tipo == .ultrasonido { e.clasificacion = TextoClinico.birads(en: tramo, previo: true) }
                    if let r = e.resultado, let otro = e.clasificacion.flatMap(Clasificacion.sugerencia)?.resultado, r != otro { e.resultado = nil }
                }
                guard e.fecha != nil || e.resultado != nil || e.clasificacion != nil else { continue }
                if tramos.count == 1, i + 1 < lineas.count, sigue(lineas[i + 1]) { e.renglon += "\n" + lineas[i + 1] }
                salida.append(e)
            }
        }
        return salida
    }

    /// Una fecha con el día o el mes de un solo dígito («05/1/2022»). Vision se come un dígito sin bajar su confianza
    /// (así leyó un «05/11/2022» escrito a mano), y lo que queda parece una fecha buena: se confirma con el papel.
    static func fechaCorta(en texto: String) -> Bool {
        texto.matches(of: #/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.]\d{4}/#).contains { $0.1.count == 1 || $0.2.count == 1 }
    }

    /// Las fechas completas escritas en esos fragmentos, como «AAAA-MM-DD».
    static func fechas(en fragmentos: [String]) -> Set<String> {
        Set(fragmentos.flatMap { $0.matches(of: #/\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4}/#).compactMap { FechasIA.normalizar(String($0.0)) } })
    }

    /// Una fecha de nacimiento de la que Vision no estaba seguro, o escrita con el día o el mes de un solo dígito
    /// (pudo faltarle uno), no pasa al formulario: se escribe a mano.
    static func sinDudas(_ p: NuevaPaciente, dudosos: [String], texto: String = "") -> NuevaPaciente {
        // Se mira lo que dice el renglón de nacimiento (o el que le sigue), no el valor: de «13/7/1968» puede haber
        // salido un 3 de julio.
        let lineas = texto.split(whereSeparator: \.isNewline).map { TextoClinico.plegar(String($0)) }
        let corta = lineas.indices.contains { i in
            let deNacer = lineas[i].contains(#/\bnac/#) || (i > 0 && lineas[i - 1].contains(#/\bnac/#) && TextoClinico.tipos(en: lineas[i]).isEmpty)
            return deNacer && fechaCorta(en: lineas[i])
        }
        guard let n = p.nacimiento, corta || fechas(en: dudosos).contains(n) else { return p }
        var p = p
        p.nacimiento = nil
        return p
    }

    /// Un renglón impreso con opciones numeradas: «1. Si 2. No».
    static func esLista(_ linea: String) -> Bool {
        TextoClinico.plegar(linea).matches(of: #/(?:^|\s)\d{1,2}\s*[.,]\s*[a-z]/#).count >= 2
    }

    /// Parte el renglón donde empieza a hablar de otro tipo de estudio. Lo de antes del primero va con el primero.
    private static func porEstudio(_ linea: String) -> [(TipoEstudio, String)] {
        var tramos: [(TipoEstudio, String)] = []
        var previo = ""
        for palabra in linea.split(separator: " ", omittingEmptySubsequences: false) {
            let tipo = TextoClinico.palabras(String(palabra)).lazy.compactMap(TextoClinico.tipo(palabra:)).first
            if let tipo, tipo != tramos.last?.0 {
                tramos.append((tipo, tramos.isEmpty ? previo + palabra : String(palabra)))
            } else if tramos.isEmpty {
                previo += palabra + " "
            } else {
                tramos[tramos.count - 1].1 += " " + palabra
            }
        }
        return tramos.map { ($0.0, $0.1.trimmingCharacters(in: .whitespaces)) }
    }

    /// El renglón de abajo es parte del mismo estudio si no empieza otra cosa: otro estudio, otra fecha, un campo o una firma.
    private static func sigue(_ linea: String) -> Bool {
        let l = TextoClinico.plegar(linea)
        return TextoClinico.tipos(en: l).isEmpty && !l.contains(#/\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}/#) && !esLista(l)
            && !l.contains(#/^\d+\s*\./#) && !l.contains(#/^[a-z ()]{2,30}:/#) && !l.contains(#/\b(?:dra?|enf|registro|firma|contacto)\b/#)
    }

    /// La única fecha completa del renglón, si ese día existe y ya pasó.
    private static func fechaUnica(en s: String) -> Date? {
        let fechas = s.matches(of: #/(?:^|\D)(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4})(?!\d)/#).map { String($0.1) }
        guard fechas.count == 1, let f = FechasIA.fecha(fechas[0]), Calendar.current.startOfDay(for: f) <= .now else { return nil }
        return f
    }

    /// Sin modelo (simulador o iPhone sin Apple Intelligence): lee los formatos conocidos con reglas.
    /// Nombre del renglón de «Nombre» (o el de arriba, donde suele quedar lo escrito a mano),
    /// edad de «Edad en años», comunidad de «Residencia habitual». Lo que no se lee queda vacío.
    static func pacienteSinModelo(_ texto: String) -> NuevaPaciente? {
        let crudas = texto.split(whereSeparator: \.isNewline).map { String($0).trimmingCharacters(in: .whitespaces) }
        /// Lo escrito a la derecha de una etiqueta. Vision separa las columnas con espacios.
        func campo(_ etiqueta: String, en l: String) -> String? {
            guard let r = l.range(of: "(?:^|\\s)\\d*\\.?\\s*\(etiqueta)(?:\\(s\\))?[\\s.:_]*", options: [.regularExpression, .caseInsensitive]) else { return nil }
            return (l[r.upperBound...].components(separatedBy: "   ").first ?? "").trimmingCharacters(in: CharacterSet(charactersIn: " ._:-"))
        }
        // Quien firma la hoja no es la paciente: «Nombre, firma y cédula…», «Dra. …».
        func pareceNombre(_ l: String) -> Bool {
            let p = TextoClinico.palabras(l)
            return (1...6).contains(p.count) && !l.contains(where: \.isNumber)
                && !p.contains { ["datos", "nombre", "apellido", "formato", "prevencion", "entidad", "fecha", "folio", "firma", "cedula", "dr", "dra", "enf"].contains($0) }
        }
        guard let i = crudas.firstIndex(where: {
            let l = TextoClinico.plegar($0)
            return l.contains(#/^\s*\d*\.?\s*nombre/#) && !l.contains("firma") && !l.contains("cedula")
        }) else { return nil }
        let nombre: String, paterno: String, materno: String?
        if let p = crudas.lazy.compactMap({ campo("apellido paterno", en: $0) }).first, pareceNombre(p) {
            nombre = campo("nombre", en: crudas[i]).flatMap { pareceNombre($0) ? $0 : nil } ?? ""
            paterno = p
            materno = crudas.lazy.compactMap { campo("apellido materno", en: $0) }.first.flatMap { pareceNombre($0) ? $0 : nil }
        } else {
            // Lo escrito a mano suele quedar en el renglón de arriba o en el de abajo.
            let candidatas = [campo("nombre", en: crudas[i]) ?? "", i > 0 ? crudas[i - 1] : "", i + 1 < crudas.count ? crudas[i + 1] : ""]
                .map { $0.components(separatedBy: "   ").first ?? $0 }
            guard let completo = candidatas.first(where: { pareceNombre($0) && !$0.contains(":") && TextoClinico.palabras($0).count >= 2 }) else { return nil }
            let palabras = completo.split(separator: " ").map(String.init).filter { $0.contains(where: \.isLetter) }
            (nombre, paterno, materno) = palabras.count >= 3
                ? (palabras.dropLast(2).joined(separator: " "), palabras[palabras.count - 2], palabras.last)
                : (palabras[0], palabras[1], nil)
        }
        let comunidad = residencia(en: texto) ?? crudas.lazy.compactMap { campo("comunidad", en: $0) }.first { !$0.isEmpty }
        return NuevaPaciente(nombre: nombre, apellidoPaterno: paterno, apellidoMaterno: materno,
                             nacimiento: nil, edad: edad(en: texto), comunidad: comunidad ?? "", municipio: nil)
    }

    static func residencia(en texto: String) -> String? {
        let crudas = texto.split(whereSeparator: \.isNewline).map { String($0).trimmingCharacters(in: .whitespaces) }
        guard let i = crudas.firstIndex(where: { TextoClinico.plegar($0).contains("residencia") }) else { return nil }
        let mismo = crudas[i].components(separatedBy: CharacterSet(charactersIn: ":")).last ?? ""
        let esEtiqueta = { (l: String) in l.range(of: #"^\s*\d+\s*\."#, options: .regularExpression) != nil }
        var candidata = TextoClinico.plegar(mismo).contains("residencia")
            ? (crudas.dropFirst(i + 1).prefix(2).first { !esEtiqueta($0) && !$0.isEmpty } ?? "")
            : mismo
        candidata = candidata.components(separatedBy: ",").first?.trimmingCharacters(in: .whitespaces) ?? ""
        let limpia = TextoClinico.plegar(candidata)
        guard limpia.count >= 3, !limpia.contains("telefono"), !estados.contains(limpia) else { return nil }
        return candidata
    }

    static let estados: Set<String> = [
        "aguascalientes", "baja california", "baja california sur", "campeche", "chiapas", "chihuahua",
        "ciudad de mexico", "cdmx", "coahuila", "colima", "durango", "estado de mexico", "guanajuato", "guerrero",
        "hidalgo", "jalisco", "michoacan", "morelos", "nayarit", "nuevo leon", "oaxaca", "puebla", "queretaro",
        "quintana roo", "san luis potosi", "sinaloa", "sonora", "tabasco", "tamaulipas", "tlaxcala", "veracruz",
        "yucatan", "zacatecas",
    ]

    // MARK: Apoyo

    /// "Huejuquilla el Alto, Jal." → "Huejuquilla el Alto".
    static func sinEstado(_ s: String) -> String {
        guard let coma = s.lastIndex(of: ","), s[s.index(after: coma)...].trimmingCharacters(in: .whitespaces).count <= 6 else { return s }
        return TextoIA.limpio(String(s[..<coma]))
    }

    /// La fecha del modelo solo vale si sus tres números están en la hoja; se devuelve como está en la hoja.
    static func fechaEscrita(_ f: String, en todo: String) -> String? {
        guard let (a, m, d) = FechasIA.componentes(f) else { return nil }
        let candidatos = [String(format: "%02d/%02d/%04d", d, m, a), String(format: "%d/%d/%04d", d, m, a),
                          String(format: "%02d-%02d-%04d", d, m, a), String(format: "%04d-%02d-%02d", a, m, d)]
        if let escrita = candidatos.first(where: { suelta($0, en: todo) }) { return escrita }
        // El modelo volteó día y mes: si la versión volteada sí está en la hoja, se usa esa.
        let volteada = String(format: "%02d/%02d/%04d", m, d, a)
        return d <= 12 && suelta(volteada, en: todo) ? volteada : nil
    }

    /// La fecha está en la hoja sin otro dígito pegado: «3/11/1968» no está en «13/11/1968».
    static func suelta(_ fecha: String, en todo: String) -> Bool {
        var desde = todo.startIndex
        while let r = todo.range(of: fecha, range: desde..<todo.endIndex) {
            let antes = r.lowerBound > todo.startIndex ? todo[todo.index(before: r.lowerBound)] : " "
            let despues = r.upperBound < todo.endIndex ? todo[r.upperBound] : " "
            if !antes.isNumber && !despues.isNumber { return true }
            desde = todo.index(after: r.lowerBound)
        }
        return false
    }

    static func primerGrupo(_ r: Regex<(Substring, Substring)>, en s: String) -> String? {
        s.firstMatch(of: r).map { String($0.1) }
    }
}
