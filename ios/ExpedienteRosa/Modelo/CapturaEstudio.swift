import Foundation

/// Lo que hay en el formulario del estudio y de dónde salió cada dato. Lo que la app propuso se va cuando cambia aquello
/// de lo que salió; lo que puso la persona se queda, y si ya no cuadra se le avisa.
struct CapturaEstudio: Equatable {
    enum Fuente: Hashable { case foto, dictado }
    private enum Campo: Hashable { case tipo, resultado, clasificacion, conducta }
    /// Un campo sin origen tiene su valor de inicio.
    private enum Origen: Equatable { case mano, clasificacion, leido(Fuente) }

    private(set) var tipo = TipoEstudio.mastografia
    private(set) var resultado = Resultado.pendiente
    private(set) var clasificacion = ""
    private(set) var conducta: Conducta?
    var nota = ""
    private var origen: [Campo: Origen] = [:]
    /// La nota sin lo leído, y lo que puso cada lectura. Si juntas ya no dan `nota`, alguien la cambió y toda es suya.
    private var escrito = ""
    private var leidas: [Leida] = []
    private struct Leida: Equatable { var de: Fuente; var texto: String }
    private var notaArmada: String { ([escrito] + leidas.map(\.texto)).filter { !$0.limpio.isEmpty }.joined(separator: "\n") }
    /// Las lecturas cuyo texto pudo quedarse en `escrito`: alguien cambió la nota y ya no se sabe cuáles renglones son suyos.
    private var mezcladas: Set<Fuente> = []
    /// Una de esas se reemplazó. Se avisa mientras haya nota: nada de lo demás que se toque dice que ya se leyó.
    private var quedoDeAntes = false
    private static let conserva = "la nota puede traer texto de la lectura anterior, léela completa antes de guardar"
    /// El tipo que había antes de cada lectura.
    private var tipoAntes: [Fuente: TipoEstudio] = [:]
    private var dudas: [Fuente: [String]] = [:]
    private var avisos: [String] = []

    /// La lectura en curso. Una foto nueva la reemplaza: lo que conteste la vieja ya no cuenta.
    private var lectura = 0
    private(set) var leyendo = false

    init() {}

    init(tipo: TipoEstudio) { self.tipo = tipo }

    /// Uno que ya estaba guardado: lo que coincide con lo que propone su clasificación cuenta como propuesto.
    init(_ e: Estudio) {
        tipo = e.tipo; resultado = e.resultado; clasificacion = e.clasificacion ?? ""; conducta = e.conducta; nota = e.nota ?? ""
        let s = Clasificacion.sugerencia(clasificacion)
        origen[.tipo] = .mano
        if !clasificacion.isEmpty { origen[.clasificacion] = .mano }
        if resultado != .pendiente { origen[.resultado] = resultado == s?.resultado ? .clasificacion : .mano }
        if conducta != nil { origen[.conducta] = conducta == s?.conducta ? .clasificacion : .mano }
    }

    var estudio: NuevoEstudio {
        NuevoEstudio(tipo: tipo, fecha: .now, resultado: resultado, nota: nota.limpio.nilSiVacio, clasificacion: clasificacion.nilSiVacio, conducta: conducta)
    }

    /// Lo que la persona tiene que ver antes de guardar.
    var porRevisar: [String] { avisos + (quedoDeAntes && !nota.limpio.isEmpty ? [Self.conserva] : []) }
    func porRevisar(de f: Fuente) -> [String] { dudas[f] ?? [] }

    // MARK: A mano

    mutating func elegir(tipo t: TipoEstudio) {
        guard t != tipo else { return }
        avisos = []
        poner(t, .mano)
    }

    mutating func elegir(clasificacion c: String) {
        guard c != clasificacion else { return }
        avisos = []
        poner(c, .mano)
    }

    mutating func elegir(resultado r: Resultado) { resultado = r; origen[.resultado] = .mano; avisos = [] }
    mutating func elegir(conducta c: Conducta?) { conducta = c; origen[.conducta] = .mano; avisos = [] }

    // MARK: De la hoja o del dictado

    /// La propuesta de la foto anterior se quita desde ahora: si esta no se puede leer, no queda la de otra hoja.
    mutating func empezarLectura() -> Int {
        avisos = []
        retirar(.foto)
        lectura += 1
        leyendo = true
        return lectura
    }

