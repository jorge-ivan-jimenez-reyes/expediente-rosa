import Foundation
import SwiftData

// Datos mínimos: lo justo para reconocer a la paciente y seguir sus estudios.
// Los nombres de campos son los mismos que los esquemas zod de api/src/index.ts.

enum Rol: String, CaseIterable, Identifiable, Codable, Sendable {
    case enfermeria, medico, coordinadora
    var id: String { rawValue }
    var nombre: String {
        switch self {
        case .enfermeria: "Enfermería"
        case .medico: "Médico"
        case .coordinadora: "Coordinación"
        }
    }
}

enum TipoEstudio: String, CaseIterable, Codable, Sendable {
    case mastografia, ultrasonido, papanicolaou, exploracion
    var nombre: String {
        switch self {
        case .mastografia: "Mastografía"
        case .ultrasonido: "Ultrasonido"
        case .papanicolaou: "Papanicolaou"
        case .exploracion: "Exploración"
        }
    }
}

enum Resultado: String, CaseIterable, Codable, Sendable {
    case pendiente, normal, anormal
}

@Model
final class Paciente {
    @Attribute(.unique) var id: String
    var folio: String
    var nombre: String
    var apellidoPaterno: String
    var apellidoMaterno: String?
    var nacimiento: String?          // "YYYY-MM-DD" si se sabe
    var edad: Int?                   // si solo sabe la edad: la que tenía en `edadEn`
    /// «AAAA-MM-DD» en que dijo su edad. nil en las de antes del protocolo 1: usa `edadDesde`.
    var edadEn: String?
    var comunidad: String
    var municipio: String?
    var consentimiento: Date?        // cuándo firmó; nil si el servidor no la pudo leer
    var consentimientoFirmado: Data? // trazo de la firma (PencilKit), solo en el teléfono
    var creadaPor: String
    var creada: Date
    /// El servidor tiene el trazo de su firma. nil: todavía no lo ha dicho.
    var firmaGuardada: Bool?
    var fusionadaEn: String?
    var entidadNacimiento: String?
    /// El número que le da la organización; cómo le dice sale de `Organizacion.etiquetas`.
    @Attribute(originalName: "idEira") var idExterno: String?
    /// Versión del servidor (1 en el alta). Las actualizaciones viajan con esta versión como base.
    var version: Int = 1
    /// Campos, separados por comas, que muestran algo que el servidor no aceptó y de los que no se sabe qué decían antes.
    /// Se quita al volver a bajar la ficha.
    var sinAceptar: String?
    /// El servidor se restauró y todavía no ha vuelto a decir si la tiene. Mientras, se le puede capturar.
    var porRevisar: Bool = false
    /// Ya contestó que no la tiene y su alta no está en este teléfono: hay que volver a registrarla. Vale hasta que
    /// aparezca o cambie la época.
    var noEsta: Bool = false

    init(id: String = UUID().uuidString, folio: String = Paciente.nuevoFolio(), nombre: String, apellidoPaterno: String,
         apellidoMaterno: String? = nil, nacimiento: String? = nil, edad: Int? = nil, edadEn: String? = nil, comunidad: String, municipio: String? = nil,
         consentimiento: Date? = nil, consentimientoFirmado: Data? = nil, creadaPor: String, creada: Date = .now) {
        self.id = id; self.folio = folio; self.nombre = nombre; self.apellidoPaterno = apellidoPaterno
        self.apellidoMaterno = apellidoMaterno; self.nacimiento = nacimiento; self.edad = edad; self.edadEn = edadEn
        self.comunidad = comunidad; self.municipio = municipio; self.consentimiento = consentimiento
        self.consentimientoFirmado = consentimientoFirmado; self.creadaPor = creadaPor; self.creada = creada
    }

    var nombreCompleto: String { [nombre, apellidoPaterno, apellidoMaterno].compactMap { $0 }.joined(separator: " ") }

    /// Lo que se sabe de su firma. Que haya fecha no quiere decir que haya firma.
    var textoFirma: String {
        guard let dia = consentimiento?.formatted(.dateTime.day().month(.abbreviated).year()) else { return "Sin fecha de firma" }
        if consentimientoFirmado != nil || firmaGuardada == true { return "Firmó el \(dia)" }
        return "Consentimiento del \(dia)" + (firmaGuardada == false ? ", sin firma guardada" : "")
    }

