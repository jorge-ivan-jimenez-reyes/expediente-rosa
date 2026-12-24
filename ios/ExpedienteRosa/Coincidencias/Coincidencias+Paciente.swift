import Foundation

// Lo que usa la UI: buscar a una paciente que regresa entre las que ya están en el teléfono.
// Hace lo mismo que buscarCandidatas() en api/src/index.ts: bloque → comparar → umbral → orden.

/// Una posible coincidencia para mostrar en Buscar.
struct Candidata: Identifiable {
    let paciente: Paciente
    let puntaje: Double
    let razones: [String]
    var id: String { paciente.id }
    /// Por qué se propone: las razones del motor y nada más. Lo que no comparó no se dice.
    var explicacion: String? { razones.joined(separator: " · ").capitalizandoPrimera.nilSiVacio }
}

extension DatosPaciente {
    init(_ p: NuevaPaciente) {
        self.init(nombre: p.nombre, apellidoPaterno: p.apellidoPaterno, apellidoMaterno: p.apellidoMaterno,
                  nacimiento: p.nacimiento, edad: p.edad, comunidad: p.comunidad)
    }
    init(_ p: Paciente) {
        self.init(nombre: p.nombre, apellidoPaterno: p.apellidoPaterno, apellidoMaterno: p.apellidoMaterno,
                  nacimiento: p.nacimiento, edad: p.edad, edadEn: p.edadDesde, comunidad: p.comunidad)
    }
}

extension Coincidencias {
    /// Si con lo escrito se puede volver a registrar, con su mismo id, a una paciente que el servidor perdió: no contradice
    /// nada de lo que había. Una homónima se quedaría con sus estudios. La regla está en SPEC.md, «Época».
    static func puedeSerElla(_ escrita: Paciente, guardada: Paciente) -> Bool {
        func suena(_ s: String?) -> String { normalizar(s ?? "").split(separator: " ").map { fonetica(String($0)) }.joined(separator: " ") }
        let materno = suena(guardada.apellidoMaterno), paterno = suena(guardada.apellidoPaterno)
        let otroMaterno = suena(escrita.apellidoMaterno), otroPaterno = suena(escrita.apellidoPaterno)
        let seLlamaIgual = suena(guardada.nombre) == suena(escrita.nombre)
            && ((paterno == otroPaterno && (materno.isEmpty || materno == otroMaterno)) || (paterno == otroMaterno && materno == otroPaterno))
        guard seLlamaIgual else { return false }
        if let a = anio(DatosPaciente(escrita)), let b = anio(DatosPaciente(guardada)), abs(a - b) > 1 { return false }
        // Agregar lo que faltaba sí; cambiar o borrar lo que ya se sabía, no.
        return [\Paciente.nacimiento, \.idExterno, \.entidadNacimiento].allSatisfy { campo in
            guard let antes = guardada[keyPath: campo]?.limpio.nilSiVacio else { return true }
            return antes.lowercased() == escrita[keyPath: campo]?.limpio.lowercased()
        }
    }

    /// Candidatas con puntaje ≥ `umbral` (0.82 por omisión), de mayor a menor.
    /// Solo compara contra pacientes que comparten alguna llave de bloque y que no fueron fusionadas en otra.
    static func buscar(_ q: NuevaPaciente, en pacientes: [Paciente], umbral: Double = UMBRAL_POSIBLE) -> [Candidata] {
        let datos = DatosPaciente(q)
        let llaves = Set(llavesBusqueda(datos))
        return pacientes
            .filter { $0.fusionadaEn == nil }
            .compactMap { p -> Candidata? in
                let otra = DatosPaciente(p)
                guard !llaves.isDisjoint(with: llavesBloque(otra)) else { return nil }
                let r = comparar(datos, otra)
                return r.puntaje >= umbral ? Candidata(paciente: p, puntaje: r.puntaje, razones: r.razones) : nil
            }
            .sorted { $0.puntaje > $1.puntaje }
    }
}
