import SwiftUI

/// Lo guardado no abrió. Ocupa toda la pantalla para que nadie capture donde no se va a guardar.
struct AlmacenCerradoView: View {
    var almacen: Almacen
    @State private var intentos = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tema.Espacio.l) {
                Image(systemName: "externaldrive.badge.exclamationmark")
                    .font(.largeTitle).foregroundStyle(Tema.rojo)
                    .accessibilityHidden(true)
                Text("No se pudo abrir lo guardado").font(.largeTitle.bold())
                Text("Lo que capturaste sigue en este teléfono, pero la app no lo puede leer.").font(.cuerpo)
                Tarjeta {
                    Label("No borres la app: se borraría lo que falta mandar.", systemImage: "trash.slash")
                    Label("Captura en papel o en otro teléfono.", systemImage: "square.and.pencil")
                    Label("Libera espacio, reinicia el teléfono e inténtalo otra vez.", systemImage: "arrow.clockwise")
                    Label("Si sigue igual, avisa a coordinación.", systemImage: "phone")
                }
                .font(.cuerpo)
                if let falla = almacen.falla {
                    Tarjeta {
                        DisclosureGroup("Detalle para soporte") {
                            Text(falla).font(.nota.monospaced()).textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, Tema.Espacio.s)
                        }
                        .tint(Tema.rosa)
                    }
                }
            }
            .padding(Tema.Espacio.l)
        }
        .anchoLegible()
        .safeAreaInset(edge: .bottom) {
            BotonPrincipal(titulo: "Intentar otra vez", icono: "arrow.clockwise") {
                almacen.abrir()
                intentos += 1
            }
            .padding(.horizontal, Tema.Espacio.l).padding(.bottom, Tema.Espacio.s)
        }
        .sensoryFeedback(.error, trigger: intentos)
    }
}

/// Lo guardado abre, pero no se pudo pedir que quede cifrado con el teléfono bloqueado. Se dice antes de capturar.
struct SinProteccionView: View {
    var falla: String
    var reintentar: () -> Void
    var seguir: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tema.Espacio.l) {
                Image(systemName: "lock.open.trianglebadge.exclamationmark")
                    .font(.largeTitle).foregroundStyle(Tema.rojo)
                    .accessibilityHidden(true)
                Text("Este teléfono no pudo proteger lo guardado").font(.largeTitle.bold())
                Text("Si alguien lo toma bloqueado, podría leer los datos de las pacientes.").font(.cuerpo)
                Tarjeta {
                    Label("Usa otro teléfono si puedes y avisa a coordinación.", systemImage: "phone")
                    Label("No borres la app: se borraría lo que falta mandar.", systemImage: "trash.slash")
                }
                .font(.cuerpo)
                Text(falla).font(.nota.monospaced()).foregroundStyle(Tema.secundario)
                Button("Seguir en este teléfono", action: seguir).font(.cuerpo).frame(minHeight: Tema.toque).tint(Tema.rosa)
            }
            .padding(Tema.Espacio.l)
        }
        .anchoLegible()
        .safeAreaInset(edge: .bottom) {
            BotonPrincipal(titulo: "Intentar otra vez", icono: "arrow.clockwise", accion: reintentar)
                .padding(.horizontal, Tema.Espacio.l).padding(.bottom, Tema.Espacio.s)
        }
    }
}
