// Cuadro que aparece al pasar una factura a "Pagada" (Facturas > Emitidas):
// pregunta si querés registrar el cobro como un ingreso en Gastos >
// Movimientos, con todo ya sugerido y editable.
//
// Se usa con await y devuelve:
//   null                      → se cerró sin elegir (la ✕ o Escape): NO se
//                               cambia el estado de la factura.
//   { accion: "solo" }        → marcar como pagada, sin crear movimiento.
//   { accion: "registrar", fecha, conceptoId, origenId, monto, descripcion }
//                             → marcar como pagada Y crear el ingreso.
//
//   const r = await pedirCobro({ resumen, conceptos, origenes, valores });
//
// La moneda NO se elige acá: el movimiento siempre sale en la moneda de la
// factura (se muestra de solo lectura para que se vea qué va a pasar).
//
// Igual que los otros modales, los listeners se enganchan la primera vez
// que se abre y no al arrancar la app, así no necesita un setup() en main.js.

import { initFechaPicker } from './fecha-picker.js';

let resolverActual = null;
let fechaPicker = null;

function cerrar(respuesta) {
  document.getElementById("cobroOverlay").classList.remove("open");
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

function escapar(texto) {
  return String(texto == null ? "" : texto)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function engancharUnaVez() {
  const overlay = document.getElementById("cobroOverlay");
  if (overlay.dataset.listo) return;
  overlay.dataset.listo = "1";

  fechaPicker = initFechaPicker("cobroFecha");

  document.getElementById("cobroClose").addEventListener("click", () => cerrar(null));
  // A propósito NO se cierra al tocar el fondo oscuro: hay campos para
  // editar y un toque de más no tiene que tirar lo que se escribió.

  document.getElementById("cobroSolo").addEventListener("click", () => cerrar({ accion: "solo" }));

  document.getElementById("formCobro").addEventListener("submit", (e) => {
    e.preventDefault();
    cerrar({
      accion: "registrar",
      fecha: document.getElementById("cobroFecha").value,
      conceptoId: Number(document.getElementById("cobroConcepto").value),
      origenId: Number(document.getElementById("cobroOrigen").value),
      monto: Number(document.getElementById("cobroMonto").value),
      descripcion: document.getElementById("cobroDescripcion").value.trim(),
    });
  });
}

function llenarSelect(id, lista, seleccionado, textoVacio) {
  const sel = document.getElementById(id);
  sel.innerHTML = `<option value="">${escapar(textoVacio)}</option>` +
    lista.map(x => `<option value="${escapar(x.id)}">${escapar(x.nombre)}</option>`).join("");
  sel.value = seleccionado !== null && seleccionado !== undefined ? String(seleccionado) : "";
}

// resumen: texto corto de qué factura es ("Factura 20261204 · Afternow").
// conceptos / origenes: listas [{ id, nombre }] ya filtradas por activas.
// valores: { fecha, conceptoId, origenId, monto, descripcion, monedaNombre }
export function pedirCobro({ resumen, conceptos, origenes, valores }) {
  engancharUnaVez();

  document.getElementById("cobroResumen").textContent = resumen || "";
  llenarSelect("cobroConcepto", conceptos, valores.conceptoId, "Elegí un concepto");
  llenarSelect("cobroOrigen", origenes, valores.origenId, "Elegí un origen");
  document.getElementById("cobroMonto").value = valores.monto ?? "";
  document.getElementById("cobroDescripcion").value = valores.descripcion || "";
  document.getElementById("cobroMoneda").value = valores.monedaNombre || "";
  if (fechaPicker) fechaPicker.setDate(valores.fecha, true);
  else document.getElementById("cobroFecha").value = valores.fecha;

  document.getElementById("cobroOverlay").classList.add("open");
  document.addEventListener("keydown", alPresionarTecla);

  return new Promise(resolver => { resolverActual = resolver; });
}
