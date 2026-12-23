// Antes de pintar: ?tema=oscuro fuerza el tema oscuro.
if (new URLSearchParams(location.search).get("tema") === "oscuro") document.documentElement.dataset.tema = "oscuro";
