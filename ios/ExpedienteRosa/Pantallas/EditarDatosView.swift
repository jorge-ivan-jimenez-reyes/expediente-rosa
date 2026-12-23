import SwiftUI

/// Enfermería corrige datos de la paciente. Solo viajan los campos que cambiaron;
/// si otro teléfono ya la cambió, la coordinadora decide en Revisión › Conflictos.
struct EditarDatosView: View {
    let paciente: Paciente
    @Environment(Sincronizador.self) private var sync
    @Environment(\.dismiss) private var cerrar
    @State private var datos: EdicionDatos
    @State private var error: String?
    @State private var guardado = false

    init(paciente: Paciente) {
        self.paciente = paciente
        _datos = State(initialValue: EdicionDatos(paciente))
    }

    private var cambios: [String: ValorCampo] { datos.cambios }

    private var formulario: Formulario { sync.organizacion.formulario }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    campo("Nombre", $datos.nombre)
                    campo("Apellido paterno", $datos.paterno)
                    campo("Apellido materno", $datos.materno)
                } header: {
                    Text("Nombre").foregroundStyle(Tema.secundario)
                }
                Section {
                    campo("Nacimiento", $datos.nacimiento, ayuda: "AAAA-MM-DD", teclado: .numbersAndPunctuation)
                    campo("Edad", $datos.edad, teclado: .numberPad)
                    if formulario.entidadNacimiento != .oculto { campo("Entidad de nacimiento", $datos.entidad) }
                    campo("Comunidad", $datos.comunidad)
                    if formulario.municipio != .oculto { campo("Municipio", $datos.municipio) }
                    if formulario.idExterno != .oculto { campo(sync.organizacion.etiquetas.idExterno, $datos.idExterno, mayusculas: true) }
                } footer: {
                    Text("Solo se mandan los campos que cambies.").foregroundStyle(Tema.secundario)
                }
                if let error {
                    Section { Label(error, systemImage: "exclamationmark.triangle.fill").foregroundStyle(Tema.rojo) }
                }
            }
            .navigationTitle("Editar datos")
            .navigationBarTitleDisplayMode(.inline)
            .tint(Tema.rosa)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { cerrar() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(cambios.isEmpty ? "Sin cambios" : "Guardar", action: guardar).disabled(cambios.isEmpty)
                }
            }
            .sensoryFeedback(.success, trigger: guardado)
            #if DEBUG
            .onAppear {
                if ModoCaptura.pantalla == "editar", datos.idExterno.isEmpty { datos.idExterno = "PR-0142"; datos.entidad = "Oaxaca" }
            }
            #endif
        }
    }

    private func campo(_ titulo: String, _ texto: Binding<String>, ayuda: String = "",
                       teclado: UIKeyboardType = .default, mayusculas: Bool = false) -> some View {
        LabeledContent(titulo) {
            TextField(ayuda, text: texto)
                .multilineTextAlignment(.trailing)
                .keyboardType(teclado)
                .textInputAutocapitalization(mayusculas ? .characters : .words)
                .autocorrectionDisabled()
        }
        .frame(minHeight: Tema.toque)
    }

    private func guardar() {
        do {
            try sync.repositorio.actualizar(paciente, campos: cambios, desde: datos)
            guardado = true
            cerrar()
        } catch {
            withAnimation(Tema.resorte) { self.error = error.localizedDescription }
        }
    }
}

/// Lo que se escribe en «Editar datos», y lo que había al abrirla: mientras está abierta puede bajar algo del servidor.
@MainActor
struct EdicionDatos {
    var nombre: String, paterno: String, materno: String, nacimiento: String, edad: String
    var comunidad: String, municipio: String, entidad: String, idExterno: String
    /// La edad con la que se abrió: la de hoy, no la que dijo hace años.
    private let edadInicial: Int?
    let vistos: Paciente.Instantanea
    let version: Int

    init(_ p: Paciente) {
        vistos = p.instantanea; version = p.version
        nombre = p.nombre; paterno = p.apellidoPaterno; materno = p.apellidoMaterno ?? ""
        nacimiento = p.nacimiento ?? ""
        edadInicial = p.nacimiento == nil ? p.edadActual : p.edad
        edad = edadInicial.map(String.init) ?? ""
        comunidad = p.comunidad; municipio = p.municipio ?? ""; entidad = p.entidadNacimiento ?? ""; idExterno = p.idExterno ?? ""
    }

    /// Lo que se cambió. Un campo vaciado no viaja: la API no deja borrar.
    var cambios: [String: ValorCampo] {
        var c: [String: ValorCampo] = [:]
        func texto(_ k: String, _ nuevo: String) {
            let n = nuevo.limpio
            if !n.isEmpty, n != ((vistos[k] ?? nil)?.description ?? "") { c[k] = .texto(n) }
        }
        texto("nombre", nombre); texto("apellidoPaterno", paterno); texto("apellidoMaterno", materno)
        texto("nacimiento", nacimiento); texto("comunidad", comunidad); texto("municipio", municipio)
        texto("entidadNacimiento", entidad); texto("idExterno", idExterno)
        if let n = Int(edad.limpio), n != edadInicial { c["edad"] = .numero(n) }
        return c
    }
}

/// Nombre legible de un campo (bitácora, conflictos y lo que el servidor no aceptó).
@MainActor
enum CampoPaciente {
    /// Cómo le dice la organización a su número. Lo pone `Sincronizador` al cargarla.
    static var idExterno = Organizacion.neutra.etiquetas.idExterno

    /// Para ir a media frase: solo se baja la primera letra, y la etiqueta de la organización se queda como es.
    static func enFrase(_ k: String) -> String {
        let n = nombre(k)
        return k == "idExterno" ? n : n.prefix(1).lowercased() + n.dropFirst()
    }

    static func nombre(_ k: String) -> String {
        switch k {
        case "nombre": "Nombre"
        case "apellidoPaterno": "Apellido paterno"
        case "apellidoMaterno": "Apellido materno"
        case "nacimiento": "Nacimiento"
        case "edad": "Edad"
        case "comunidad": "Comunidad"
        case "municipio": "Municipio"
        case "entidadNacimiento": "Entidad de nacimiento"
        case "idExterno", "idEira": idExterno   // la bitácora de antes del protocolo 1 trae el nombre viejo
        case "edadEn": "Fecha de la edad"
        case "folio": "Folio"
        case "fecha": "Fecha"
        case "tipo": "Tipo"
        case "resultado": "Resultado"
        case "clasificacion": "Clasificación"
        case "conducta": "Conducta"
        case "nota": "Nota"
        case "motivo": "Motivo"
        case "estado": "Estado"
        case "jornada": "Jornada"
        case "etapa": "Etapa"
        case "registradoPor", "registradaPor", "creadaPor": "Quién registró"
        case "version": "Versión del texto"
        case "aceptado": "Fecha de la firma"
        default: k
        }
    }
}