    /// El día al que corresponde `edad`. Si no se guardó, el del alta: es lo que supone también el servidor.
    var edadDesde: String? { edad == nil ? nil : edadEn ?? Dia.texto(creada) }

    /// Folio corto legible que se genera sin señal: ER-XXXXXX (sin 0/O/1/I para no confundir al dictarlo).
    static func nuevoFolio() -> String {
        let letras = Array("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")
        return "ER-" + String((0..<6).map { _ in letras.randomElement()! })
    }
}

@Model
final class Estudio {
    @Attribute(.unique) var id: String
    var pacienteId: String
    var tipoRaw: String
    var fecha: Date
    var resultadoRaw: String
    var nota: String?
    var registradoPor: String
    // Reto 1: visita a la que pertenece, clasificación («BI-RADS 4», «Bethesda: LSIL») y conducta a seguir.
    var visitaId: String?
    var clasificacion: String?
    var conductaRaw: String?
    // Etapa del estudio (el patólogo interpreta los papanicolaous en el panel web). Opcionales: SwiftData migra sola.
    var etapaRaw: String? = nil
    var interpretadoPor: String? = nil
    var interpretadoEn: Date? = nil
    /// De qué ficha venía antes de una unión, para poder deshacerla.
    var fichaOriginal: String? = nil

    var etapa: Etapa? { get { etapaRaw.flatMap(Etapa.init(rawValue:)) } set { etapaRaw = newValue?.rawValue } }
    var conducta: Conducta? { get { conductaRaw.flatMap(Conducta.init(rawValue:)) } set { conductaRaw = newValue?.rawValue } }
    var tipo: TipoEstudio { get { TipoEstudio(rawValue: tipoRaw) ?? .exploracion } set { tipoRaw = newValue.rawValue } }
    /// Un tipo que esta versión no conoce se muestra como vino: nunca con el nombre de otro.
    var tipoNombre: String { TipoEstudio(rawValue: tipoRaw)?.nombre ?? tipoRaw.capitalizandoPrimera }
    /// Ya se interpretó, pero lo bajó una cuenta que no recibe resultados.
    var resultadoSinBajar: Bool { resultado == .pendiente && (etapa == .interpretado || etapa == .avisado) }
    /// Lo que no puede ver enfermería. Queda qué estudio es, de cuándo y en qué etapa va.
    func quitarLoClinico() {
        resultado = .pendiente; nota = nil; clasificacion = nil; conducta = nil; interpretadoPor = nil; interpretadoEn = nil
    }
    var resultado: Resultado { get { Resultado(rawValue: resultadoRaw) ?? .pendiente } set { resultadoRaw = newValue.rawValue } }

    init(id: String = UUID().uuidString, pacienteId: String, tipo: TipoEstudio, fecha: Date = .now,
         resultado: Resultado = .pendiente, nota: String? = nil, registradoPor: String,
         visitaId: String? = nil, clasificacion: String? = nil, conducta: Conducta? = nil,
         etapa: Etapa? = nil, interpretadoPor: String? = nil, interpretadoEn: Date? = nil) {
        self.id = id; self.pacienteId = pacienteId; self.tipoRaw = tipo.rawValue; self.fecha = fecha
        self.resultadoRaw = resultado.rawValue; self.nota = nota; self.registradoPor = registradoPor
        self.visitaId = visitaId; self.clasificacion = clasificacion; self.conductaRaw = conducta?.rawValue
        self.etapaRaw = etapa?.rawValue; self.interpretadoPor = interpretadoPor; self.interpretadoEn = interpretadoEn
    }
}

/// Reto 1: el día que la paciente vino a la jornada. Los estudios de ese día cuelgan de ella.
@Model
final class Visita {
    @Attribute(.unique) var id: String
    var pacienteId: String
    var fecha: Date
    var comunidad: String
    var motivo: String?
    var registradaPor: String
    /// Entidad federativa de la jornada («Jalisco») y su nombre («Tuxpan · noviembre 2026»). Opcionales: SwiftData migra sola.
    var estado: String? = nil
    var jornada: String? = nil
    /// De qué ficha venía antes de una unión, para poder deshacerla.
    var fichaOriginal: String? = nil
    /// La capturó otro teléfono y el servidor se restauró: hasta que vuelva a bajar no se le cuelga un estudio.
    var porRevisar: Bool = false

