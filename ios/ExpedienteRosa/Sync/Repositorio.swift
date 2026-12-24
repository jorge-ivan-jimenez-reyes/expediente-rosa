import Foundation
import SwiftData

/// Escrituras locales. Cada alta o estudio se guarda junto con su evento pendiente
/// en el mismo `save()`: o quedan los dos o ninguno.
@MainActor
struct Repositorio {
    enum Falla: LocalizedError, Equatable {
        case sinFirma, sinTexto, faltaNombre, faltaComunidad, faltaEdad, falta(String), nacimientoInvalido, edadInvalida, notaLarga
        case sinCambios, campoNoEditable(String), campoVacio(String), motivoLargo, clasificacionLarga, visitaConEstudios
        case noEsta(String), yaEsta, pareceOtra
        var errorDescription: String? {
            switch self {
            case .sinFirma: "Sin firma de consentimiento no se puede guardar."
            case .sinTexto: "Sin el texto de consentimiento de la organización no se puede dar de alta."
            case .falta(let c): "Falta: \(c)."
            case .faltaNombre: "Faltan el nombre o el apellido paterno."
            case .faltaComunidad: "Falta la comunidad."
            case .faltaEdad: "Falta la edad o la fecha de nacimiento."
            case .nacimientoInvalido: "La fecha de nacimiento debe ser AAAA-MM-DD y existir en el calendario."
            case .edadInvalida: "La edad debe estar entre 0 y 120."
            case .notaLarga: "La nota no puede pasar de 500 caracteres."
            case .sinCambios: "No hay cambios que guardar."
            case .campoNoEditable(let c): "El campo «\(c)» no se puede editar."
            case .campoVacio(let c): "El campo «\(c)» no puede quedar vacío."
            case .motivoLargo: "El motivo no puede pasar de 200 caracteres."
            case .clasificacionLarga: "La clasificación no puede pasar de 100 caracteres."
            case .visitaConEstudios: "Hay estudios de esa visita. Corrígela o descarta antes esos estudios."
            case .noEsta(let quien): "El servidor volvió a un respaldo y ya no tiene a \(quien). Vuelve a registrarla con su firma."
            case .yaEsta: "El servidor ya tiene a esta paciente. No hace falta registrarla otra vez."
            case .pareceOtra: "Estos datos parecen de otra persona. Si es ella, deja el dato como estaba y corrígelo después de guardar. Si no es ella, cancela y regístrala como nueva."
            }
        }
    }

    let contexto: ModelContext
    /// Quién registra (va a `creadaPor` / `registradoPor`).
    var autor: String
    /// Su cuenta: con ella se sabe si dos registros son de la misma persona.
    var login: String?
    /// Se llama después de cada escritura (el Sincronizador lo usa para contar pendientes).
    var alCambiar: (@MainActor () -> Void)?
    /// Jornada en curso, elegida en «Antes de salir» (AppStorage "comunidad" y "estado"). Va en cada visita nueva.
    var comunidadJornada: String?
    var estadoJornada: String?
    /// Qué campos del alta pide la organización.
    var formulario: Formulario

    init(contexto: ModelContext, autor: String = Config.dispositivo, login: String? = nil, alCambiar: (@MainActor () -> Void)? = nil,
         comunidadJornada: String? = UserDefaults.standard.string(forKey: "comunidad"),
         estadoJornada: String? = UserDefaults.standard.string(forKey: "estado"), formulario: Formulario = Formulario()) {
        self.formulario = formulario
        // El servidor no acepta un registro sin quién lo hizo.
        self.contexto = contexto; self.autor = autor.limpio.nilSiVacio ?? Config.dispositivo; self.login = login; self.alCambiar = alCambiar
        self.comunidadJornada = comunidadJornada?.limpio.nilSiVacio
        self.estadoJornada = estadoJornada?.limpio.nilSiVacio
    }

