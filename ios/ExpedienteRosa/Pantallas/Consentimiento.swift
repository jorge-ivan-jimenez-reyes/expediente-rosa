import PencilKit
import SwiftUI

/// El texto vigente de la organización y el espacio para firmarlo. Sin texto no hay dónde firmar: lo que se firma
/// es exactamente lo que está en pantalla.
struct ConsentimientoYFirma: View {
    var texto: TextoConsentimiento?
    @Binding var firma: FirmaCapturada?
    /// Baja el texto. Lo pone quien usa esta vista, para guardar cuál se mostró.
    var bajar: () async -> Void

    @Environment(Sincronizador.self) private var sync
    @State private var lienzo = PKCanvasView()
    @State private var hayTrazos = false
    @State private var bajando = false

    var body: some View {
        if let texto {
            VStack(alignment: .leading, spacing: Tema.Espacio.m) {
                Text(texto.titulo.nilSiVacio ?? "Consentimiento").font(.seccion).accessibilityAddTraits(.isHeader)
                if texto.ficticio {
                    Label("Texto de prueba. No vale como consentimiento.", systemImage: "exclamationmark.triangle.fill")
                        .font(.nota.weight(.semibold)).foregroundStyle(Tema.ambar)
                }
                ForEach(Array(texto.parrafos.enumerated()), id: \.offset) { _, p in
                    Text(p).font(.cuerpo)
                }
                cuadro
            }
        } else {
            sinTexto
        }
    }

    private var sinTexto: some View {
        VStack(alignment: .leading, spacing: Tema.Espacio.m) {
            Text("Consentimiento").font(.seccion).accessibilityAddTraits(.isHeader)
            Label("Falta el texto de consentimiento de la organización", systemImage: "exclamationmark.triangle.fill")
                .font(.nota.weight(.semibold)).foregroundStyle(Tema.ambar)
            Text("Sin ese texto la paciente no sabría qué firma, así que no se puede dar de alta. Se baja una vez con señal y queda en el teléfono.")
                .font(.cuerpo)
            Button {
                Task { bajando = true; await bajar(); bajando = false }
            } label: {
                Group { if bajando { ProgressView() } else { Text("Bajar ahora") } }
                    .font(.seccion).frame(maxWidth: .infinity, minHeight: Tema.toque)
            }
            .buttonStyle(.glass).tint(Tema.rosa)
            .disabled(!sync.enLinea || bajando)
            if !sync.enLinea { Text("Ahora no hay señal.").font(.nota).foregroundStyle(Tema.secundario) }
        }
    }

    private var cuadro: some View {
        VStack(alignment: .trailing, spacing: Tema.Espacio.s) {
            ZStack(alignment: .bottomLeading) {
                LienzoFirma(lienzo: $lienzo, firma: $firma, hayTrazos: $hayTrazos)
                    .frame(height: 160)
                    .background(Tema.campo, in: .rect(cornerRadius: Tema.Radio.campo))
                    .overlay {
                        RoundedRectangle(cornerRadius: Tema.Radio.campo)
                            .strokeBorder(firma != nil ? Tema.rosa : Tema.secundario.opacity(0.5),
                                          style: StrokeStyle(lineWidth: 1.5, dash: firma != nil ? [] : [6]))
                    }
                if !hayTrazos {
                    Text("Firma de la paciente")
                        .font(.nota).foregroundStyle(Tema.secundario)
                        .padding(Tema.Espacio.m)
                        .allowsHitTesting(false)
                }
            }
            // Con interacción directa el dedo dibuja aunque VoiceOver esté encendido.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(firma != nil ? "Firma capturada" : "Espacio para la firma de la paciente")
            .accessibilityAddTraits(.allowsDirectInteraction)
            if hayTrazos, firma == nil {
                Text(lienzo.drawing.strokes.count > FirmaCapturada.maxTrazos
                     ? "Tiene demasiados trazos y no se puede guardar completa. Bórrala y pide que firme otra vez."
                     : "Muy pequeña: un toque no es una firma.")
                    .font(.nota).foregroundStyle(Tema.ambar)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if hayTrazos {
                Button("Borrar firma", systemImage: "arrow.uturn.backward") {
                    lienzo.drawing = PKDrawing(); firma = nil; hayTrazos = false
                }
                .font(.nota)
                .frame(minHeight: Tema.toque)
                .tint(Tema.rosa)
            }
        }
        .animation(Tema.resorte, value: hayTrazos)
    }
}

/// Lienzo de PencilKit para la firma.
struct LienzoFirma: UIViewRepresentable {
    @Binding var lienzo: PKCanvasView
    @Binding var firma: FirmaCapturada?
    @Binding var hayTrazos: Bool

    func makeUIView(context: Context) -> PKCanvasView {
        lienzo.drawingPolicy = .anyInput
        lienzo.tool = PKInkingTool(.pen, color: .label, width: 3)
        lienzo.backgroundColor = .clear
        lienzo.delegate = context.coordinator
        lienzo.addGestureRecognizer(context.coordinator.conQue)
        return lienzo
    }
    func updateUIView(_ uiView: PKCanvasView, context: Context) {}
    func makeCoordinator() -> Coordinador { Coordinador(firma: $firma, hayTrazos: $hayTrazos) }

    final class Coordinador: NSObject, PKCanvasViewDelegate {
        var firma: Binding<FirmaCapturada?>
        var hayTrazos: Binding<Bool>
        let conQue = ConQueFirma()
        init(firma: Binding<FirmaCapturada?>, hayTrazos: Binding<Bool>) { self.firma = firma; self.hayTrazos = hayTrazos }

        func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
            let hay = !canvasView.drawing.strokes.isEmpty
            if hayTrazos.wrappedValue != hay { hayTrazos.wrappedValue = hay }
            firma.wrappedValue = hay ? FirmaCapturada(canvasView.drawing, lienzo: canvasView.bounds.size, metodo: conQue.metodo) : nil
        }
    }

    /// Solo mira con qué se toca el lienzo. Nunca reconoce nada, así que no le quita el toque a PencilKit.
    final class ConQueFirma: UIGestureRecognizer {
        private(set) var metodo = FirmaCapturada.Metodo.dedo

        init() {
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesEnded = false
        }
        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            metodo = switch touches.first?.type {
            case .pencil: .lapiz
            case .indirectPointer: .mouse
            default: .dedo
            }
            state = .failed
        }
    }
}
