// Cuadro para elegir entre dos o tres caminos, cuando no alcanza con un
// "sí / no" (eso ya lo hace confirmar-modal.js) y cada opción necesita una
// línea que explique qué va a pasar si la elegís.
//
// Se usa con await y devuelve el "id" de la opción tocada, o null si se
// cerró sin elegir (la X, el fondo oscuro o la tecla Escape):
//
//   const modo = await pedirEleccion({ titulo: "...", opciones: [...] });
//   if (!modo) return;
//
// Igual que los otros modales, los listeners se enganchan la primera vez
// que se abre y no al arrancar la app, así no necesita un setup() en
// main.js.

let resolverActual = null;

function cerrar(respuesta) {
  document.getElementById("elegirOverlay").classList.remove("open");
  document.removeEventListener("keydown", alPresionarTecla);
  if (resolverActual) {
    const resolver = resolverActual;
    resolverActual = null;
    resolver(respuesta);
  }
}

function alPresionarTecla(e) {
  if (e.key === "Escape") cerrar(null);
}

function engancharCierre() {
  const overlay = document.getElementById("elegirOverlay");
  if (overlay.dataset.listo) return;
  overlay.dataset.listo = "1";
  document.getElementById("elegirClose").addEventListener("click", () => cerrar(null));
  overlay.addEventListener("click", (e) => { if (e.target === overlay) cerrar(null); });
}

function escapar(texto) {
  return String(texto == null ? "" : texto)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// opciones: [{ id, titulo, detalle }]. "detalle" es la línea chica de abajo,
// la que cuenta la contra de esa opción.
export function pedirEleccion({ titulo, bajada, opciones }) {
  engancharCierre();

  document.getElementById("elegirTitulo").textContent = titulo || "¿Cómo lo querés?";
  const bajadaEl = document.getElementById("elegirBajada");
  bajadaEl.textContent = bajada || "";
  bajadaEl.style.display = bajada ? "block" : "none";

  const caja = document.getElementById("elegirOpciones");
  caja.innerHTML = opciones.map(o => `
    <button type="button" class="elegir-opcion" data-elegir="${escapar(o.id)}">
      <span class="elegir-opcion-titulo">${escapar(o.titulo)}</span>
      <span class="elegir-opcion-detalle">${escapar(o.detalle)}</span>
    </button>`).join("");

  caja.querySelectorAll("[data-elegir]").forEach(boton => {
    boton.addEventListener("click", () => cerrar(boton.dataset.elegir));
  });

  document.getElementById("elegirOverlay").classList.add("open");
  document.addEventListener("keydown", alPresionarTecla);
  const primera = caja.querySelector("[data-elegir]");
  if (primera) primera.focus();

  return new Promise(resolver => { resolverActual = resolver; });
}
