import Foundation
import Network
import Observation
import SwiftData

/// Estado de señal y envío de la cola de eventos a `POST /api/sync`.
///
/// Uso en la app:
/// ```swift
/// @State var sync = Sincronizador(contexto: modelContext)
/// try sync.repositorio.alta(nueva, firma: firma, texto: texto)
/// let r = try await sync.sincronizar()
/// ```
@MainActor
@Observable
final class Sincronizador {
    static let tamanoLote = 100
    /// El servidor acepta 2 MB por envío y una firma puede pesar 80 KB.
    static let pesoLote = 1_000_000
    /// Cuánto se guarda lo que el servidor ya confirmó.
    static let guardarConfirmados: TimeInterval = 7 * 86_400

    /// Hay red (y, en Debug, no se está simulando «sin señal»).
    var enLinea: Bool {
        #if DEBUG
        redDisponible && !simularSinSenal
        #else
        redDisponible
        #endif
    }
    /// Eventos guardados en el teléfono que el servidor aún no confirma.
    private(set) var pendientes: Int = 0
    /// No se pudo leer la cola: `pendientes` es lo último que se supo.
    private(set) var colaSinLeer = false
    private(set) var ultimaSync: Date?
    private(set) var sincronizando = false
    /// Por qué no se mandó la cola la última vez, también si se intentó sola. nil si salió bien.
    private(set) var fallaEnvio: ErrorSync?
    /// Lo que el servidor no ha aceptado. Sigue guardado; se corrige, se reintenta o se descarta en `ColaView`.
    private(set) var rechazados: [EnCola] = []
    /// Estudios que salieron de aquí, el servidor perdió al restaurarse y ya no se pueden volver a mandar. Solo los de
    /// esta cuenta, o todos si es de coordinación. Con `porRevisar`, el servidor se restauró otra vez y falta volver a
    /// preguntarle: se ven, pero no se pueden dar por vistos.
    var perdidos: [ReciboEstudio] { recibosQueFaltan.filter(meToca) }
    private var recibosQueFaltan: [ReciboEstudio] = []
    private func meToca(_ r: ReciboEstudio) -> Bool { r.falta && r.puedeVerlo(Config.login, coordina: Config.coordina) }
    /// Cuántos estudios suyos de ese día hay que volver a registrar: solo los que ya se comprobó que faltan. 0 si este no.
    func delMismoDia(que r: ReciboEstudio) -> Int {
        let comprobados = perdidos.filter { !$0.porRevisar && !$0.enConflicto }
        guard comprobados.contains(where: { $0.id == r.id }) else { return 0 }
        return comprobados.count { $0.pacienteId == r.pacienteId && Dia.texto($0.fecha) == Dia.texto(r.fecha) }
    }
    /// Sube cada vez que cambia la cola, para que las pantallas la vuelvan a leer.
    private(set) var cambiosCola = 0
    /// Por qué no se pudieron bajar las uniones y separaciones. nil si salió bien.
    private(set) var fallaDecisiones: String?
    /// Algo que decidió el servidor y conviene decir (una unión deshecha, un respaldo restaurado).
    var aviso: String?
    /// Pares sobre los que ya hay decisión: dejan de proponerse.
    private(set) var paresDecididos: Set<Set<String>> = []
    /// La última que se bajó; neutra si nunca se ha podido.
    private(set) var organizacion = Organizacion.neutra {
        didSet { CampoPaciente.idExterno = organizacion.etiquetas.idExterno }
    }
    private(set) var logo: Data?
    /// Lo que pasó con lo último que se mandó, a mano o solo.
    private(set) var ultimoResultado: ResultadoSync?
    /// Hay registros que ya se intentaron mandar y siguen en el teléfono.
    var colaAtorada: Bool { pendientes > 0 && (fallaEnvio != nil || !rechazados.isEmpty) }
    /// El servidor contestó que la sesión ya no vale: no se ven expedientes hasta volver a entrar. La cola se conserva.
    private(set) var necesitaEntrar = false
    /// De quién es lo que falta mandar, si no es del servidor de ahora. Mientras, no sale ni entra nada.
    private(set) var servidorAjeno: String?

    #if DEBUG
    /// Para la demo: corta la «señal» sin tocar el modo avión del teléfono.
    var simularSinSenal = false {
        didSet { if oldValue && !simularSinSenal { senalVolvio() } }
    }
    #endif
    /// Si es true, al volver la señal se sincroniza solo.
    var sincronizarAlVolver = true
    /// Si es true, al volver la señal se bajan solas las jornadas programadas.
    var prepararAlVolver = true

    /// Jornadas que coordinación programó (la última lista que bajó el teléfono), por fecha.
    private(set) var jornadas: [JornadaDTO] = []
    /// Por id de jornada: cuándo se bajaron sus pacientes y cuántas.
    private(set) var preparacion: [String: PreparacionJornada] = [:]
    private(set) var preparandoProximas = false
    /// Último error al bajar las jornadas programadas. nil si salió bien.
    private(set) var errorJornadas: String?
    /// Las de hoy en adelante. Vacío también si la API no tiene `/jornadas`.
    var proximasJornadas: [JornadaDTO] {
        let hoy = Calendar.current.startOfDay(for: .now)
        return jornadas.filter { ($0.dia ?? hoy) >= hoy }
    }
    /// El que usa la app en primer plano; la tarea en segundo plano lo reutiliza si existe.
    static weak var principal: Sincronizador?
    static let llaveJornadas = "jornadas_programadas"
    @ObservationIgnored private var persistirJornadas = true

    /// Con el aviso de sesión vencida puesto, venga de donde venga la petición.
    var api: ClienteAPI {
        get {
            var c = cliente
            c.alVencer = { [weak self] in self?.sesionYaNoVale($0) }
            return c
        }
        set { cliente = newValue }
    }
    private var cliente: ClienteAPI
    let contexto: ModelContext
    var autor: String
    var uniones: Uniones { Uniones(contexto: contexto) }
    /// Fichas que el servidor dijo que ya se unieron a otra (`redirigidoA`), por aplicar junto con las decisiones.
    @ObservationIgnored private var redirigidas: [String: String] = [:]

    /// Orden en que se pidieron las bajadas y se confirmó lo mandado. Una respuesta pedida antes de lo último que se
    /// supo de una ficha ya no la toca.
    @ObservationIgnored private var reloj = 0
    @ObservationIgnored private var escrita: [String: Int] = [:]
    @ObservationIgnored private var cambioDeBase = 0
    private func marcar() -> Int { reloj += 1; return reloj }

    private var redDisponible = true
    @ObservationIgnored private let monitor: NWPathMonitor?

    init(contexto: ModelContext, api: ClienteAPI = ClienteAPI(), autor: String = Config.dispositivo, vigilarRed: Bool = true) {
        self.contexto = contexto
        self.cliente = api
        self.autor = autor
        self.monitor = vigilarRed ? NWPathMonitor() : nil
        actualizarPendientes()
        cargarJornadas()
        reconocerServidor()
        cargarOrganizacion()
        cargarPares()
        completarLoDeAntes()
        monitor?.pathUpdateHandler = { [weak self] path in
            let hay = path.status == .satisfied
            Task { @MainActor in self?.cambioDeRed(hay) }
        }
        monitor?.start(queue: DispatchQueue(label: Config.identificador + ".red"))
    }

    deinit { monitor?.cancel() }

    /// Repositorio que avisa al Sincronizador en cada escritura (para que `pendientes` se mueva solo).
    var repositorio: Repositorio {
        Repositorio(contexto: contexto, autor: Config.autor, login: Config.login, alCambiar: { [weak self] in self?.actualizarPendientes() },
                    formulario: organizacion.formulario)
    }