    /// nil: no se pudo leer. Devuelve false si ya se había pedido otra.
    @discardableResult
    mutating func terminarLectura(_ id: Int, _ r: EstudioLeido?) -> Bool {
        guard leyendo, id == lectura else { return false }
        leyendo = false
        if let r { aplicar(r, de: .foto) } else { dudas[.foto] = ["no se pudo leer la hoja"] }
        return true
    }

    /// Reemplaza todo lo que había propuesto la lectura anterior de la misma fuente.
    mutating func aplicar(_ r: EstudioLeido, de f: Fuente) {
        avisos = []
        retirar(f)
        dudas[f] = r.porRevisar
        if let t = r.tipo, t != tipo {
            if origen[.tipo] == .mano { avisar("lo leído dice \(t.nombre)") } else { tipoAntes[f] = tipo; poner(t, .leido(f)) }
        }
        if let c = r.clasificacion, c != clasificacion {
            if !Clasificacion.opciones(tipo).contains(c) || origen[.clasificacion] == .mano { avisar("lo leído dice \(c)") } else { poner(c, .leido(f)) }
        }
        if r.referida { proponer(conducta: .referencia, .leido(f)) }
        if let x = r.resultado { proponer(resultado: x, .leido(f)) }
        if r.contradice, origen[.resultado] != .mano { resultado = .pendiente; origen[.resultado] = nil }
        if let n = r.nota {
            leidas.append(Leida(de: f, texto: n))
            nota = notaArmada
        }
    }

    // MARK: Internos

    private mutating func poner(_ t: TipoEstudio, _ o: Origen) {
        tipo = t; origen[.tipo] = o
        // Lo propuesto era para el otro estudio. La clasificación se queda solo si también es de este.
        quitarPropuesto()
        if !clasificacion.isEmpty, !Clasificacion.opciones(t).contains(clasificacion) {
            if origen[.clasificacion] == .mano { avisar("se quitó \(clasificacion)") }
            clasificacion = ""; origen[.clasificacion] = nil
        }
        if resultado != .pendiente { avisar("el resultado se eligió para otro tipo de estudio") }
        if conducta != nil { avisar("la conducta se eligió para otro tipo de estudio") }
    }

    private mutating func poner(_ c: String, _ o: Origen) {
        clasificacion = c; origen[.clasificacion] = o
        quitarPropuesto()
        guard let s = Clasificacion.sugerencia(c) else { return }
        proponer(conducta: s.conducta, .clasificacion)
        if let r = s.resultado { proponer(resultado: r, .clasificacion) }
    }

    /// Resultado y conducta que no eligió la persona.
    private mutating func quitarPropuesto() {
        if origen[.resultado] != .mano { resultado = .pendiente; origen[.resultado] = nil }
        if origen[.conducta] != .mano { conducta = nil; origen[.conducta] = nil }
    }

    private mutating func proponer(resultado r: Resultado, _ o: Origen) {
        guard origen[.resultado] == .mano else { resultado = r; origen[.resultado] = o; return }
        if r != resultado { avisar("el resultado que elegiste no es el que se propone, \(r.nombre)") }
    }

    private mutating func proponer(conducta c: Conducta, _ o: Origen) {
        guard origen[.conducta] == .mano else { conducta = c; origen[.conducta] = o; return }
        if c != conducta { avisar("la conducta que elegiste no es la que se propone, \(c.nombre)") }
    }

    private mutating func retirar(_ f: Fuente) {
        let suyo = Origen.leido(f)
        dudas[f] = nil
        if nota.limpio.isEmpty {
            escrito = ""; leidas = []; mezcladas = []; quedoDeAntes = false
        } else if nota != notaArmada {
            mezcladas.formUnion(leidas.map(\.de))
            escrito = nota; leidas = []
        }
        // Solo si nadie tocó la nota se sabe cuáles renglones son suyos.
        if leidas.contains(where: { $0.de == f }) {
            leidas.removeAll { $0.de == f }
            nota = notaArmada
        }
        if mezcladas.contains(f) { quedoDeAntes = true }
        if origen[.clasificacion] == suyo { clasificacion = ""; origen[.clasificacion] = nil; quitarPropuesto() }
        if origen[.resultado] == suyo { resultado = .pendiente; origen[.resultado] = nil }
        if origen[.conducta] == suyo { conducta = nil; origen[.conducta] = nil }
        if let t = tipoAntes.removeValue(forKey: f), origen[.tipo] == suyo { poner(t, suyo); origen[.tipo] = nil }
    }

    private mutating func avisar(_ que: String) { if !avisos.contains(que) { avisos.append(que) } }
}