    /// «San Martín Peras · noviembre 2026»: comunidad de la jornada (o la de la paciente) y el mes.
    nonisolated static func nombreJornada(comunidad: String, fecha: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "es_MX")
        f.dateFormat = "LLLL yyyy"
        // La API acepta 120 letras y rechazaría la visita, no el estudio que cuelga de ella.
        let mes = " · " + f.string(from: fecha)
        return comunidad.prefix(120 - mes.count) + mes
    }

    /// Visita nueva con la comunidad, la entidad y el nombre de la jornada en curso: donde se atendió, no donde vive.
    private func nuevaVisita(_ p: Paciente, fecha: Date, motivo: String?) -> Visita {
        Visita(pacienteId: p.id, fecha: fecha, comunidad: comunidadJornada ?? p.comunidad, motivo: motivo, registradaPor: autor,
               estado: estadoJornada,
               jornada: Self.nombreJornada(comunidad: comunidadJornada ?? p.comunidad, fecha: fecha))
    }

    /// Guarda la paciente y encola "alta" y "consentimiento", con el texto que se le mostró. Valida lo mismo que la API
    /// para que la cola nunca se atore.
    /// `deNuevo`: una ficha que el servidor perdió al volver a un respaldo. Conserva su id y su folio, así que lo que
    /// esperaba en la cola entra con esta alta. Si el teléfono que la dio de alta la vuelve a mandar, el servidor ve el
    /// mismo id con otro contenido y decide coordinación: no quedan dos.
    @discardableResult
    func alta(_ p: NuevaPaciente, firma: FirmaCapturada, texto: TextoConsentimiento, deNuevo ficha: Paciente? = nil) throws -> Paciente {
        if let ficha, !ficha.noEsta { throw Falla.yaEsta }
        guard texto.sirve else { throw Falla.sinTexto }
        guard firma.vale else { throw Falla.sinFirma }
        let nombre = p.nombre.limpio, paterno = p.apellidoPaterno.limpio, comunidad = p.comunidad.limpio
        guard !nombre.isEmpty, !paterno.isEmpty else { throw Falla.faltaNombre }
        guard !comunidad.isEmpty else { throw Falla.faltaComunidad }
        let nacimiento = p.nacimiento?.limpio.nilSiVacio
        if let nacimiento, FechasIA.normalizar(nacimiento) != nacimiento { throw Falla.nacimientoInvalido }
        if let edad = p.edad, !(0...120).contains(edad) { throw Falla.edadInvalida }
        guard nacimiento != nil || p.edad != nil else { throw Falla.faltaEdad }
        // Lo que este formulario no enseña nadie lo cambió: se queda como estaba.
        let municipio = p.municipio?.limpio.nilSiVacio ?? (formulario.municipio == .oculto ? ficha?.municipio : nil)
        let entidad = p.entidadNacimiento?.limpio.nilSiVacio ?? (formulario.entidadNacimiento == .oculto ? ficha?.entidadNacimiento : nil)
        let externo = p.idExterno?.limpio.nilSiVacio ?? (formulario.idExterno == .oculto ? ficha?.idExterno : nil)
        for (campo, regla, valor) in [("municipio", formulario.municipio, municipio), ("entidadNacimiento", formulario.entidadNacimiento, entidad),
                                      ("idExterno", formulario.idExterno, externo)] where regla == .obligatorio && valor == nil {
            throw Falla.falta(CampoPaciente.enFrase(campo))
        }

        let ahora = Date.now
        let paciente = Paciente(id: ficha?.id ?? UUID().uuidString, folio: ficha?.folio.nilSiVacio ?? Paciente.nuevoFolio(), nombre: nombre, apellidoPaterno: paterno,
                                apellidoMaterno: p.apellidoMaterno?.limpio.nilSiVacio,
                                nacimiento: nacimiento, edad: p.edad, edadEn: p.edad == nil ? nil : Dia.texto(ahora), comunidad: comunidad,
                                municipio: municipio,
                                consentimiento: ahora, consentimientoFirmado: firma.dibujo, creadaPor: autor, creada: ahora)
        paciente.entidadNacimiento = entidad
        paciente.idExterno = externo
        if let ficha, !Coincidencias.puedeSerElla(paciente, guardada: ficha) { throw Falla.pareceOtra }
        let eventos = [
            EventoPendiente(tipo: "alta", payload: try JSONEncoder().encode(paciente.dto)),
            EventoPendiente(tipo: "consentimiento", payload: try JSONEncoder().encode(consentimiento(de: paciente.id, firma: firma, texto: texto, aceptado: ahora))),
        ]
        guard let ficha else { try guardar([paciente], eventos); return paciente }
        do {
            ficha.restaurar(paciente.instantanea)
            ficha.folio = paciente.folio; ficha.creadaPor = autor; ficha.creada = ahora
            ficha.consentimiento = ahora; ficha.consentimientoFirmado = firma.dibujo; ficha.firmaGuardada = nil
            ficha.version = 1; ficha.sinAceptar = nil; ficha.noEsta = false; ficha.porRevisar = false
            // Una corrección de antes ya está en lo que acaba de firmar, o la paciente dijo otra cosa: no sale después a pisarlo.
            for (ev, _) in try correccionesPendientes(de: ficha) { contexto.delete(ev) }
            // Las visitas que se bajaron se perdieron con ella: un estudio de hoy no puede colgar de una que el servidor no tiene.
            let porMandar = Set(try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.tipo == "visita" })).compactMap { $0.dto?.visita?.id })
            for v in visitas(de: ficha) where !porMandar.contains(v.id) { contexto.delete(v) }
            try guardar([], eventos)
        } catch { contexto.rollback(); throw error }
        return ficha
    }

    func consentimiento(de pacienteId: String, firma: FirmaCapturada, texto: TextoConsentimiento, aceptado: Date) -> ConsentimientoDTO {
        ConsentimientoDTO(id: UUID().uuidString, pacienteId: pacienteId, version: texto.version, huellaTexto: texto.huella,
                          aceptado: ISO.texto(aceptado), registradoPor: autor,
                          firma: .init(metodo: firma.metodo.rawValue, trazos: firma.trazos))
    }

    /// Si la ficha ya se unió a otra, se ve en la que quedó, pero guarda de cuál venía y viaja con esa: el servidor
    /// redirige, y si la unión se deshace regresa a la suya.
    /// Guarda el estudio y encola el evento "estudio". Lo liga a la visita de ese día de la paciente
    /// (normalmente hoy); si no hay, la crea y encola también el evento "visita", todo en el mismo `save()`.
    @discardableResult
    func agregarEstudio(_ e: NuevoEstudio, a ficha: Paciente) throws -> Estudio {
        let p = viva(de: ficha), origen = p.id == ficha.id ? nil : ficha.id
        if p.noEsta { throw Falla.noEsta(p.nombreCompleto) }
        let (nota, clasificacion) = try textos(de: e)

        var registros: [any PersistentModel] = []
        var eventos: [EventoPendiente] = []
        let delDia: Visita
        if let ya = try visita(de: p, dia: e.fecha, origen: origen) {
            delDia = ya
        } else {
            delDia = nuevaVisita(p, fecha: e.fecha, motivo: "jornada de tamizaje")
            delDia.fichaOriginal = origen
            registros.append(delDia)
            eventos.append(EventoPendiente(tipo: "visita", payload: try JSONEncoder().encode(delDia.dto(de: ficha.id))))
        }
        let etapa = Etapa.alGuardar(e.tipo, e.resultado)
        let estudio = Estudio(pacienteId: p.id, tipo: e.tipo, fecha: e.fecha, resultado: e.resultado,
                              nota: nota, registradoPor: autor, visitaId: delDia.id,
                              clasificacion: clasificacion, conducta: e.conducta, etapa: etapa,
                              interpretadoPor: etapa == .interpretado ? autor : nil,
                              interpretadoEn: etapa == .interpretado ? .now : nil)
        estudio.fichaOriginal = origen
        registros.append(estudio)
        eventos.append(EventoPendiente(tipo: "estudio", payload: try JSONEncoder().encode(estudio.dto(de: ficha.id))))
        try guardar(registros, eventos)
        return estudio
    }

    func textos(de e: NuevoEstudio) throws -> (nota: String?, clasificacion: String?) {
        let nota = e.nota?.limpio.nilSiVacio, clasificacion = e.clasificacion?.limpio.nilSiVacio
        if let nota, nota.count > 500 { throw Falla.notaLarga }
        if let clasificacion, clasificacion.count > 100 { throw Falla.clasificacionLarga }
        return (nota, clasificacion)
    }

    /// La ficha en la que quedó, si coordinación la unió a otra mientras estaba en pantalla.
    func viva(de p: Paciente) -> Paciente { (try? Uniones(contexto: contexto).viva(de: p.id)) ?? p }

    /// Registra que la paciente vino hoy y encola el evento "visita". Si ya hay visita de hoy, la devuelve sin duplicar.
    @discardableResult
    func registrarVisita(_ ficha: Paciente, motivo: String? = nil) throws -> Visita {
        let p = viva(de: ficha), origen = p.id == ficha.id ? nil : ficha.id
        if p.noEsta { throw Falla.noEsta(p.nombreCompleto) }
        let motivo = motivo?.limpio.nilSiVacio
        if let motivo, motivo.count > 200 { throw Falla.motivoLargo }
        if let ya = try visita(de: p, dia: .now, origen: origen) { return ya }
        let v = nuevaVisita(p, fecha: .now, motivo: motivo)
        v.fichaOriginal = origen
        try guardar([v], [EventoPendiente(tipo: "visita", payload: try JSONEncoder().encode(v.dto(de: ficha.id)))])
        return v
    }

    /// Campos que la API deja corregir después del alta (`CamposEditables` en api/src/index.ts).
    nonisolated static let camposEditables: Set<String> = ["nombre", "apellidoPaterno", "apellidoMaterno", "nacimiento", "edad",
                                               "comunidad", "municipio", "entidadNacimiento", "idExterno"]

    /// Corrige datos de la paciente: aplica local y encola "actualizacion" con `versionBase = p.version`,
    /// la última que se sabe del servidor (solo la mueve el Sincronizador). Manda solo los campos que se
    /// pasan (los cambiados). Si en el servidor alguien más ya cambió a la paciente, no se aplica allá y
    /// queda en /conflictos para la coordinadora.
    /// Si ya hay una corrección suya que no ha salido, se juntan en una. La de otra persona, o la que sigue a una que ya
    /// salió, va aparte y la espera: la que salió hace falta completa si el servidor se restaura de un respaldo.
    /// Una de antes, sin `visto`, tampoco se junta: se manda como estaba. Solo si no se aceptó se corrige ahí mismo.
    /// `desde`: lo que se veía al empezar a escribir. Si mientras tanto bajó del servidor otro valor para uno de estos
    /// campos, viaja con la versión de entonces y lo decide coordinación.
    /// Si el servidor no aceptó su alta, se corrige el alta. En una ficha que ya se unió se manda con el id que se
    /// tenía en pantalla: el servidor sabe a cuál va y si choca.
    func actualizar(_ p: Paciente, campos: [String: ValorCampo], desde: EdicionDatos? = nil) throws {
        if p.noEsta { throw Falla.noEsta(p.nombreCompleto) }
        var limpios: [String: ValorCampo] = [:]
        for (k, v) in campos {
            guard Self.camposEditables.contains(k) else { throw Falla.campoNoEditable(k) }
            switch (k, v) {
            case ("edad", .numero(let n)):
                guard (0...120).contains(n) else { throw Falla.edadInvalida }
                limpios[k] = v
            case ("edad", .texto(let t)):
                guard let n = Int(t.limpio), (0...120).contains(n) else { throw Falla.edadInvalida }
                limpios[k] = .numero(n)
            case (_, .numero(let n)):
                limpios[k] = .texto(String(n))
            case (_, .texto(let t)):
                let t = t.limpio
                guard !t.isEmpty else { throw Falla.campoVacio(k) }   // la API no deja borrar un campo
                if k == "nacimiento", FechasIA.normalizar(t) != t { throw Falla.nacimientoInvalido }
                limpios[k] = .texto(t)
            }
        }
        guard !limpios.isEmpty else { throw Falla.sinCambios }
        if limpios["edad"] != nil { limpios["edadEn"] = .texto(Dia.hoy) }   // la edad siempre va con su fecha
        if let ev = try altaRechazada(de: p) { return try corregirAlta(ev, p, limpios) }

        let ultima = try correccionesPendientes(de: p).first, previa = ultima.flatMap {
            !$0.evento.enviado && esMio($0.evento, autor: $0.dto.autor) && ($0.dto.visto != nil || $0.evento.motivo != nil) ? $0 : nil
        }
        let sinCambiar = desde.map { d in limpios.keys.allSatisfy { d.vistos[$0] == .some(p.valor($0)) } } ?? true
        // Lo primero que se vio de cada campo. Con una rechazada que no lo traía no se sabe, y a medias diría que no había nada.
        let visto = Paciente.Instantanea(uniqueKeysWithValues: limpios.keys.map { ($0, desde?.vistos[$0] ?? p.valor($0)) })
        let a = ActualizacionDTO(pacienteId: p.id, campos: (previa?.dto.campos ?? [:]).merging(limpios) { $1 },
                                 versionBase: ultima?.dto.versionBase ?? (sinCambiar ? p.version : desde!.version), autor: autor,
                                 visto: previa == nil ? visto : previa?.dto.visto?.merging(visto) { ya, _ in ya })
        let payload = try JSONEncoder().encode(a)
        let creado = try siguiente()
        let evento = previa?.evento ?? EventoPendiente(tipo: "actualizacion", payload: payload)
        let antes = p.instantanea, llaveAntes = evento.llave, payloadAntes = evento.payload, motivoAntes = evento.motivo, valoresAntes = evento.antes
        evento.antes = try JSONEncoder().encode(evento.valoresAntes.merging(limpios.map { ($0.key, p.valor($0.key)) }) { ya, _ in ya })
        if previa != nil {
            // Llave nueva: la anterior pudo llegar sin que volviera la respuesta, y el servidor daría esta por repetida.
            evento.llave = UUID().uuidString
            evento.payload = payload
            evento.motivo = nil
        } else {
            evento.login = login
            evento.creado = creado
            contexto.insert(evento)
        }
        for (k, v) in limpios { p.poner(k, v) }
        do {
            try contexto.save()
        } catch {
            if previa == nil { contexto.delete(evento) } else { evento.llave = llaveAntes; evento.payload = payloadAntes; evento.motivo = motivoAntes; evento.antes = valoresAntes }
            p.restaurar(antes)
            throw error
        }
        alCambiar?()
    }

    /// Lo capturó quien está usando el teléfono. El nombre solo cuenta si de ninguno se sabe la cuenta.
    func esMio(_ ev: EventoPendiente, autor suyo: String?) -> Bool { ev.login == nil && login == nil ? suyo == autor : ev.login == login }

    /// Las que faltan por mandar, de quien sean, la última primero.
    private func correccionesPendientes(de p: Paciente) throws -> [(evento: EventoPendiente, dto: ActualizacionDTO)] {
        let d = FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.tipo == "actualizacion" && $0.confirmadoEn == nil },
                                                 sortBy: [SortDescriptor(\.creado, order: .reverse)])
        return try contexto.fetch(d).compactMap { ev in ev.dto?.actualizacion.flatMap { $0.pacienteId == p.id ? (ev, $0) : nil } }
    }

    /// Visitas de la paciente, la más reciente primero.
    func visitas(de p: Paciente) -> [Visita] {
        let id = p.id
        let d = FetchDescriptor<Visita>(predicate: #Predicate { $0.pacienteId == id },
                                        sortBy: [SortDescriptor(\.fecha, order: .reverse)])
        return (try? contexto.fetch(d)) ?? []
    }

    /// Visita de la paciente en el mismo día (calendario del teléfono). Solo la que se capturó en su ficha, o en `origen`:
    /// si la unión se deshace, cada visita se va con la suya.
    func visita(de p: Paciente, dia: Date, origen: String? = nil) throws -> Visita? {
        let cal = Calendar.current
        let inicio = cal.startOfDay(for: dia)
        guard let fin = cal.date(byAdding: .day, value: 1, to: inicio) else { return nil }
        let id = p.id
        let d = FetchDescriptor<Visita>(predicate: #Predicate { $0.pacienteId == id && $0.fecha >= inicio && $0.fecha < fin && $0.fichaOriginal == origen },
                                        sortBy: [SortDescriptor(\.fecha)])
        return try contexto.fetch(d).first
    }

    /// Estudios de la paciente, el más reciente primero.
    func historial(de p: Paciente) -> [Estudio] {
        let id = p.id
        let d = FetchDescriptor<Estudio>(predicate: #Predicate { $0.pacienteId == id },
                                         sortBy: [SortDescriptor(\.fecha, order: .reverse)])
        return (try? contexto.fetch(d)) ?? []
    }

    /// Pacientes en el teléfono (sin las fusionadas), para pasarlas a `Coincidencias.buscar`.
    func pacientes(comunidad: String? = nil) -> [Paciente] {
        let d = FetchDescriptor<Paciente>(predicate: #Predicate { $0.fusionadaEn == nil },
                                          sortBy: [SortDescriptor(\.apellidoPaterno), SortDescriptor(\.nombre)])
        let todas = (try? contexto.fetch(d)) ?? []
        guard let c = comunidad?.limpio.lowercased(), !c.isEmpty else { return todas }
        return todas.filter { $0.comunidad.lowercased() == c }
    }

    /// La cola va por `creado`: lo que se captura después sale después, aunque sea en el mismo instante o alguien atrase
    /// el reloj, también con la app cerrada.
    private static var ultimo = Date.distantPast
    private func siguiente() throws -> Date {
        var d = FetchDescriptor<EventoPendiente>(sortBy: [SortDescriptor(\.creado, order: .reverse)])
        d.fetchLimit = 1
        Self.ultimo = max(Self.ultimo, try contexto.fetch(d).first?.creado ?? .distantPast)
        Self.ultimo = max(.now, Self.ultimo.addingTimeInterval(0.001))
        return Self.ultimo
    }

    /// Los eventos salen en el orden en que vienen.
    private func guardar(_ registros: [any PersistentModel], _ eventos: [EventoPendiente]) throws {
        for e in eventos { e.login = login; e.creado = try siguiente() }
        for r in registros { contexto.insert(r) }
        for e in eventos { contexto.insert(e) }
        do {
            try contexto.save()
        } catch {
            for e in eventos { contexto.delete(e) }
            for r in registros { contexto.delete(r) }
            throw error
        }
        alCambiar?()
    }
}