    /// Sin decir cuál fue el resultado: el teléfono lo puede tener enfermería.
    static func porConfirmar(_ n: Int) -> String {
        n == 1 ? "El resultado de 1 papanicolaou quedó por confirmar. Patología lo tiene que leer antes de avisarle a la paciente."
               : "Los resultados de \(n) papanicolaous quedaron por confirmar. Patología los tiene que leer antes de avisarles a las pacientes."
    }

    static let sinLeerCola = "No se pudo leer lo que falta mandar."

    func actualizarPendientes() {
        // Si el archivo no se puede leer, `fetchCount` no lanza: contesta `NSNotFound`.
        let n = (try? contexto.fetchCount(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.confirmadoEn == nil }))) ?? NSNotFound
        colaSinLeer = n == NSNotFound
        cambiosCola += 1
        guard !colaSinLeer else { return }
        pendientes = n
        rechazados = repositorioDeLectura.cola(soloRechazados: true)
        recibosQueFaltan = (try? contexto.fetch(FetchDescriptor<ReciboEstudio>(predicate: #Predicate { $0.falta }, sortBy: [SortDescriptor(\.fecha)]))) ?? recibosQueFaltan
    }

    /// Sin `alCambiar`: leer la cola no la cambia.
    private var repositorioDeLectura: Repositorio { Repositorio(contexto: contexto, autor: autor, login: Config.login) }

    // MARK: - Sincronizar

    /// Manda la cola y luego baja las uniones y separaciones. Si se corta a la mitad, lo no confirmado se queda para
    /// el siguiente intento, y la llave de cada evento evita que el servidor lo aplique dos veces.
    /// Lanza solo si la cola no se pudo mandar; lo que falle al bajar queda en `fallaDecisiones`.
    @discardableResult
    func sincronizar() async throws -> ResultadoSync {
        if let s = servidorAjeno { fallaEnvio = .otroServidor(s); throw ErrorSync.otroServidor(s) }
        guard enLinea else { throw ErrorSync.sinSenal }
        guard !sincronizando else { throw ErrorSync.enCurso }
        sincronizando = true
        defer { sincronizando = false; actualizarPendientes() }

        var total = ResultadoSync()
        defer { if total.confirmados > 0 { ultimoResultado = total } }
        // Si el servidor se restauró de un respaldo, lo confirmado vuelve a la cola y se manda otra vez.
        for vuelta in 1...3 {
            do {
                try await mandarCola(&total)
            } catch ErrorSync.otraEpoca where vuelta < 3 {
                continue
            } catch {
                let falla = error as? ErrorSync ?? .telefono(error.localizedDescription)
                fallaEnvio = falla
                throw falla
            }
            ultimaSync = .now
            fallaEnvio = nil
            if total.porConfirmar > 0 { aviso = Self.porConfirmar(total.porConfirmar) }
            do {
                let cambioLaBase = try await bajarDecisiones()
                fallaDecisiones = nil
                if !cambioLaBase { break }
            } catch {
                fallaDecisiones = error.localizedDescription
                break
            }
        }
        await revisarRecibos()
        await rebajar()
        await revisarFichas()
        return total
    }

    /// Cuántos registros lleva el siguiente envío. Se recuerda entre sincronizaciones: baja si uno no cabe o tarda de más,
    /// y crece cuando pasa.
    @ObservationIgnored private var tamano = Sincronizador.tamanoLote

    /// Del más viejo al más nuevo. Lo rechazado se queda en la cola y no detiene a lo demás.
    private func mandarCola(_ total: inout ResultadoSync) async throws {
        var esperan: Set<String> = []   // rechazados en esta vuelta, por reintentar si algo más avanza
        var avance = false
        while true {
            let lote = try siguienteLote(sin: Array(esperan), hasta: tamano)
            if lote.isEmpty {
                // Un estudio pudo ir antes que el alta de su paciente: si algo se aplicó, vale la pena otra pasada.
                guard avance, !esperan.isEmpty else { return }
                esperan = []; avance = false
                continue
            }
            do {
                let r = try await mandar(lote)
                esperan.formUnion(r.rechazados)
                if r.resultado.confirmados > 0 { avance = true }
                total.aplicados += r.resultado.aplicados
                total.repetidos += r.resultado.repetidos
                total.conflictos += r.resultado.conflictos
                total.porConfirmar += r.resultado.porConfirmar
                total.posiblesDuplicados += r.resultado.posiblesDuplicados
                tamano = min(Self.tamanoLote, tamano * 2)
            } catch ErrorSync.rechazado(let codigo, _) where codigo == 400 || codigo == 413 {
                // No aceptó el envío completo, así que no guardó nada: se parte hasta dar con el registro que lo provoca.
                try marcar(lote, enviado: false)
                if lote.count > 1 { tamano = max(1, lote.count / 2); continue }
                try rechazar(lote[0].llave, codigo == 413 ? .pesaDeMas : .peticionRechazada, reintentable: codigo == 400)
                esperan.insert(lote[0].llave)
                tamano = Self.tamanoLote
            } catch ErrorSync.tardo {
                // Repetirlo igual tardaría lo mismo. No se insiste ahora: el servidor puede seguir con este.
                tamano = max(1, lote.count / 2)
                throw ErrorSync.tardo
            }
        }
    }

    // MARK: - Preparar jornada

    /// Baja las pacientes de la comunidad (con sus estudios y visitas) a SwiftData. No duplica: si ya existen, las actualiza.
    /// Devuelve cuántas pacientes trajo el servidor.
    @discardableResult
    func prepararJornada(comunidad: String) async throws -> Int {
        guard enLinea else { throw ErrorSync.sinSenal }
        if let s = servidorAjeno { throw ErrorSync.otroServidor(s) }
        // Sin saber de qué base es lo que se baja, después no se nota que la restauraron.
        if try estado().epoca == nil { _ = try await bajarDecisiones() }
        return try await bajar(comunidad: comunidad)
    }

    private func bajar(comunidad: String) async throws -> Int {
        let sesion = api.token(), clave = Self.clave(comunidad)
        // Sin comunidad el servidor manda todo el padrón.
        guard !clave.isEmpty else { throw Repositorio.Falla.faltaComunidad }
        let previa = try estado().comunidades[clave], pedida = marcar()
        let r = try await api.pacientes(comunidad: comunidad, etag: previa?.etag)
        // Alguien salió mientras bajaba: ya no se guarda.
        guard api.token() == sesion else { throw ErrorSync.sesionVencida }
        // Es de la base de antes del respaldo.
        guard pedida > cambioDeBase else { return try await bajar(comunidad: comunidad) }
        guard let lista = r.lista else { return previa?.pacientes ?? 0 }   // 304: nada cambió
        try importar(lista, de: comunidad, etag: r.etag, pedida: pedida)
        return lista.count
    }

    /// Vuelve a bajar las comunidades sin `ETag`: por otra base, un conflicto o algo descartado, lo que muestra el
    /// teléfono ya no es lo del servidor. Si falla, siguen sin `ETag` y se intenta en la siguiente.
    private func rebajar() async {
        do {
            for b in try estado().comunidades.values.sorted(by: { $0.nombre < $1.nombre }) where b.etag == nil {
                _ = try await bajar(comunidad: b.nombre)
            }
        } catch {
            fallaDecisiones = error.localizedDescription
        }
    }

    /// Como compara el servidor las comunidades: sin acentos, mayúsculas ni espacios de más.
    static func clave(_ comunidad: String) -> String {
        comunidad.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "es_MX"))
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    // MARK: - Jornadas programadas

    /// Pide a la API las jornadas de los próximos `dias` y baja las pacientes de cada comunidad
    /// (una sola vez por comunidad). Guarda la lista y cuándo se preparó cada una en UserDefaults.
    /// No lanza: sin señal no hace nada; si la API no tiene `/jornadas` (404) deja la lista vacía.
    /// Devuelve true si todas quedaron listas.
    @discardableResult
    func prepararProximas(dias: Int = 30) async -> Bool {
        guard enLinea, servidorAjeno == nil, !preparandoProximas else { return false }
        preparandoProximas = true
        defer { preparandoProximas = false }
        let lista: [JornadaDTO]
        do {
            lista = try await api.jornadas(dias: dias)
        } catch ErrorSync.rechazado(404, _) {
            jornadas = []; preparacion = [:]; errorJornadas = nil
            guardarJornadas()
            return false
        } catch {
            errorJornadas = error.localizedDescription
            return false
        }
        jornadas = lista.sorted { ($0.fecha, $0.comunidad) < ($1.fecha, $1.comunidad) }
        let ids = Set(lista.map(\.id))
        preparacion = preparacion.filter { ids.contains($0.key) }
        guardarJornadas()

        var porComunidad: [String: Int] = [:]
        var fallo: Error?
        for j in jornadas {
            if Task.isCancelled { break }
            do {
                let llave = j.comunidad.trimmingCharacters(in: .whitespaces).lowercased()
                let n: Int
                if let ya = porComunidad[llave] { n = ya } else {
                    n = try await bajar(comunidad: j.comunidad)
                    porComunidad[llave] = n
                }
                preparacion[j.id] = PreparacionJornada(en: .now, pacientes: n)
                guardarJornadas()
            } catch {
                fallo = error
            }
        }
        errorJornadas = fallo?.localizedDescription
        return fallo == nil && !Task.isCancelled
    }

    /// Lee la lista guardada (sirve sin señal: la brigada ve a dónde va aunque no haya red).
    func cargarJornadas() {
        guard let datos = UserDefaults.standard.data(forKey: Self.llaveJornadas),
              let g = try? JSONDecoder().decode(JornadasGuardadas.self, from: datos) else { return }
        jornadas = g.lista
        preparacion = g.preparacion
    }

    private func guardarJornadas() {
        guard persistirJornadas,
              let datos = try? JSONEncoder().encode(JornadasGuardadas(lista: jornadas, preparacion: preparacion)) else { return }
        UserDefaults.standard.set(datos, forKey: Self.llaveJornadas)
    }

    private struct JornadasGuardadas: Codable {
        var lista: [JornadaDTO]
        var preparacion: [String: PreparacionJornada]
    }

    #if DEBUG
    /// Modo captura: pone jornadas ficticias sin tocar lo guardado en el teléfono.
    func usarJornadasDemo(_ lista: [JornadaDTO], preparacion: [String: PreparacionJornada]) {
        persistirJornadas = false
        prepararAlVolver = false
        jornadas = lista
        self.preparacion = preparacion
    }
    #endif

    /// Mete al teléfono las pacientes del servidor. Público para poder probarlo sin red. Nunca borra: que el servidor
    /// no mande una ficha puede ser un respaldo viejo, y aquí podría estar la única copia.
    func importar(_ lista: [PacienteDTO], de comunidad: String? = nil, etag: String? = nil, pedida: Int? = nil) throws {
        try todoONada {
            let completa = try meter(lista, pedida: pedida ?? marcar())
            if let comunidad {
                // Si a alguna no se le tocaron los datos porque tiene correcciones por mandar, sin ETag:
                // un «nada cambió» la dejaría así para siempre.
                try estado().comunidades[Self.clave(comunidad)] = Bajada(nombre: comunidad, etag: completa ? etag : nil, pacientes: lista.count)
            }
        }
    }

    /// Sin guardar. Devuelve false si a alguna le respetó sus correcciones por mandar o algo más nuevo.
    private func meter(_ todas: [PacienteDTO], pedida: Int) throws -> Bool {
        let lista = todas.filter { escrita[$0.id, default: 0] <= pedida }
        let ids = lista.map(\.id)
        let existentes = try contexto.fetch(FetchDescriptor<Paciente>(predicate: #Predicate { ids.contains($0.id) }))
        var porId = Dictionary(existentes.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })

        let estudiosDTO = lista.flatMap { $0.estudios ?? [] }
        let idsEstudio = estudiosDTO.map(\.id)
        let estudiosLocales = try contexto.fetch(FetchDescriptor<Estudio>(predicate: #Predicate { idsEstudio.contains($0.id) }))
        var estudioPorId = Dictionary(estudiosLocales.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })

        let visitasDTO = lista.flatMap { $0.visitas ?? [] }
        let idsVisita = visitasDTO.map(\.id)
        let visitasLocales = try contexto.fetch(FetchDescriptor<Visita>(predicate: #Predicate { idsVisita.contains($0.id) }))
        var visitaPorId = Dictionary(visitasLocales.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })

        // Lo que está en la cola todavía lleva su resultado; lo demás, solo si el servidor lo mandó.
        let porMandar = Set(try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.tipo == "estudio" && $0.confirmadoEn == nil }))
            .compactMap { $0.dto?.estudio?.id })

        // Pacientes con correcciones sin mandar: sus datos y su versión locales se respetan hasta sincronizar.
        let conCambios = Set(try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.tipo == "actualizacion" && $0.confirmadoEn == nil }))
            .compactMap { $0.dto?.pacienteId })

        for d in lista {
            let p: Paciente
            if let ya = porId[d.id] {
                p = ya
            } else {
                p = Paciente(id: d.id, nombre: d.nombre, apellidoPaterno: d.apellidoPaterno, comunidad: d.comunidad,
                             consentimientoFirmado: Firmas.leer(d.id), creadaPor: d.creadaPor)
                p.fusionadaEn = d.fusionadaEn
                contexto.insert(p)
                porId[d.id] = p
            }
            // Lo que manda el servidor gana; la firma (solo en el teléfono) no se toca.
            escrita[d.id] = pedida
            p.porRevisar = false; p.noEsta = false
            p.folio = d.folio
            if let hay = d.firmaGuardada { p.firmaGuardada = hay }
            if !conCambios.contains(d.id) {
                p.nombre = d.nombre
                p.apellidoPaterno = d.apellidoPaterno
                p.apellidoMaterno = d.apellidoMaterno
                p.nacimiento = d.nacimiento
                p.edad = d.edad
                p.edadEn = d.edad == nil ? nil : d.edadEn
                p.comunidad = d.comunidad
                p.municipio = d.municipio
                p.entidadNacimiento = d.entidadNacimiento
                p.idExterno = d.idExterno
                p.version = d.version ?? 1
                p.sinAceptar = nil
            }
            p.creadaPor = d.creadaPor
            // Si no se puede leer queda la que ya se sabía, o ninguna. Nunca la de hoy.
            if let f = Fechas.leer(d.consentimiento) { p.consentimiento = f }
            if let f = Fechas.leer(d.creada) { p.creada = f }

            // Una lista pedida antes de una unión puede traer lo que en el teléfono ya pasó a la otra ficha.
            let viva = p.fusionadaEn == nil ? nil : try uniones.viva(de: d.id)?.id

            for e in d.estudios ?? [] {
                let resultado = e.resultado.map { Resultado(rawValue: $0) ?? .pendiente }
                let fecha = Fechas.leer(e.fecha)
                let conducta = e.conducta.flatMap(Conducta.init(rawValue:))
                let etapa = e.etapa.flatMap(Etapa.init(rawValue:))
                if let ya = estudioPorId[e.id] {
                    ya.pacienteId = viva ?? e.pacienteId; ya.tipoRaw = e.tipo
                    ya.fecha = fecha ?? ya.fecha; ya.registradoPor = e.registradoPor; ya.visitaId = e.visitaId
                    // Sin resultado, el servidor recortó lo clínico. A enfermería tampoco se le queda lo que hubiera.
                    if resultado == nil, Config.sinResultados, !porMandar.contains(e.id) { ya.quitarLoClinico() }
                    if let resultado {
                        ya.resultado = resultado; ya.nota = e.nota == sinDescifrar ? ya.nota ?? e.nota : e.nota; ya.clasificacion = e.clasificacion; ya.conducta = conducta
                    }
                    // Etapa: la del servidor gana si viene (el patólogo la mueve en el panel); si no, se queda la local.
                    if let etapa { ya.etapa = etapa }
                    if let original = e.fichaOriginal { ya.fichaOriginal = original }
                    if let por = e.interpretadoPor { ya.interpretadoPor = por }
                    if let en = Fechas.leer(e.interpretadoEn) { ya.interpretadoEn = en }
                } else {
                    let nuevo = Estudio(id: e.id, pacienteId: viva ?? e.pacienteId, tipo: .exploracion, fecha: fecha ?? Fechas.sinLeer,
                                        resultado: resultado ?? .pendiente, nota: e.nota, registradoPor: e.registradoPor,
                                        visitaId: e.visitaId, clasificacion: e.clasificacion, conducta: conducta,
                                        etapa: etapa, interpretadoPor: e.interpretadoPor,
                                        interpretadoEn: Fechas.leer(e.interpretadoEn))
                    nuevo.tipoRaw = e.tipo
                    nuevo.fichaOriginal = e.fichaOriginal ?? (viva == nil ? nil : d.id)
                    contexto.insert(nuevo)
                    estudioPorId[e.id] = nuevo
                }
            }

            for v in d.visitas ?? [] {
                let fecha = Fechas.leer(v.fecha)
                if let ya = visitaPorId[v.id] {
                    ya.pacienteId = viva ?? v.pacienteId; ya.fecha = fecha ?? ya.fecha; ya.comunidad = v.comunidad
                    ya.motivo = v.motivo; ya.registradaPor = v.registradaPor; ya.porRevisar = false
                    if let estado = v.estado { ya.estado = estado }
                    if let jornada = v.jornada { ya.jornada = jornada }
                    if let original = v.fichaOriginal { ya.fichaOriginal = original }
                } else {
                    let nueva = Visita(id: v.id, pacienteId: viva ?? v.pacienteId, fecha: fecha ?? Fechas.sinLeer, comunidad: v.comunidad,
                                       motivo: v.motivo, registradaPor: v.registradaPor, estado: v.estado, jornada: v.jornada)
                    nueva.fichaOriginal = v.fichaOriginal ?? (viva == nil ? nil : d.id)
                    contexto.insert(nueva)
                    visitaPorId[v.id] = nueva
                }
            }
        }
        try completarFolios()
        return conCambios.isDisjoint(with: ids) && lista.count == todas.count
    }

    /// Los recibos de antes no guardaban el folio: se toma de la ficha si está en el teléfono. No guarda.
    private func completarFolios() throws {
        for r in try contexto.fetch(FetchDescriptor<ReciboEstudio>(predicate: #Predicate { $0.folio == nil })) { r.folio = try uniones.ficha(r.pacienteId)?.folio }
    }

    // MARK: - Internos

    private func cambioDeRed(_ hay: Bool) {
        let antes = redDisponible
        redDisponible = hay
        if !antes && enLinea { senalVolvio() }
    }

    private func senalVolvio() {
        Task { await ponerAlDia() }
    }

    /// Al abrir la app y al volver la señal: manda la cola y luego baja las jornadas (en ese orden, para que
    /// la bajada ya traiga lo recién mandado). No lanza: lo que falle queda en `fallaEnvio` y `errorJornadas`.
    func ponerAlDia() async {
        actualizarPendientes()
        guard enLinea else { return }
        await bajarOrganizacion()
        guard api.token() != nil else { return }
        if sincronizarAlVolver { _ = try? await sincronizar() }
        if prepararAlVolver { await prepararProximas() }
    }

    /// Lo que falta mandar y no espera a que alguien lo corrija, primero lo que ya se había confirmado: hasta `limite`
    /// registros o `pesoLote` bytes.
    private func siguienteLote(sin saltar: [String], hasta limite: Int) throws -> [EventoDTO] {
        let saltar = try saltar + correccionesEnEspera()
        while true {
            var d = FetchDescriptor<EventoPendiente>(
                predicate: #Predicate { $0.confirmadoEn == nil && ($0.motivo == nil || $0.reintentable) && !saltar.contains($0.llave) },
                sortBy: [SortDescriptor(\.turno), SortDescriptor(\.creado)])
            d.fetchLimit = limite
            var lote: [EventoDTO] = [], peso = 0, ilegibles = false
            for ev in try contexto.fetch(d) {
                guard let dto = ev.dto else { ev.motivo = MotivoRechazo.ilegible.rawValue; ev.reintentable = false; ilegibles = true; continue }
                peso += ev.payload.count
                if !lote.isEmpty, peso > Self.pesoLote { break }
                lote.append(dto)
            }
            if ilegibles { try guardar() }
            if !lote.isEmpty || !ilegibles { return lote }
        }
    }

    /// De cada paciente sale una corrección a la vez, en orden: la siguiente parte de la versión que deja la anterior.
    /// Hay varias si las hicieron personas distintas o si las dejó la versión anterior de la app.
    private func correccionesEnEspera() throws -> [String] {
        var conUna: Set<String> = [], esperan: [String] = []
        for ev in try correccionesPorMandar() where ev.motivo == nil || ev.reintentable {
            guard let id = ev.dto?.pacienteId else { continue }
            if !conUna.insert(id).inserted { esperan.append(ev.llave) }
        }
        return esperan
    }

    private func correccionesPorMandar() throws -> [EventoPendiente] {
        try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.tipo == "actualizacion" && $0.confirmadoEn == nil },
                                                            sortBy: [SortDescriptor(\.turno), SortDescriptor(\.creado)]))
    }

    /// Manda un lote y apunta lo que el servidor contestó de cada evento. Si lanza, la cola queda igual.
    private func mandar(_ eventos: [EventoDTO]) async throws -> (resultado: ResultadoSync, rechazados: [String]) {
        // Antes de que salga: si la respuesta se pierde, o alguien corrige mientras tanto, ya no se puede cambiar.
        try marcar(eventos, enviado: true)
        let sesion = api.token()
        let r: RespuestaSync
        do {
            r = try await api.sincronizar(PeticionSync(dispositivo: autor, epoca: try estado().epoca, eventos: eventos))
        } catch ErrorSync.otraEpoca(let nueva) {
            guard api.token() == sesion else { throw ErrorSync.sesionVencida }
            try todoONada { _ = try cambiarEpoca(a: nueva) }
            throw ErrorSync.otraEpoca(nueva)
        }
        // Entró otra persona mientras se mandaba: se vuelve a mandar, y el servidor contesta «repetido».
        guard api.token() == sesion else { throw ErrorSync.sesionVencida }
        guard r.cuadra(con: eventos.map(\.llave)) else { throw ErrorSync.respuestaIncompleta }

        // De aquí a `guardar` no hay esperas: queda apuntado todo el lote, o nada.
        return try todoONada { try apuntar(r, a: eventos) }
    }

    /// Hace los cambios y guarda. Si algo falla, tampoco queda nada en lo que solo está en memoria.
    private func todoONada<T>(_ cambios: () throws -> T) throws -> T {
        let antes = (aviso, paresDecididos, redirigidas, escrita, cambioDeBase)
        do {
            let r = try cambios()
            try contexto.save()
            return r
        } catch {
            contexto.rollback()
            (aviso, paresDecididos, redirigidas, escrita, cambioDeBase) = antes
            throw error
        }
    }

    private func marcar(_ eventos: [EventoDTO], enviado: Bool) throws {
        let llaves = eventos.map(\.llave)
        for ev in try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { llaves.contains($0.llave) })) { ev.enviado = enviado }
        try guardar()
    }

    private func apuntar(_ r: RespuestaSync, a eventos: [EventoDTO]) throws -> (resultado: ResultadoSync, rechazados: [String]) {
        let llaves = eventos.map(\.llave)
        try cambiarEpoca(a: r.epoca)
        let enCola = Dictionary(try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { llaves.contains($0.llave) }))
            .map { ($0.llave, $0) }, uniquingKeysWith: { a, _ in a })
        var suma = ResultadoSync(posiblesDuplicados: r.posiblesDuplicados ?? []), rechazados: [String] = []
        for (dto, x) in zip(eventos, r.resultados) {
            if let a = x.redirigidoA, let de = dto.pacienteId, a != de { redirigidas[de] = a }
            let ev = enCola[dto.llave]
            if x.estado == .rechazado {
                ev?.motivo = x.motivo
                ev?.reintentable = x.reintentable ?? false
                // Con un error interno no se sabe si alcanzó a guardarlo.
                ev?.enviado = x.motivo == "error-interno"
                rechazados.append(dto.llave)
                if ev?.reintentable == false, let a = dto.actualizacion { try noSeAplico(a) }
                continue
            }
            ev?.confirmadoEn = .now
            if let id = dto.pacienteId {
                escrita[id] = marcar()
                if let p = try uniones.ficha(id) { p.porRevisar = false; p.noEsta = false }
            }
            if dto.consentimiento != nil, x.estado != .conflicto { try dto.pacienteId.flatMap(uniones.ficha)?.firmaGuardada = true }
            ev?.motivo = nil
            if x.porConfirmar == true { suma.porConfirmar += 1 }
            switch x.estado {
            case .aplicado: suma.aplicados += 1
            case .repetido: suma.repetidos += 1
            default:
                suma.conflictos += 1
                // El teléfono muestra lo propuesto; en el servidor sigue lo de antes.
                if let ev, let p = try dto.actualizacion.flatMap({ try uniones.ficha($0.pacienteId) }) { try repositorioDeLectura.regresar(ev, en: p) }
                try olvidarBajadas(y: dto.pacienteId.flatMap(uniones.ficha)?.comunidad)
            }
            if let a = dto.actualizacion {
                if x.estado == .conflicto { try noSeAplico(a) } else {
                    try avanzarVersion(a, desde: ev?.creado ?? .distantPast)
                    if let ev { try yaVale(a, desde: ev.creado) }
                }
            }
            ev?.antes = nil
            if let e = dto.estudio, let ev, Config.sinResultados { try olvidarLoClinico(de: e, ev, enConflicto: x.estado == .conflicto) }
        }
        return (suma, rechazados)
    }

    /// Enfermería subió un estudio que capturó alguien más: ya llegó, así que aquí no se queda lo que no puede ver.
    private func olvidarLoClinico(de e: EstudioDTO, _ ev: EventoPendiente, enConflicto: Bool) throws {
        let id = e.id
        for local in try contexto.fetch(FetchDescriptor<Estudio>(predicate: #Predicate { $0.id == id })) { local.quitarLoClinico() }
        let trae = e.nota != nil || e.clasificacion != nil || e.conducta != nil || (e.resultado ?? "pendiente") != "pendiente"
        guard ev.original != nil || (trae && !repositorioDeLectura.esMio(ev, autor: e.registradoPor)) else { return }
        contexto.insert(ReciboEstudio(id: e.id, pacienteId: e.pacienteId, folio: try uniones.ficha(e.pacienteId)?.folio, fecha: Fechas.leer(e.fecha) ?? ev.creado,
                                      capturo: ev.login, subio: Config.login, enConflicto: enConflicto))
        contexto.delete(ev)
    }

    /// El servidor aplicó esta corrección: la ficha subió al menos una versión. Si mientras tanto capturaron otra sobre
    /// la misma base, parte de esta. Si alguien más la cambió, la siguiente chocará en vez de pisarlo.
    private func avanzarVersion(_ a: ActualizacionDTO, desde: Date) throws {
        if let p = try uniones.ficha(a.pacienteId) { p.version = max(p.version, a.versionBase + 1) }
        // Una más vieja que no se aceptó no avanza: al reintentarla quedaría encima de esta.
        for ev in try correccionesPorMandar() where ev.creado >= desde && !ev.enviado {
            guard var otra = ev.dto?.actualizacion, otra.pacienteId == a.pacienteId, otra.versionBase == a.versionBase else { continue }
            otra.versionBase += 1
            try cambiar(ev, a: otra)
        }
    }

    /// Lo que el servidor ya aceptó no se deshace al descartar una corrección más vieja.
    private func yaVale(_ a: ActualizacionDTO, desde: Date) throws {
        for ev in try correccionesPorMandar() where ev.creado < desde && ev.antes != nil && ev.dto?.pacienteId == a.pacienteId {
            ev.antes = try JSONEncoder().encode(ev.valoresAntes.filter { a.campos[$0.key] == nil })
        }
    }

    /// El servidor no aplicó esta corrección. La versión anterior de la app subía la versión al capturar, así que las
    /// que siguen podrían coincidir por casualidad con el cambio de alguien más y pisarlo: parten de la misma que esta.
    private func noSeAplico(_ a: ActualizacionDTO) throws {
        if let p = try uniones.ficha(a.pacienteId) { p.version = min(p.version, a.versionBase) }
        for ev in try correccionesPorMandar() where !ev.enviado {
            guard var otra = ev.dto?.actualizacion, otra.pacienteId == a.pacienteId, otra.versionBase > a.versionBase else { continue }
            otra.versionBase = a.versionBase
            try cambiar(ev, a: otra)
        }
    }

    private func cambiar(_ ev: EventoPendiente, a otra: ActualizacionDTO) throws {
        ev.payload = try JSONEncoder().encode(otra)
        ev.llave = UUID().uuidString
    }

    private func rechazar(_ llave: String, _ motivo: MotivoRechazo, reintentable: Bool) throws {
        for ev in try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.llave == llave })) {
            ev.motivo = motivo.rawValue; ev.reintentable = reintentable
        }
        try guardar()
    }

    // MARK: - Lo que el teléfono sabe del servidor

    private func estado() throws -> EstadoSync {
        if let e = try contexto.fetch(FetchDescriptor<EstadoSync>()).first { return e }
        let e = EstadoSync()
        contexto.insert(e)
        return e
    }

    private func guardar() throws {
        do { try contexto.save() } catch { contexto.rollback(); throw error }
    }

    /// Las listas se vuelven a pedir completas (`rebajar`), también la de `comunidad` aunque nunca se haya bajado.
    private func olvidarBajadas(y comunidad: String? = nil) throws {
        let e = try estado()
        var todas = e.comunidades.mapValues { Bajada(nombre: $0.nombre, etag: nil, pacientes: $0.pacientes) }
        if let comunidad, todas[Self.clave(comunidad)] == nil { todas[Self.clave(comunidad)] = Bajada(nombre: comunidad, etag: nil, pacientes: 0) }
        e.comunidades = todas
    }

    /// Otra época es otra base: el servidor se restauró de un respaldo que no tiene lo último. Lo confirmado en los
    /// últimos 7 días vuelve a la cola y todo se baja de nuevo. No guarda. Devuelve true si cambió.
    @discardableResult
    private func cambiarEpoca(a epoca: String) throws -> Bool {
        let e = try estado()
        guard e.epoca != epoca else { return false }
        let habia = e.epoca != nil
        if habia {
            try olvidarBajadas()
            try uniones.soltarTodas()
            for ev in try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.confirmadoEn != nil })) { ev.confirmadoEn = nil; ev.turno = 0 }
            for r in try contexto.fetch(FetchDescriptor<ReciboEstudio>()) { r.porRevisar = true }
            for p in try contexto.fetch(FetchDescriptor<Paciente>()) { p.porRevisar = true; p.noEsta = false }
            let mias = Set(try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.tipo == "visita" })).compactMap { $0.dto?.visita?.id })
            for v in try contexto.fetch(FetchDescriptor<Visita>()) { v.porRevisar = !mias.contains(v.id) }
            e.cursor = nil; e.pares = nil
        }
        // Al final: si algo de arriba falla, la siguiente vez se ve otra vez que la época es otra y se repite todo.
        e.epoca = epoca
        guard habia else { return false }
        cambioDeBase = marcar()
        redirigidas = [:]; paresDecididos = []
        aviso = "El servidor se recuperó de un respaldo. El teléfono vuelve a mandar lo de los últimos 7 días para que no falte nada."
        return true
    }

    /// Aplica las uniones y separaciones desde el último cursor, página por página. Devuelve true si resultó ser otra
    /// base: la cola volvió a tener registros y hay que mandarlos antes de seguir.
    private func bajarDecisiones() async throws -> Bool {
        let sesion = api.token()
        while true {
            // Con cursor y sin pares viene de la versión anterior, que no los apuntaba: se piden otra vez todas.
            let sabe = try estado(), cursor = sabe.pares == nil ? nil : sabe.cursor
            let r: RespuestaDecisiones
            do {
                r = try await api.decisiones(desde: cursor)
            } catch ErrorSync.rechazado(400, let cuerpo) where cursor != nil && cuerpo.contains("\"reiniciar\"") {
                // El cursor es de otra lista. Volver a aplicar todas desde el principio no cambia nada.
                try estado().cursor = nil
                try guardar()
                continue
            }
            guard !r.epoca.isEmpty else { throw ErrorSync.respuestaIncompleta }
            guard api.token() == sesion else { throw ErrorSync.sesionVencida }
            if try todoONada({ try cambiarEpoca(a: r.epoca) }) { return true }

            let tipos = r.decisiones.compactMap { RespuestaDecisiones.Tipo(rawValue: $0.tipo) }
            guard tipos.count == r.decisiones.count else { throw ErrorSync.decisionNueva }

            let pares = r.decisiones.filter { $0.tipo == RespuestaDecisiones.Tipo.unir.rawValue }.map { (a: $0.a, b: $0.b) } + redirigidas.map { (a: $0.value, b: $0.key) }
            let pedida = marcar()
            let faltan = try await pedirLasQueFaltan(pares)
            guard api.token() == sesion else { throw ErrorSync.sesionVencida }

            // De aquí a `guardar` no hay esperas: entra la página entera con su cursor, o nada.
            try todoONada {
                var decididos = paresDecididos
                _ = try meter(faltan, pedida: pedida)
                // Antes que las decisiones, que son más nuevas y pueden haberla deshecho.
                for (b, a) in redirigidas where try uniones.ficha(b)?.fusionadaEn == nil { try uniones.unir(b, en: a) }
                for (d, tipo) in zip(r.decisiones, tipos) {
                    decididos.insert([d.a, d.b])
                    switch tipo {
                    case .unir: try uniones.unir(d.b, en: d.a)
                    case .separar:
                        if try uniones.separar(d.a, d.b) { aviso = "Coordinación separó dos fichas que en este teléfono estaban unidas." }
                    }
                }
                if let nuevo = r.cursor, !nuevo.isEmpty { try estado().cursor = nuevo }
                if decididos != paresDecididos { try estado().pares = try JSONEncoder().encode(decididos) }
                redirigidas = [:]; paresDecididos = decididos
            }
            if !r.hayMas || r.cursor == cursor { break }
        }
        try purgar()
        return false
    }

    /// Las fichas con las que se unió alguna del teléfono y que aquí no están, hasta la que quedó viva.
    /// Si el servidor no tiene una, la del teléfono se queda como estaba: visible.
    private func pedirLasQueFaltan(_ pares: [(a: String, b: String)]) async throws -> [PacienteDTO] {
        var bajadas: [String: PacienteDTO] = [:]
        // Las que llegan por una unión cuentan como del teléfono: pueden unirse a otra más adelante en la lista.
        for (a, b) in pares where try uniones.ficha(b) != nil || bajadas[b] != nil {
            var sigue: String? = a
            while let id = sigue, bajadas[id] == nil, try uniones.ficha(id) == nil, let p = try await api.paciente(id: id) {
                guard p.id == id else { throw ErrorSync.respuestaIncompleta }
                bajadas[id] = p
                sigue = p.fusionadaEn
            }
        }
        return Array(bajadas.values)
    }

    /// De lo que ya no se puede volver a mandar, pregunta si el servidor lo conserva después de restaurarse. Lo que no
    /// esté se avisa una vez y se queda a la vista. Lo que no se pueda preguntar se intenta en la siguiente, que empieza
    /// por los que llevan más sin intentarse. Si el servidor no contesta se deja la pasada: con una señal que va y viene,
    /// esperar a cada uno no llegaría nunca a los últimos.
    private func revisarRecibos() async {
        let sesion = api.token(), base = cambioDeBase
        var faltan = 0
        defer { if faltan > 0 { aviso = [aviso, Self.perdio(faltan)].compactMap { $0 }.joined(separator: "\n\n") } }
        let revisar: [(id: String, paciente: String, enConflicto: Bool)]
        do {
            revisar = try contexto.fetch(FetchDescriptor<ReciboEstudio>(predicate: #Predicate { $0.porRevisar || $0.falta }, sortBy: [SortDescriptor(\.fecha)]))
                .sorted { ($0.intentadoEn ?? .distantPast) < ($1.intentadoEn ?? .distantPast) }
                .map { ($0.id, $0.pacienteId, $0.enConflicto) }
        } catch { fallaDecisiones = error.localizedDescription; return }
        for (id, paciente, enConflicto) in revisar {
            do {
                // Antes de preguntar: la app se puede cerrar mientras espera.
                try contexto.fetch(FetchDescriptor<ReciboEstudio>(predicate: #Predicate { $0.id == id })).first?.intentadoEn = .now
                try guardar()
                // Del que chocó, el servidor tiene otro con el mismo id: encontrarlo no dice que siga la propuesta.
                let esta = enConflicto ? false : try await tiene(estudio: id, de: paciente)
                guard api.token() == sesion, cambioDeBase == base else { return }
                // Mientras contestaba pudieron darlo por visto.
                guard let r = try contexto.fetch(FetchDescriptor<ReciboEstudio>(predicate: #Predicate { $0.id == id })).first else { continue }
                let nuevo = !esta && !r.falta
                r.falta = !esta; r.porRevisar = false
                try guardar()
                if nuevo, meToca(r) { faltan += 1 }
            } catch {
                fallaDecisiones = error.localizedDescription
                switch error as? ErrorSync {
                case .tardo?, .sinConexion?: return
                default: guard api.token() == sesion, enLinea else { return }
                }
            }
        }
    }

    /// También si la ficha se unió a otra: ahí están sus estudios.
    private func tiene(estudio id: String, de paciente: String) async throws -> Bool {
        var sigue: String? = paciente, vistas: Set<String> = []
        while let ficha = sigue, vistas.insert(ficha).inserted, let p = try await api.paciente(id: ficha) {
            if p.estudios?.contains(where: { $0.id == id }) == true { return true }
            sigue = p.fusionadaEn
        }
        return false
    }

    /// Después de restaurarse, pregunta por las fichas que no volvieron a bajar, por las que esperan un alta que no está en
    /// este teléfono y otra vez por las que ya no tenía, por si alguien más las volvió a mandar. Solo un 404 dice que no
    /// está; con cualquier otra falla se queda como estaba y se intenta en la siguiente.
    private func revisarFichas() async {
        let sesion = api.token(), base = cambioDeBase, repo = repositorioDeLectura
        let revisar: [String]
        do {
            let altas = try repo.altasEnCola()
            let esperan = Set(repo.cola(soloRechazados: true).filter { $0.motivo == "paciente-pendiente" }.compactMap(\.pacienteId))
            revisar = try contexto.fetch(FetchDescriptor<Paciente>())
                .filter { ($0.porRevisar || $0.noEsta || esperan.contains($0.id)) && !altas.contains($0.id) }
                // Con poca señal no se llega a todas: primero las que tienen algo esperando y al final las que ya se sabe que no
                // están, revueltas para que no se pregunte siempre por la misma.
                .shuffled().sorted { ($0.noEsta ? 2 : esperan.contains($0.id) ? 0 : 1) < ($1.noEsta ? 2 : esperan.contains($1.id) ? 0 : 1) }.map(\.id)
        } catch { fallaDecisiones = error.localizedDescription; return }
        for id in revisar {
            do {
                let pedida = marcar(), suya = try await api.paciente(id: id)
                guard api.token() == sesion, cambioDeBase == base else { return }
                try todoONada {
                    if let suya {
                        guard suya.id == id else { throw ErrorSync.respuestaIncompleta }
                        _ = try meter([suya], pedida: pedida)
                    } else if escrita[id, default: 0] <= pedida, try !repo.altasEnCola().contains(id), let p = try uniones.ficha(id) {
                        // Mientras contestaba pudieron volver a registrarla.
                        p.porRevisar = false; p.noEsta = true
                    }
                }
            } catch {
                fallaDecisiones = error.localizedDescription
                switch error as? ErrorSync {
                case .tardo?, .sinConexion?: return
                default: guard api.token() == sesion, enLinea else { return }
                }
            }
        }
    }

    private static func perdio(_ n: Int) -> String {
        "Al recuperarse, el servidor pudo perder " + (n == 1 ? "1 estudio que salió" : "\(n) estudios que salieron")
            + " de este teléfono. Aquí ya no está el resultado. En «Por mandar» dice " + (n == 1 ? "cuál" : "cuáles") + " y qué hacer."
    }

    /// Lo confirmado hace más de 7 días ya no hace falta, ni la copia local de su firma. Se llama solo después de ver
    /// que la época no cambió.
    private func purgar() throws {
        let limite = Date.now.addingTimeInterval(-Self.guardarConfirmados)
        for r in try contexto.fetch(FetchDescriptor<ReciboEstudio>(predicate: #Predicate { !$0.falta && !$0.porRevisar && $0.confirmadoEn < limite })) { contexto.delete(r) }
        if contexto.hasChanges { try guardar() }
        let viejos = try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.confirmadoEn != nil }))
            .filter { $0.confirmadoEn! < limite }
        guard !viejos.isEmpty else { return }
        // Si volvió a firmar y eso no se ha mandado, la copia local es de la firma nueva.
        let porMandar = Set(try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.tipo == "consentimiento" && $0.confirmadoEn == nil }))
            .compactMap { $0.dto?.pacienteId })
        let firmadas = viejos.filter { $0.tipo == "consentimiento" }.compactMap { $0.dto?.pacienteId }.filter { !porMandar.contains($0) }
        for id in firmadas { try uniones.ficha(id)?.consentimientoFirmado = nil }
        for ev in viejos { contexto.delete(ev) }
        try guardar()
        firmadas.forEach(Firmas.borrar)
    }

    private func cargarPares() {
        let e = try? contexto.fetch(FetchDescriptor<EstadoSync>()).first
        paresDecididos = e?.pares.flatMap { try? JSONDecoder().decode(Set<Set<String>>.self, from: $0) } ?? []
    }

    /// Una edad corregida con la versión anterior quedó sin su fecha y parecería del día del alta, años más vieja.
    /// La trae su corrección, que sigue en la cola. A los recibos de antes les falta el folio. Si no se puede, se intenta
    /// la próxima vez que se abra.
    private func completarLoDeAntes() {
        do {
            for a in try correccionesPorMandar().compactMap({ $0.dto?.actualizacion }) {
                guard let edad = a.campos["edad"], let p = try uniones.ficha(a.pacienteId), p.edadEn == nil, p.valor("edad") == edad else { continue }
                p.poner("edadEn", a.campos["edadEn"])
            }
            try completarFolios()
            if contexto.hasChanges { try guardar() }
        } catch { contexto.rollback() }
    }

    // MARK: - Organización

    private func cargarOrganizacion() {
        let e = try? contexto.fetch(FetchDescriptor<EstadoSync>()).first
        logo = e?.logo
        if let d = e?.organizacion, let o = try? JSONDecoder().decode(Organizacion.self, from: d) { organizacion = o }
        #if DEBUG
        if e?.organizacion == nil, ModoCaptura.pantalla != nil, VarianteCaptura.actual != .sinTexto { organizacion = .demo }
        #endif
    }

    /// Nombre, logo, formulario y texto de consentimiento, para usarlos sin señal. No pide sesión ni lanza:
    /// si no se puede, se queda lo que ya había.
    func bajarOrganizacion() async {
        guard enLinea, servidorAjeno == nil, let nueva = try? await api.organizacion() else { return }
        var imagen = nueva.logo == organizacion.logo ? logo : nil
        if imagen == nil, let ruta = nueva.logo { imagen = await api.logo(ruta) }
        do {
            let e = try estado()
            e.organizacion = try JSONEncoder().encode(nueva)
            e.logo = imagen
            try guardar()
            organizacion = nueva
            logo = imagen
        } catch {}
    }

    #if DEBUG
    func usarLogoDemo(_ d: Data) { logo = d }
    #endif

    // MARK: - Servidor y sesión

    /// Lo guardado es del servidor con que se guardó. Si la app apunta a otro y no falta nada por mandar, se borra para
    /// empezar de cero; si falta, se queda y no se manda a nadie más.
    private func reconocerServidor() {
        do {
            let e = try estado(), actual = Self.nombre(cliente.base)
            if e.servidor == nil { e.servidor = actual; try guardar() }
            guard let anterior = e.servidor, anterior != actual else { return }
            servidorAjeno = anterior
            guard pendientes == 0, !colaSinLeer else { return }
            try borrarSincronizado()
            try empezarCon(actual)
            Sesion.borrar()
        } catch { fallaEnvio = .telefono(error.localizedDescription) }
    }

    private static func nombre(_ u: URL) -> String { u.absoluteString.trimmingCharacters(in: ["/"]) }

    private func empezarCon(_ servidor: String) throws {
        let e = try estado()
        e.servidor = servidor; e.epoca = nil; e.cursor = nil; e.comunidades = [:]; e.organizacion = nil; e.logo = nil; e.pares = nil
        for r in try contexto.fetch(FetchDescriptor<ReciboEstudio>()) { contexto.delete(r) }
        try guardar()
        servidorAjeno = nil
        organizacion = .neutra; logo = nil
        jornadas = []; preparacion = [:]; errorJornadas = nil
        guardarJornadas()
        actualizarPendientes()
    }

    /// Cambia de servidor y sale de la cuenta: hay que entrar en el nuevo. Con registros sin mandar no se puede.
    /// Lo que se bajó del anterior lo borra la pantalla de entrar, cuando ya nadie lo muestra.
    func cambiarServidor(a base: URL) throws {
        guard Self.nombre(base) != Self.nombre(cliente.base) else { return }
        guard !sincronizando, !preparandoProximas else { throw ErrorSync.enCurso }
        actualizarPendientes()
        guard !colaSinLeer else { throw ErrorSync.telefono(Self.sinLeerCola) }
        guard pendientes == 0 else { throw ErrorSync.conPendientes(pendientes) }
        try empezarCon(Self.nombre(base))
        Sesion.borrar()
        UserDefaults.standard.set("", forKey: "login")
        cliente = ClienteAPI(base: base, sesion: cliente.sesion, espera: cliente.espera)
    }

    /// `reentrar`: la app sigue abierta debajo, así que solo sirve la misma cuenta con el mismo permiso.
    func entrar(usuario: String, contrasena: String, reentrar: Bool = false, llavero: Llavero = Llavero()) async throws {
        if let s = servidorAjeno { throw ErrorSync.otroServidor(s) }
        let r = try await api.entrar(usuario: usuario, contrasena: contrasena)
        do {
            guard let rol = r.cuenta.rolApp else {
                throw ErrorSync.noEntro("Tu cuenta es de patología: entra desde el panel en la computadora.")
            }
            let d = UserDefaults.standard
            let esLaMisma = d.string(forKey: "login") == r.cuenta.login && d.string(forKey: "rol") == rol.rawValue
            if reentrar, !esLaMisma { throw ErrorSync.otraCuenta }
            // Lo que bajó otra persona, o la misma con más permiso, no se queda a la vista de esta.
            if !esLaMisma { try borrarSincronizado() }
            try Sesion.guardar(token: r.token, cuenta: r.cuenta, de: cliente.base, llavero: llavero)
        } catch {
            // El servidor sí abrió la sesión: se cierra esa, no la que hubiera en el teléfono.
            var suya = cliente
            suya.token = { r.token }
            await suya.salir()
            throw error
        }
        necesitaEntrar = false
    }

    private func sesionYaNoVale(_ token: String) {
        guard cliente.token() == token else { return }   // ya entró alguien con otra
        Sesion.vencer()
        necesitaEntrar = true
    }

    /// Alguien más va a usar el teléfono, o quien estaba salió.
    func olvidarSesion() {
        Sesion.borrar()
        necesitaEntrar = false
    }

    // MARK: - Salir

    /// Al salir: borra del teléfono lo que ya está en el servidor. Se queda lo que falta mandar, con la ficha
    /// de su paciente. Las firmas que el servidor no tiene pasan a `Firmas`.
    func borrarSincronizado() throws {
        let todos = try contexto.fetch(FetchDescriptor<EventoPendiente>())
        let confirmados = todos.filter { $0.confirmadoEn != nil }
        let eventos = todos.filter { $0.confirmadoEn == nil }.compactMap(\.dto)
        // La ficha, el estudio o la visita es lo único que queda de un registro que ya no se puede leer.
        let ilegibles = todos.filter { $0.confirmadoEn == nil && $0.dto == nil }.map { String(decoding: $0.payload, as: UTF8.self) }
        let firmaEnServidor = Set(confirmados.filter { $0.tipo == "consentimiento" }.compactMap { $0.dto?.pacienteId })
        var pacientes = Set(eventos.compactMap(\.pacienteId))
        // La ficha a la que se unió también: sin ella lo que falta mandar no se vería.
        for id in pacientes { if let viva = try uniones.viva(de: id) { pacientes.insert(viva.id) } }
        var estudios = Set(eventos.compactMap(\.estudio?.id))
        var visitas = Set(eventos.compactMap { $0.visita?.id ?? $0.estudio?.visitaId })
        let fichas = try contexto.fetch(FetchDescriptor<Paciente>())
        if !ilegibles.isEmpty {
            let suyos = try contexto.fetch(FetchDescriptor<Estudio>()), susVisitas = try contexto.fetch(FetchDescriptor<Visita>())
            for texto in ilegibles {
                var suyas = Set(fichas.map(\.id).filter(texto.contains))
                suyas.formUnion(suyos.filter { texto.contains($0.id) }.map(\.pacienteId))
                suyas.formUnion(susVisitas.filter { texto.contains($0.id) }.map(\.pacienteId))
                // Con la paciente se queda todo lo suyo. Si ni eso se sabe, no se borra ninguna.
                pacientes.formUnion(suyas.isEmpty ? Set(fichas.map(\.id)) : suyas)
                for e in suyos where suyas.isEmpty || suyas.contains(e.pacienteId) { estudios.insert(e.id) }
                for v in susVisitas where suyas.isEmpty || suyas.contains(v.pacienteId) { visitas.insert(v.id) }
            }
        }

        let sobran = fichas.filter { !pacientes.contains($0.id) }
        for p in sobran where !firmaEnServidor.contains(p.id) {
            if let firma = p.consentimientoFirmado { try Firmas.guardar(firma, de: p.id) }
        }
        for p in sobran { contexto.delete(p) }
        for e in try contexto.fetch(FetchDescriptor<Estudio>()) where !estudios.contains(e.id) { contexto.delete(e) }
        for v in try contexto.fetch(FetchDescriptor<Visita>()) where !visitas.contains(v.id) { contexto.delete(v) }
        for ev in confirmados { contexto.delete(ev) }
        let e = try estado()
        e.cursor = nil; e.comunidades = [:]; e.pares = nil
        try guardar()
        firmaEnServidor.forEach(Firmas.borrar)

        preparacion = [:]
        guardarJornadas()
        ultimoResultado = nil
        aviso = nil; paresDecididos = []; redirigidas = [:]
        actualizarPendientes()
    }

    /// De quién es, solo si su ficha ya está en este teléfono: el recibo no guarda el nombre.
    func nombre(de r: ReciboEstudio) -> String? { try? uniones.viva(de: r.pacienteId)?.nombreCompleto }

    /// Alguien ya se encargó: deja de avisarse.
    func darPorVisto(_ r: ReciboEstudio) throws {
        guard meToca(r) else { throw ErrorSync.rechazado(403, "") }
        guard !r.porRevisar else { throw ErrorSync.faltaComprobar }
        contexto.delete(r)
        try guardar()
        actualizarPendientes()
    }

    // MARK: - Lo que no se pudo mandar

    /// Quita el motivo y lo manda otra vez.
    func reintentar(_ llave: String) async {
        do {
            for ev in try contexto.fetch(FetchDescriptor<EventoPendiente>(predicate: #Predicate { $0.llave == llave })) { ev.motivo = nil }
            try guardar()
        } catch { fallaEnvio = .telefono(error.localizedDescription) }
        actualizarPendientes()
        _ = try? await sincronizar()
    }

    /// Lo borra del teléfono para siempre, con lo que dependa de él. Solo después de confirmarlo en pantalla.
    /// Lo que mostraba la ficha se vuelve a bajar del servidor.
    func descartar(_ llave: String) throws {
        do {
            try olvidarBajadas(y: try repositorioDeLectura.quitar(llave))
            try contexto.save()
        } catch {
            contexto.rollback()
            throw error
        }
        actualizarPendientes()
    }
}

private extension EstadoSync {
    var comunidades: [String: Bajada] {
        get { bajadas.flatMap { try? JSONDecoder().decode([String: Bajada].self, from: $0) } ?? [:] }
        set { bajadas = try? JSONEncoder().encode(newValue) }
    }
}