    init(id: String = UUID().uuidString, pacienteId: String, fecha: Date = .now, comunidad: String,
         motivo: String? = nil, registradaPor: String, estado: String? = nil, jornada: String? = nil) {
        self.id = id; self.pacienteId = pacienteId; self.fecha = fecha; self.comunidad = comunidad
        self.motivo = motivo; self.registradaPor = registradaPor; self.estado = estado; self.jornada = jornada
    }
}

/// Dónde va el estudio: tomado → en laboratorio → interpretado → avisado a la paciente. Mismos valores que la API.
/// No es dato clínico: enfermería la ve (el resultado no).
enum Etapa: String, CaseIterable, Codable, Sendable {
    case tomado
    case enLaboratorio = "en-laboratorio"
    case interpretado
    case avisado

    /// La que pone el teléfono al guardar: el papanicolaou pendiente se va al laboratorio;
    /// con resultado ya está interpretado; otro estudio pendiente solo quedó tomado.
    static func alGuardar(_ tipo: TipoEstudio, _ resultado: Resultado) -> Etapa {
        if resultado != .pendiente { return .interpretado }
        return tipo == .papanicolaou ? .enLaboratorio : .tomado
    }
}

/// Las 32 entidades federativas.
enum Entidades {
    static let todas = ["Aguascalientes", "Baja California", "Baja California Sur", "Campeche", "Chiapas", "Chihuahua",
                        "Ciudad de México", "Coahuila", "Colima", "Durango", "Estado de México", "Guanajuato", "Guerrero", "Hidalgo",
                        "Jalisco", "Michoacán", "Morelos", "Nayarit", "Nuevo León", "Oaxaca", "Puebla", "Querétaro", "Quintana Roo",
                        "San Luis Potosí", "Sinaloa", "Sonora", "Tabasco", "Tamaulipas", "Tlaxcala", "Veracruz", "Yucatán", "Zacatecas"]
}

/// Conducta a seguir después del estudio. Mismos valores que el enum de la API.
enum Conducta: String, CaseIterable, Codable, Sendable {
    case rutina1Anio = "rutina-1-anio"
    case mastografiaTamizaje = "mastografia-tamizaje"
    case imagenComplementaria = "imagen-complementaria"
    case evaluacion6Meses = "evaluacion-6-meses"
    case referencia
    var nombre: String {
        switch self {
        case .rutina1Anio: "Rutina en 1 año"
        case .mastografiaTamizaje: "Mastografía de tamizaje"
        case .imagenComplementaria: "Imagen complementaria"
        case .evaluacion6Meses: "Evaluación en 6 meses"
        case .referencia: "Referencia"
        }
    }
}

/// Cola de lo que falta mandar al servidor. Cada evento tiene una llave única: si el envío se corta y se repite,
/// el servidor no lo duplica. Lo confirmado se queda 7 días por si el servidor se restaura de un respaldo.
@Model
final class EventoPendiente {
    @Attribute(.unique) var llave: String
    var tipo: String        // "alta" | "consentimiento" | "estudio" | "visita" | "actualizacion"
    var payload: Data       // JSON del DTO
    var creado: Date
    /// Cuándo lo confirmó el servidor. nil: sigue en la cola.
    var confirmadoEn: Date?
    /// Por qué no se aceptó la última vez (`MotivoRechazo`). nil: no se ha rechazado.
    var motivo: String?
    /// Con `motivo`: se vuelve a mandar solo. Si no, espera a que alguien lo corrija.
    var reintentable: Bool = false
    /// Ya salió y no se sabe si el servidor lo guardó: no se edita ni se reemplaza. Lo que siga es otro evento.
    var enviado: Bool = false
    /// La cuenta de quien lo capturó: dos personas pueden llamarse igual. nil en lo de antes de esta versión.
    var login: String?
    /// Lo que mandaba antes de que lo corrigiera otra persona, tal como se capturó.
    var original: Data?
    /// En una corrección: JSON de lo que decía la ficha en los campos que cambia, por si no se aplica.
    var antes: Data?
    /// 0: ya se había confirmado y volvió a la cola porque el servidor se restauró. Sale antes que lo demás, que se
    /// capturó sabiendo que esto ya estaba allá.
    var turno: Int = 1