extension String {
    var limpio: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    var nilSiVacio: String? { isEmpty ? nil : self }
}

/// Leer y escribir los campos editables por nombre (los mismos de la API).
extension Paciente {
    typealias Instantanea = [String: ValorCampo?]

    func valor(_ campo: String) -> ValorCampo? {
        switch campo {
        case "nombre": .texto(nombre)
        case "apellidoPaterno": .texto(apellidoPaterno)
        case "apellidoMaterno": apellidoMaterno.map(ValorCampo.texto)
        case "nacimiento": nacimiento.map(ValorCampo.texto)
        case "edad": edad.map(ValorCampo.numero)
        case "edadEn": edadEn.map(ValorCampo.texto)
        case "comunidad": .texto(comunidad)
        case "municipio": municipio.map(ValorCampo.texto)
        case "entidadNacimiento": entidadNacimiento.map(ValorCampo.texto)
        case "idExterno": idExterno.map(ValorCampo.texto)
        default: nil
        }
    }

    func poner(_ campo: String, _ v: ValorCampo?) {
        let t = v?.description
        switch campo {
        case "nombre": if let t { nombre = t }
        case "apellidoPaterno": if let t { apellidoPaterno = t }
        case "apellidoMaterno": apellidoMaterno = t
        case "nacimiento": nacimiento = t
        case "edad": if case .numero(let n)? = v { edad = n } else { edad = t.flatMap { Int($0) } }
        case "edadEn": edadEn = t
        case "comunidad": if let t { comunidad = t }
        case "municipio": municipio = t
        case "entidadNacimiento": entidadNacimiento = t
        case "idExterno": idExterno = t
        default: break
        }
    }

    var instantanea: Instantanea {
        var d: Instantanea = [:]
        for c in Repositorio.camposEditables.union(["edadEn"]) { d[c] = .some(valor(c)) }
        return d
    }

    func restaurar(_ i: Instantanea) {
        for (c, v) in i { poner(c, v) }
    }
}
