import SwiftUI

/// Pie discreto: de qué organización es el programa. Sin organización descargada no se muestra nada.
struct MarcaOrganizacion: View {
    @Environment(Sincronizador.self) private var sync

    var body: some View {
        if !sync.organizacion.nombre.isEmpty {
            VStack(spacing: Tema.Espacio.s) {
                // Con sus colores: teñirlo volvería un cuadro liso cualquier logo sin transparencia.
                if let d = sync.logo, let img = UIImage(data: d) {
                    Image(uiImage: img)
                        .resizable().scaledToFit()
                        .frame(maxWidth: 160, maxHeight: 32)
                        .accessibilityHidden(true)   // abajo va el nombre
                }
                Text(sync.organizacion.firma)
                    .font(.caption).foregroundStyle(Tema.secundario)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
        }
    }
}