    init(llave: String = UUID().uuidString, tipo: String, payload: Data, creado: Date = .now) {
        self.llave = llave; self.tipo = tipo; self.payload = payload; self.creado = creado
    }
}

/// Queda en lugar de un estudio que subió una cuenta que no puede ver resultados: ese ya no se puede volver a mandar
/// desde aquí. Sin nombre, tipo ni nada clínico: solo sirve para saber si el servidor lo perdió al restaurar un respaldo
/// y buscar la hoja de papel.
@Model
final class ReciboEstudio {
    @Attribute(.unique) var id: String   // el del estudio
    var pacienteId: String
    /// El de la hoja de papel. nil en los de antes de esta versión, hasta que su ficha esté en el teléfono.
    var folio: String?
    var fecha: Date
    /// Las cuentas de quien lo capturó y de quien lo subió. nil en los de antes de esta versión: los ve coordinación.
    var capturo: String?
    var subio: String?
    var confirmadoEn: Date
    /// Lo que llegó fue una propuesta que chocó con otro registro. Que ese otro exista no dice nada de esta.
    var enConflicto: Bool = false
    /// El servidor se restauró y todavía no se le ha preguntado si lo tiene.
    var porRevisar: Bool = false
    /// Ya se le preguntó y no lo tiene. No se borra hasta que aparezca o alguien lo dé por visto.
    var falta: Bool = false
    /// La última vez que se le preguntó al servidor por él, haya contestado o no.
    var intentadoEn: Date?

    init(id: String, pacienteId: String, folio: String? = nil, fecha: Date, capturo: String?, subio: String?, enConflicto: Bool, confirmadoEn: Date = .now) {
        self.id = id; self.pacienteId = pacienteId; self.folio = folio; self.fecha = fecha; self.capturo = capturo; self.subio = subio
        self.enConflicto = enConflicto; self.confirmadoEn = confirmadoEn
    }

    /// Quien lo capturó, quien lo subió o coordinación.
    func puedeVerlo(_ login: String?, coordina: Bool) -> Bool {
        guard let login else { return false }
        return coordina || login == capturo || login == subio
    }
}

/// Lo que el teléfono sabe del servidor. Un solo renglón, en el mismo archivo que las pacientes para que el cursor
/// y los `ETag` se guarden junto con lo que describen, o no se guarden.
@Model
final class EstadoSync {
    @Attribute(.unique) var id: String = "unico"
    /// Identifica a la base del servidor: cambia al restaurar un respaldo.
    var epoca: String?
    /// Hasta dónde se aplicaron las uniones y separaciones.
    var cursor: String?
    var organizacion: Data?
    var logo: Data?
    /// JSON de `[clave de comunidad: Bajada]`.
    var bajadas: Data?

    /// JSON de los pares ya decididos: el cursor ya pasó por ellos y el servidor no los repite.
    var pares: Data?

    /// De qué servidor es lo guardado, también la cola.
    var servidor: String?

    init() {}
}

// Entradas que la UI arma antes de guardar.
struct NuevaPaciente: Sendable, Hashable {
    var nombre: String
    var apellidoPaterno: String
    var apellidoMaterno: String?
    var nacimiento: String?
    var edad: Int?
    var comunidad: String
    var municipio: String?
    var entidadNacimiento: String? = nil
    var idExterno: String? = nil
}

struct NuevoEstudio: Sendable, Hashable {
    var tipo: TipoEstudio
    var fecha: Date = .now
    var resultado: Resultado = .pendiente
    var nota: String?
    var clasificacion: String? = nil
    var conducta: Conducta? = nil
}

enum Esquema {
    static let modelos: [any PersistentModel.Type] = [Paciente.self, Estudio.self, Visita.self, EventoPendiente.self, EstadoSync.self,
                                                          ReciboEstudio.self]
}
