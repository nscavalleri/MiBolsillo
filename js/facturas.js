// Facturas > Facturar: armar y emitir una factura.
//
// LA IDEA CENTRAL, que conviene entender antes de tocar nada:
//
// Una factura emitida NO guarda los datos del cliente ni los tuyos. Guarda
// a que VERSION de cada cosa apuntaba el dia que se emitio
// (clientes_versiones, emisor_versiones, metodos_pago_versiones). Por eso
// regenerar una factura de hace cinco años devuelve exactamente la que
// mandaste, aunque desde entonces te hayas mudado o el cliente haya
// cambiado de direccion. Ver la entrada 57 del CONTEXTO.
//
// Consecuencia practica: la funcion que dibuja el papel (dibujarFactura)
// recibe SIEMPRE versiones, nunca fichas. La vista previa le pasa las
// versiones vigentes hoy; "Emitidas" le va a pasar las que quedaron
// guardadas. Es el mismo codigo, asi que lo que se ve en la vista previa
// es exactamente lo que se va a poder regenerar despues.
//
// Como se calcula (verificado contra las facturas reales de Nadia):
//   base imponible = suma de (precio unitario x cantidad) de cada linea
//   IVA  = base x iva%    (suma)
//   IRPF = base x irpf%   (resta)
//   total = base + IVA - IRPF
// Los dos impuestos se calculan sobre la BASE, nunca uno sobre el otro.

import { state } from './state.js';
import { getClient } from './config.js';
import { cargarTodo } from './data-service.js';
import { initFechaPicker, fechaHoyISO } from './fecha-picker.js';
import { avisarError } from './aviso-modal.js';
import { pedirConfirmacion } from './confirmar-modal.js';
import { pedirEleccion } from './elegir-modal.js';
import { nombreCliente, nombreMetodoPago, escaparTexto, nombreDePais } from './facturas-config.js';
import { nombreArchivo, imprimirConNombre } from './factura-descarga.js';

// Las lineas de la factura que se esta armando viven solo en memoria hasta
// que se toca "Generar factura". No se guardan en Supabase a medio hacer:
// una factura a medias no es una factura.
let lineas = [{ concepto: "", precio: "", cantidad: "" }];
let fpEmision = null, fpOperacion = null, fpVencimiento = null;

// Si no es null, el formulario está armando una RECTIFICACIÓN: una factura
// nueva que reemplaza a otra. { id, numero } son los de la factura que se
// rectifica. Mientras tanto la vieja NO se toca: se anula recién cuando se
// confirma la emisión de la nueva, y las dos cosas pasan juntas en la base
// (función rectificar_factura, Claude outputs/facturas-rectificar.sql). Si
// se cancela, se sale de este modo y no cambió nada.
let rectificando = null;

// ============================================================
// NUMERACION
//
// "20260001" = año + correlativo de 4 digitos. El correlativo arranca de
// nuevo en 1 cada 1 de enero, a pedido de Nadia.
//
// El numero se calcula al GENERAR, no al abrir la pantalla: si se calculara
// antes y se dejara la pantalla abierta, dos facturas podrian salir con el
// mismo numero. Igual la base tiene unique(anio, correlativo) como red.
//
// Desde la entrada 64 el numero DEFINITIVO lo asigna la base al emitir (la
// funcion emitir_factura). Esta cuenta, hecha con lo que el navegador tiene
// cargado, solo sirve para mostrar el numero en la vista previa y en el
// cuadro de "¿Emitir esta factura?".
// ============================================================

function proximoNumero(anio) {
  const delAnio = state.facturas.filter(f => Number(f.anio) === Number(anio));
  const ultimo = delAnio.reduce((max, f) => Math.max(max, Number(f.correlativo) || 0), 0);
  return ultimo + 1;
}

function formatoNumero(anio, correlativo) {
  return String(anio) + String(correlativo).padStart(4, "0");
}

// ============================================================
// FECHAS
// ============================================================

function ultimoDiaDelMesAnterior() {
  const hoy = new Date();
  // El dia 0 de un mes es el ultimo del mes anterior.
  const d = new Date(hoy.getFullYear(), hoy.getMonth(), 0);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

function sumarDias(iso, dias) {
  const [a, m, d] = iso.split("-").map(Number);
  const f = new Date(a, m - 1, d + Number(dias || 0));
  return f.getFullYear() + "-" + String(f.getMonth() + 1).padStart(2, "0") + "-" + String(f.getDate()).padStart(2, "0");
}

function fechaLegible(iso) {
  if (!iso) return "";
  const [a, m, d] = String(iso).split("-");
  return `${d}/${m}/${a}`;
}

// ============================================================
// IMPORTES
// ============================================================

// "useGrouping: always" a propósito: en español, por defecto, los números
// de CUATRO dígitos no llevan punto de miles (4725,00 en vez de 4.725,00).
// En un importe eso se lee peor y no es lo que mostraban las facturas que
// Nadia venía usando, así que se fuerza el punto siempre.
const nEur = new Intl.NumberFormat("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always" });
const nCant = new Intl.NumberFormat("es-ES", { minimumFractionDigits: 0, maximumFractionDigits: 2, useGrouping: "always" });

// El símbolo sale de la moneda elegida, no está fijo en euros. Si la
// moneda no tiene símbolo cargado (Configuración > Monedas), se usa su
// nombre: mejor "1.000,00 Oro" que un importe pelado.
export function simboloDeMoneda(monedaId) {
  const m = state.monedas.find(x => String(x.id) === String(monedaId));
  if (!m) return "";
  return (m.simbolo && m.simbolo.trim()) ? m.simbolo.trim() : m.nombre;
}

// "imp" por importe. El símbolo va SIEMPRE explícito: así la función que
// dibuja el papel usa el de la factura y no el que esté elegido en el
// formulario en ese momento.
function imp(n, simbolo) { return nEur.format(redondear(n)) + " " + simbolo; }

// Se redondea a dos decimales en CADA paso, no solo al final: es lo que
// hace cualquier factura, y asi la suma que se imprime cuadra con los
// numeros que se imprimen. Si se redondeara solo al final, la base podria
// decir 100,00 y el total salir de 99,995.
function redondear(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function totalLinea(l) {
  const p = Number(String(l.precio).replace(",", "."));
  const c = Number(String(l.cantidad).replace(",", "."));
  if (!Number.isFinite(p) || !Number.isFinite(c)) return 0;
  return redondear(p * c);
}

// Devuelve todos los importes de la factura de una sola vez, para que la
// pantalla, la vista previa y lo que se guarda usen EXACTAMENTE la misma
// cuenta. Si alguna vez no cuadran, es que alguien dejo de llamar a esto.
export function calcularImportes(lineasFactura, ivaPct, irpfPct) {
  const base = redondear(lineasFactura.reduce((s, l) => s + totalLinea(l), 0));
  const importeIva  = ivaPct  === null || ivaPct  === undefined ? 0 : redondear(base * Number(ivaPct)  / 100);
  const importeIrpf = irpfPct === null || irpfPct === undefined ? 0 : redondear(base * Number(irpfPct) / 100);
  return { base, importeIva, importeIrpf, total: redondear(base + importeIva - importeIrpf) };
}

// ============================================================
// LA PANTALLA
// ============================================================

function ivaElegido() {
  if (!document.getElementById("facturaIvaCheck").checked) return null;
  const v = Number(document.getElementById("facturaIvaPct").value);
  return Number.isFinite(v) ? v : null;
}

function irpfElegido() {
  if (!document.getElementById("facturaIrpfCheck").checked) return null;
  const v = Number(document.getElementById("facturaIrpfPct").value);
  return Number.isFinite(v) ? v : null;
}

// Cada línea se dibuja como un bloque, no como una fila de tabla: el
// concepto necesita todo el ancho para poder leer lo que se escribe (en
// una tabla de cuatro columnas quedaba un campo de dos centímetros), y los
// tres números van debajo. De paso funciona bien en el celular, donde una
// tabla de cuatro columnas no entra.
function dibujarLineas() {
  const cont = document.getElementById("listaLineas");
  if (!cont) return;
  const sim = simboloElegido();

  cont.innerHTML = lineas.map((l, i) => `
    <div class="linea-factura">
      <input type="text" class="linea-concepto" data-linea="${i}" data-campo="concepto"
             value="${escaparTexto(l.concepto)}" placeholder="Concepto — ej: Servicios de QA" />
      <div class="linea-numeros">
        <div class="linea-campo">
          <label for="lineaPrecio${i}">Precio unitario</label>
          <input type="number" id="lineaPrecio${i}" step="0.01" min="0"
                 data-linea="${i}" data-campo="precio" value="${escaparTexto(l.precio)}" placeholder="0.00" />
        </div>
        <div class="linea-campo">
          <label for="lineaCantidad${i}">Cantidad</label>
          <input type="number" id="lineaCantidad${i}" step="0.01" min="0"
                 data-linea="${i}" data-campo="cantidad" value="${escaparTexto(l.cantidad)}" placeholder="0" />
        </div>
        <div class="linea-campo">
          <span class="linea-etiqueta">Total</span>
          <span class="linea-total">${imp(totalLinea(l), sim)}</span>
        </div>
        <button type="button" class="icon-btn linea-borrar" data-borrar-linea="${i}" title="Quitar línea">🗑</button>
      </div>
    </div>`).join("");

  // Se re-enganchan los listeners en cada dibujo porque innerHTML los pisa
  // (es el patrón de toda la app). Se escucha "input" y no "change" para
  // que el total se actualice mientras escribís.
  cont.querySelectorAll("input[data-linea]").forEach(input => {
    input.addEventListener("input", () => {
      const i = Number(input.dataset.linea);
      lineas[i][input.dataset.campo] = input.value;
      // Solo se repinta el total de esa línea y el resumen: si se redibujara
      // todo se perdería el foco y no se podría tipear.
      const celda = input.closest(".linea-factura").querySelector(".linea-total");
      if (celda) celda.textContent = imp(totalLinea(lineas[i]), simboloElegido());
      dibujarTotales();
    });
  });

  cont.querySelectorAll("[data-borrar-linea]").forEach(btn => {
    btn.addEventListener("click", () => {
      // Siempre queda al menos una línea: una factura sin ninguna no se
      // puede emitir, y sin ninguna no habría dónde escribir.
      if (lineas.length === 1) { lineas = [{ concepto: "", precio: "", cantidad: "" }]; }
      else { lineas.splice(Number(btn.dataset.borrarLinea), 1); }
      dibujarLineas();
      dibujarTotales();
    });
  });
}

function dibujarTotales() {
  const el = document.getElementById("facturaTotales");
  if (!el) return;
  const { base, importeIva, importeIrpf, total } = calcularImportes(lineas, ivaElegido(), irpfElegido());
  const iva = ivaElegido(), irpf = irpfElegido();
  const sim = simboloElegido();

  el.innerHTML = `
    <div class="total-fila"><span>Base imponible</span><span>${imp(base, sim)}</span></div>
    ${iva  !== null ? `<div class="total-fila"><span>IVA ${nCant.format(iva)} % de ${imp(base, sim)}</span><span>${imp(importeIva, sim)}</span></div>` : ""}
    ${irpf !== null ? `<div class="total-fila"><span>IRPF ${nCant.format(irpf)} % de ${imp(base, sim)}</span><span>-${imp(importeIrpf, sim)}</span></div>` : ""}
    <div class="total-fila total-final"><span>Total</span><span>${imp(total, sim)}</span></div>`;
}

// La moneda elegida en el formulario. Si todavía no se dibujó el combo,
// cae en la de por defecto de Otros.
function monedaElegida() {
  const sel = document.getElementById("facturaMoneda");
  const v = sel && sel.value ? sel.value : state.configuracionFacturas.moneda_defecto_id;
  return v === null || v === undefined || v === "" ? null : Number(v);
}

function simboloElegido() { return simboloDeMoneda(monedaElegida()); }

function poblarMonedas() {
  const sel = document.getElementById("facturaMoneda");
  if (!sel || document.activeElement === sel) return;
  const previo = sel.value;
  const activas = state.monedas.filter(m => m.activo);
  sel.innerHTML = activas.length === 0
    ? `<option value="">No hay monedas activas</option>`
    : activas.map(m => {
        const sim = (m.simbolo && m.simbolo.trim()) ? ` (${escaparTexto(m.simbolo.trim())})` : "";
        return `<option value="${m.id}">${escaparTexto(m.nombre)}${sim}</option>`;
      }).join("");
  const defecto = state.configuracionFacturas.moneda_defecto_id;
  sel.value = previo || (defecto !== null && defecto !== undefined ? String(defecto) : "");
}

function poblarClientes() {
  const sel = document.getElementById("facturaCliente");
  if (!sel || document.activeElement === sel) return;
  const previo = sel.value;
  const activos = state.clientes.filter(c => c.activo);
  sel.innerHTML = activos.length === 0
    ? `<option value="">No hay clientes activos</option>`
    : `<option value="">Elegí un cliente...</option>` +
      activos.map(c => `<option value="${c.id}">${escaparTexto(nombreCliente(c))}</option>`).join("");
  if (previo) sel.value = previo;
}

function poblarMetodos() {
  const sel = document.getElementById("facturaMetodo");
  if (!sel || document.activeElement === sel) return;
  const previo = sel.value;
  const activos = state.metodosPago.filter(m => m.activo);
  sel.innerHTML = activos.length === 0
    ? `<option value="">No hay métodos de pago activos</option>`
    : activos.map(m => `<option value="${m.id}">${escaparTexto(nombreMetodoPago(m))}</option>`).join("");
  const defecto = state.configuracionFacturas.metodo_pago_defecto_id;
  sel.value = previo || (defecto !== null && defecto !== undefined ? String(defecto) : "");
}

export function renderFacturar() {
  const el = document.getElementById("facturaNumero");
  if (!el) return;

  const anio = new Date().getFullYear();
  el.textContent = formatoNumero(anio, proximoNumero(anio));

  poblarClientes();
  poblarMonedas();
  poblarMetodos();
  dibujarLineas();
  dibujarTotales();
  pintarModoRectificacion();

  // Los porcentajes sugeridos salen de Otros, pero solo se pisan si el
  // campo está vacío o deshabilitado: si Nadia puso un 10% a mano para esta
  // factura, un cargarTodo() de otra pantalla no se lo puede borrar.
  const iva = document.getElementById("facturaIvaPct");
  const irpf = document.getElementById("facturaIrpfPct");
  if (iva && iva.disabled) iva.value = state.configuracionFacturas.iva_defecto ?? 21;
  if (irpf && irpf.disabled) irpf.value = state.configuracionFacturas.irpf_defecto ?? 15;
}

// Muestra u oculta el aviso de "estás rectificando…" y ajusta el título y
// el botón de emitir. Se llama cada vez que cambia el modo y también desde
// renderFacturar(), porque cargarTodo() lo vuelve a llamar.
function pintarModoRectificacion() {
  const banner = document.getElementById("rectificandoBanner");
  if (!banner) return;
  banner.style.display = rectificando ? "block" : "none";
  if (rectificando) document.getElementById("rectificandoNumero").textContent = rectificando.numero;
  const titulo = document.getElementById("tituloFacturar");
  if (titulo) titulo.textContent = rectificando ? "Rectificar la factura " + rectificando.numero : "Nueva factura";
  const btn = document.getElementById("btnGenerarFactura");
  if (btn) btn.textContent = rectificando ? "Emitir la rectificación" : "Generar factura";
}

// Arma la lista de "lo que cambió" entre la factura que se rectifica y la
// nueva que se está por emitir, para mostrarla en el cuadro de confirmación.
// Devuelve renglones ya escapados (listos para meter en el HTML del cuadro);
// una lista vacía significa que no se cambió nada.
//
// Las líneas se comparan por contenido, no por posición: primero se descartan
// las que quedaron idénticas, y de lo que sobra se arman las "modificadas"
// (se emparejan en orden) y las agregadas o eliminadas. Así sacar una línea
// del medio no hace parecer que cambiaron todas las de abajo.
function detalleDeCambios(anterior, datos, totalNuevo) {
  const E = escaparTexto;
  const num = x => Number(String(x).replace(",", "."));
  const simAnt = simboloDeMoneda(anterior.moneda_id);
  const simNue = simboloDeMoneda(datos.monedaId);
  const cambios = [];

  // Cliente (la nueva sale con la versión de HOY de los datos del cliente)
  const cliAnt = state.clientesVersiones.find(v => String(v.id) === String(anterior.cliente_version_id));
  if (cliAnt && String(cliAnt.cliente_id) !== String(datos.cliente.cliente_id)) {
    cambios.push(`Cliente: ${E(cliAnt.nombre_legal)} → ${E(datos.cliente.nombre_legal)}`);
  } else if (cliAnt && String(cliAnt.id) !== String(datos.cliente.id)) {
    cambios.push(`Datos de ${E(datos.cliente.nombre_legal)}: la nueva sale con los datos actuales del cliente, que cambiaron desde la factura original`);
  }

  if (String(anterior.moneda_id) !== String(datos.monedaId)) {
    cambios.push(`Moneda: ${E(simAnt)} → ${E(simNue)}`);
  }

  if (anterior.fecha_operacion !== datos.fechaOperacion) {
    cambios.push(`Fecha de operación: ${fechaLegible(anterior.fecha_operacion)} → ${fechaLegible(datos.fechaOperacion)}`);
  }
  if (anterior.fecha_vencimiento !== datos.fechaVencimiento) {
    cambios.push(`Vencimiento: ${fechaLegible(anterior.fecha_vencimiento)} → ${fechaLegible(datos.fechaVencimiento)}`);
  }

  // Líneas
  const antiguas = state.facturasLineas
    .filter(l => String(l.factura_id) === String(anterior.id))
    .slice().sort((a, b) => Number(a.orden) - Number(b.orden))
    .map(l => ({ concepto: String(l.concepto).trim(), precio: num(l.precio_unitario), cantidad: num(l.cantidad) }));
  const nuevas = datos.lineas
    .map(l => ({ concepto: String(l.concepto).trim(), precio: num(l.precio), cantidad: num(l.cantidad) }));
  const igual = (a, b) => a.concepto === b.concepto && a.precio === b.precio && a.cantidad === b.cantidad;
  const sobranAntiguas = antiguas.slice();
  const sobranNuevas = [];
  nuevas.forEach(n => {
    const i = sobranAntiguas.findIndex(a => igual(a, n));
    if (i >= 0) sobranAntiguas.splice(i, 1); else sobranNuevas.push(n);
  });
  const pares = Math.min(sobranAntiguas.length, sobranNuevas.length);
  for (let i = 0; i < pares; i++) {
    const a = sobranAntiguas[i], n = sobranNuevas[i];
    const partes = [];
    if (a.concepto !== n.concepto) partes.push(`ahora dice "${E(n.concepto)}"`);
    if (a.precio !== n.precio) partes.push(`precio ${imp(a.precio, simAnt)} → ${imp(n.precio, simNue)}`);
    if (a.cantidad !== n.cantidad) partes.push(`cantidad ${nCant.format(a.cantidad)} → ${nCant.format(n.cantidad)}`);
    cambios.push(`Línea "${E(a.concepto)}": ${partes.join("; ")}`);
  }
  sobranAntiguas.slice(pares).forEach(a =>
    cambios.push(`Línea eliminada: "${E(a.concepto)}" (${imp(a.precio, simAnt)} × ${nCant.format(a.cantidad)})`));
  sobranNuevas.slice(pares).forEach(n =>
    cambios.push(`Línea agregada: "${E(n.concepto)}" (${imp(n.precio, simNue)} × ${nCant.format(n.cantidad)})`));

  // Impuestos
  const pct = v => (v === null || v === undefined) ? "no lleva" : nCant.format(Number(v)) + " %";
  const mismo = (a, b) => (a === null || a === undefined) ? (b === null || b === undefined) : (b !== null && b !== undefined && Number(a) === Number(b));
  if (!mismo(anterior.iva_pct, datos.ivaPct)) cambios.push(`IVA: ${pct(anterior.iva_pct)} → ${pct(datos.ivaPct)}`);
  if (!mismo(anterior.irpf_pct, datos.irpfPct)) cambios.push(`IRPF: ${pct(anterior.irpf_pct)} → ${pct(datos.irpfPct)}`);

  // Método de pago (se compara el método, no su versión)
  const metAnt = anterior.metodo_pago_version_id
    ? state.metodosPagoVersiones.find(v => String(v.id) === String(anterior.metodo_pago_version_id)) || null
    : null;
  const idAnt = metAnt ? String(metAnt.metodo_pago_id) : null;
  const idNue = datos.metodo ? String(datos.metodo.metodo_pago_id) : null;
  if (idAnt !== idNue) {
    cambios.push(`Método de pago: ${E(nombreMetodoPago(metAnt) || "no incluido")} → ${E(nombreMetodoPago(datos.metodo) || "no incluido")}`);
  }

  // Notas
  const corto = t => { t = String(t || "").trim().replace(/\s+/g, " "); return t ? (t.length > 60 ? t.slice(0, 60) + "…" : t) : "(sin notas)"; };
  if (String(anterior.notas || "").trim() !== String(datos.notas || "").trim()) {
    cambios.push(`Notas: ${E(corto(anterior.notas))} → ${E(corto(datos.notas))}`);
  }

  // Total, siempre al final
  if (Number(anterior.total) !== Number(totalNuevo) || String(anterior.moneda_id) !== String(datos.monedaId)) {
    cambios.push(`<strong>Total: ${imp(Number(anterior.total), simAnt)} → ${imp(totalNuevo, simNue)}</strong>`);
  }

  return cambios;
}

// La factura que otra vino a reemplazar, o null.
function facturaOriginal(id) {
  return state.facturas.find(x => String(x.id) === String(id)) || null;
}

// ============================================================
// EL PAPEL
//
// Recibe VERSIONES, no fichas: ver el comentario del principio. La vista
// previa le pasa las vigentes hoy; "Emitidas" le va a pasar las guardadas.
// ============================================================

function bloqueDireccion(v) {
  const linea3 = [v.codigo_postal, v.ciudad].filter(Boolean).join(" ");
  const linea4 = [v.adicional, nombreDePais(v.pais_id)].filter(Boolean).join(", ");
  return [v.direccion, linea3, linea4].filter(Boolean)
    .map(x => `<div>${escaparTexto(x)}</div>`).join("");
}

export function dibujarFactura(datos) {
  const { numero, fechaEmision, fechaOperacion, fechaVencimiento,
          emisor, cliente, metodo, lineas: lns, ivaPct, irpfPct, notas, monedaId, importes, rectifica } = datos;
  // Si vienen importes guardados (una factura ya emitida), mandan ellos.
  // Recalcular daría lo mismo hoy, pero si algún día cambiara la forma de
  // redondear, una factura vieja tiene que seguir diciendo lo que decía el
  // día que se emitió.
  const { base, importeIva, importeIrpf, total } = importes || calcularImportes(lns, ivaPct, irpfPct);
  // El símbolo de ESTA factura, no el que esté elegido en el formulario.
  const sim = simboloDeMoneda(monedaId);

  return `
  <div class="factura-papel">
    <div class="factura-cabecera">
      <div class="factura-emisor-nombre">${escaparTexto(emisor.nombre)}</div>
      <div class="factura-titulo">
        <div class="factura-titulo-chico">Factura</div>
        <div class="factura-titulo-numero">${escaparTexto(numero)}</div>
        ${rectifica ? `<div class="factura-rectifica">Rectifica a la factura ${escaparTexto(rectifica)}</div>` : ""}
      </div>
    </div>

    <div class="factura-chips">
      <span class="factura-chip">Emisión: ${fechaLegible(fechaEmision)}</span>
      <span class="factura-chip">Operación: ${fechaLegible(fechaOperacion)}</span>
      <span class="factura-chip">Vencimiento: ${fechaLegible(fechaVencimiento)}</span>
    </div>

    <div class="factura-partes">
      <div class="factura-parte">
        <div class="factura-parte-titulo">Proveedor</div>
        <div class="factura-parte-nombre">${escaparTexto(emisor.nombre)}</div>
        <div>${escaparTexto(emisor.id_fiscal)}</div>
        ${bloqueDireccion(emisor)}
      </div>
      <div class="factura-parte factura-parte-derecha">
        <div class="factura-parte-titulo">Cliente</div>
        <div class="factura-parte-nombre">${escaparTexto(cliente.nombre_legal)}</div>
        <div>${escaparTexto(cliente.id_fiscal)}</div>
        ${bloqueDireccion(cliente)}
      </div>
    </div>

    <table class="factura-tabla">
      <thead><tr>
        <th>Concepto</th><th>Precio unitario</th><th>Cantidad</th><th>Total</th>
      </tr></thead>
      <tbody>${lns.map(l => `
        <tr>
          <td>${escaparTexto(l.concepto)}</td>
          <td>${imp(Number(String(l.precio).replace(",", ".")) || 0, sim)}</td>
          <td>${nCant.format(Number(String(l.cantidad).replace(",", ".")) || 0)}</td>
          <td>${imp(totalLinea(l), sim)}</td>
        </tr>`).join("")}</tbody>
    </table>

    <div class="factura-cierre">
      <div class="factura-notas">
        ${notas ? `<div class="factura-notas-titulo">Notas</div><div>${escaparTexto(notas).replace(/\n/g, "<br>")}</div>` : ""}
        ${metodo ? `
          <div class="factura-notas-titulo">Método de pago</div>
          <div>${escaparTexto(metodo.tipo === "efectivo" ? "Efectivo" : metodo.banco || "")}</div>
          ${metodo.tipo === "efectivo" ? "" : `<div>Titular: ${escaparTexto(emisor.nombre)}</div>`}
          ${metodo.datos ? `<div>${escaparTexto(metodo.datos).replace(/\n/g, "<br>")}</div>` : ""}` : ""}
      </div>

      <div class="factura-importes">
        <div class="total-fila"><span>Base imponible</span><span>${imp(base, sim)}</span></div>
        ${ivaPct  !== null && ivaPct  !== undefined ? `<div class="total-fila"><span>IVA ${nCant.format(ivaPct)} % de ${imp(base, sim)}</span><span>${imp(importeIva, sim)}</span></div>` : ""}
        ${irpfPct !== null && irpfPct !== undefined ? `<div class="total-fila"><span>IRPF ${nCant.format(irpfPct)} % de ${imp(base, sim)}</span><span>-${imp(importeIrpf, sim)}</span></div>` : ""}
        <div class="factura-total-final">Total: ${imp(total, sim)}</div>
      </div>
    </div>
  </div>`;
}

// Junta lo que hay en pantalla en el formato que espera dibujarFactura().
// Devuelve null y avisa si falta algo imprescindible.
function datosDePantalla({ numero }) {
  const emisor = state.emisorVersiones.length ? state.emisorVersiones[state.emisorVersiones.length - 1] : null;
  if (!emisor) { avisarError("Todavía no cargaste tus datos fiscales. Andá a Facturas > Configuración > Mis datos fiscales.", "Faltan datos"); return null; }

  const clienteId = document.getElementById("facturaCliente").value;
  if (!clienteId) { avisarError("Elegí a quién le facturás.", "Faltan datos"); return null; }
  const versiones = state.clientesVersiones.filter(v => String(v.cliente_id) === String(clienteId));
  const cliente = versiones.length ? versiones[versiones.length - 1] : null;
  if (!cliente) { avisarError("Ese cliente no tiene datos guardados. Abrilo en Clientes, guardalo de nuevo y volvé a intentar.", "Faltan datos"); return null; }

  const utiles = lineas.filter(l => String(l.concepto).trim() !== "" && totalLinea(l) !== 0);
  if (utiles.length === 0) { avisarError("Cargá al menos una línea con concepto, precio y cantidad.", "Faltan datos"); return null; }

  let metodo = null;
  if (document.getElementById("facturaMetodoCheck").checked) {
    const metodoId = document.getElementById("facturaMetodo").value;
    const vs = state.metodosPagoVersiones.filter(v => String(v.metodo_pago_id) === String(metodoId));
    metodo = vs.length ? vs[vs.length - 1] : null;
    if (!metodo) { avisarError("Ese método de pago no tiene datos guardados. Abrilo en Otros, guardalo de nuevo y volvé a intentar.", "Faltan datos"); return null; }
  }

  const monedaId = monedaElegida();
  if (!monedaId) { avisarError("Elegí en qué moneda facturás.", "Faltan datos"); return null; }

  return {
    numero,
    monedaId,
    fechaEmision:     document.getElementById("facturaEmision").value,
    fechaOperacion:   document.getElementById("facturaOperacion").value,
    fechaVencimiento: document.getElementById("facturaVencimiento").value,
    emisor, cliente, metodo,
    lineas: utiles,
    ivaPct: ivaElegido(),
    irpfPct: irpfElegido(),
    notas: document.getElementById("facturaNotas").value.trim(),
    rectifica: rectificando ? rectificando.numero : null,
  };
}

// "aviso" es el renglón verde de "factura emitida". Va DENTRO del cuadro de
// la vista previa y no como cartel aparte: un cartel encima taparía
// justamente la factura que se acaba de emitir y habría que cerrar dos
// cosas para poder bajarla.
// "nombre" es el nombre con el que se va a proponer guardar el archivo
// ("20261204 - Afternow"). Queda anotado en el cuadro y lo lee el botón
// "Descargar" de arriba; ver imprimirConNombre en js/factura-descarga.js.
// El nombre del archivo sale de la fecha de emisión, el número y el
// cliente: por ejemplo "20261204 - 20260012 - Afternow". Se usa el nombre
// de HOY del cliente (el comercial si tiene, que es el corto) y no el de la
// versión: el nombre del archivo es una etiqueta para encontrarlo, no un
// dato de la factura. Lo que se imprime adentro sigue saliendo de la
// versión guardada.
function nombreDeEstaFactura(datos) {
  const version = datos.cliente || {};
  const ficha = state.clientes.find(c => String(c.id) === String(version.cliente_id));
  return nombreArchivo(datos.fechaEmision, datos.numero, nombreCliente(ficha) || version.nombre_legal);
}

function abrirPreview(html, aviso, nombre) {
  const papel = document.getElementById("facturaPapel");
  papel.innerHTML = html;
  papel.dataset.nombre = nombre || "Factura";
  const el = document.getElementById("previewAviso");
  el.textContent = aviso || "";
  el.style.display = aviso ? "block" : "none";
  document.getElementById("previewOverlay").classList.add("open");
}

function cerrarPreview() {
  document.getElementById("previewOverlay").classList.remove("open");
}

// ============================================================

export function setupFacturar() {
  const btnGenerar = document.getElementById("btnGenerarFactura");
  if (!btnGenerar) return;

  fpEmision     = initFechaPicker("facturaEmision");
  fpOperacion   = initFechaPicker("facturaOperacion");
  fpVencimiento = initFechaPicker("facturaVencimiento");

  // Valores de arranque. La emisión es hoy; la operación, el último día del
  // mes anterior (es lo que Nadia factura: el mes que termino); el
  // vencimiento, hoy + los días configurados en Otros.
  const ponerFecha = (fp, id, valor) => {
    if (fp) fp.setDate(valor, false);
    else document.getElementById(id).value = valor;
  };
  const hoy = fechaHoyISO();
  ponerFecha(fpEmision, "facturaEmision", hoy);
  ponerFecha(fpOperacion, "facturaOperacion", ultimoDiaDelMesAnterior());
  ponerFecha(fpVencimiento, "facturaVencimiento", sumarDias(hoy, state.configuracionFacturas.dias_vencimiento ?? 15));

  document.getElementById("btnAgregarLinea").addEventListener("click", () => {
    lineas.push({ concepto: "", precio: "", cantidad: "" });
    dibujarLineas();
  });

  // Tildar el impuesto habilita su campo y le pone el valor sugerido de
  // Otros; destildarlo lo deshabilita pero NO lo borra, así volver a
  // tildarlo no obliga a escribirlo de nuevo.
  const engancharImpuesto = (idCheck, idPct, claveDefecto, porDefecto) => {
    const chk = document.getElementById(idCheck);
    const pct = document.getElementById(idPct);
    chk.addEventListener("change", () => {
      pct.disabled = !chk.checked;
      if (chk.checked && pct.value === "") pct.value = state.configuracionFacturas[claveDefecto] ?? porDefecto;
      dibujarTotales();
    });
    pct.addEventListener("input", dibujarTotales);
  };
  engancharImpuesto("facturaIvaCheck", "facturaIvaPct", "iva_defecto", 21);
  engancharImpuesto("facturaIrpfCheck", "facturaIrpfPct", "irpf_defecto", 15);

  // Cambiar de moneda repinta todos los importes: el número no cambia,
  // pero el símbolo que lo acompaña sí.
  document.getElementById("facturaMoneda").addEventListener("change", () => {
    dibujarLineas();
    dibujarTotales();
  });

  const chkMetodo = document.getElementById("facturaMetodoCheck");
  chkMetodo.addEventListener("change", () => {
    document.getElementById("facturaMetodo").disabled = !chkMetodo.checked;
  });

  // "+ Nuevo" al lado del cliente abre el mismo modal de Clientes. No se
  // duplica el formulario: cuando se guarda, cargarTodo() repuebla el
  // combo y el cliente nuevo ya está para elegir.
  document.getElementById("btnNuevoClienteDesdeFactura").addEventListener("click", () => {
    const btn = document.getElementById("btnNuevoCliente");
    if (btn) btn.click();
  });

  document.getElementById("btnLimpiarFactura").addEventListener("click", limpiarFormulario);

  // Cancelar una rectificación: no se generó nada ni se anuló nada, así que
  // alcanza con vaciar el formulario y volver al listado.
  document.getElementById("btnCancelarRectificacion").addEventListener("click", () => {
    limpiarFormulario();
    irASolapa("emitidas");
  });

  document.getElementById("previewClose").addEventListener("click", cerrarPreview);
  document.getElementById("previewOverlay").addEventListener("click", (e) => {
    if (e.target.id === "previewOverlay") cerrarPreview();
  });
  document.getElementById("btnImprimirFactura").addEventListener("click", () => {
    imprimirConNombre(document.getElementById("facturaPapel").dataset.nombre);
  });

  document.getElementById("btnPreviewFactura").addEventListener("click", () => {
    const anio = new Date().getFullYear();
    const datos = datosDePantalla({ numero: formatoNumero(anio, proximoNumero(anio)) });
    if (!datos) return;
    abrirPreview(dibujarFactura(datos), null, nombreDeEstaFactura(datos));
  });

  btnGenerar.addEventListener("click", async () => {
    const anio = new Date().getFullYear();
    const correlativo = proximoNumero(anio);
    const numero = formatoNumero(anio, correlativo);
    const datos = datosDePantalla({ numero });
    if (!datos) return;

    const { base, importeIva, importeIrpf, total } = calcularImportes(datos.lineas, datos.ivaPct, datos.irpfPct);

    // --- Rectificación: se valida con lo que hay cargado y se pregunta ---
    let anterior = null;
    let eliminarMovimiento = false;
    // Solo se completa si Nadia elige corregir el importe del ingreso; con
    // null, la base lo deja como estaba.
    let montoMovimiento = null;
    if (rectificando) {
      anterior = facturaOriginal(rectificando.id);
      if (!anterior) {
        avisarError("No se encontró la factura " + rectificando.numero + ". Cancelá la rectificación, recargá la página y volvé a empezar.", "No se puede rectificar");
        return;
      }
      if ((anterior.estado || "pendiente") === "anulada" || state.facturas.some(x => String(x.rectifica_factura_id) === String(anterior.id))) {
        avisarError("La factura " + anterior.numero + " ya está anulada o ya fue rectificada, así que no se puede rectificar de nuevo. Cancelá la rectificación.", "No se puede rectificar");
        return;
      }
    }

    const confirmado = rectificando
      ? await pedirConfirmacion({
          titulo: "¿Emitir la rectificación?",
          lineas: [
            `Vas a emitir la factura <strong>${numero}</strong> a nombre de <strong>${escaparTexto(datos.cliente.nombre_legal)}</strong>, por <strong>${imp(total, simboloDeMoneda(datos.monedaId))}</strong>.`,
            `Esta factura rectifica a la <strong>${escaparTexto(anterior.numero)}</strong>.`,
            (cambios => cambios.length
              ? `<strong>Lo que cambió:</strong><br>${cambios.map(c => "• " + c).join("<br>")}`
              : `<strong>Lo que cambió:</strong> nada. La nueva queda igual a la anterior (salvo el número y la fecha de emisión).`
            )(detalleDeCambios(anterior, datos, total)),
            `Al confirmar, la factura <strong>${escaparTexto(anterior.numero)}</strong> queda <strong>anulada</strong>. Las dos quedan en el listado.`,
            "Una vez emitida no se puede editar ni borrar, solo anular.",
          ],
          peligro: true,
          textoSi: "Sí, emitir y anular la otra",
          textoNo: "No, todavía no",
        })
      : await pedirConfirmacion({
          titulo: "¿Emitir esta factura?",
          lineas: [
            `Va a quedar como <strong>${numero}</strong> a nombre de <strong>${escaparTexto(datos.cliente.nombre_legal)}</strong>, por <strong>${imp(total, simboloDeMoneda(datos.monedaId))}</strong>.`,
            "Una vez emitida no se puede editar ni borrar, solo anular. Es así a propósito: una factura que se puede cambiar después no sirve como factura.",
          ],
          textoSi: "Sí, emitila",
          textoNo: "No, todavía no",
        });
    if (!confirmado) return;

    // Si la que se anula estaba pagada y tiene su ingreso registrado en
    // Gastos, se pregunta qué hacer con él. Cancelar acá cancela TODO: no se
    // emite ni se anula nada.
    //
    // Las dos salidas dejan el ingreso en un lugar donde se ve: o se borra,
    // o PASA A LA FACTURA NUEVA (que entonces nace pagada). Antes había una
    // tercera, "dejar el movimiento", que lo dejaba colgado de la factura
    // anulada: la plata seguía en Gastos pero ninguna factura la mostraba,
    // porque la columna "Pago" de Emitidas solo se completa en las pagadas.
    if (rectificando) {
      const mov = (anterior.estado || "pendiente") === "pagada" && anterior.movimiento_id != null
        ? state.movimientos.find(m => String(m.id) === String(anterior.movimiento_id)) || null
        : null;
      if (mov) {
        const sim = simboloDeMoneda(mov.moneda_id);
        const importeIngreso = Number(mov.monto).toFixed(2);
        const importeNuevo = Number(total).toFixed(2);
        const mismoImporte = importeIngreso === importeNuevo;

        const pasarTalCual = {
          id: "pasar",
          titulo: mismoImporte ? "Pasarlo a la factura nueva" : "Pasarlo sin cambiarle el importe",
          detalle: mismoImporte
            ? "El ingreso queda asociado a la factura nueva, que sale como pagada. Es lo normal cuando el dinero ya entró y lo que estás corrigiendo es la factura."
            : `El ingreso queda en la factura nueva con sus ${importeIngreso} ${sim}. Elegí esto si eso es lo que realmente entró a la cuenta.`,
        };
        const eliminar = {
          id: "eliminar",
          titulo: "Eliminar el movimiento",
          detalle: "Se borra de Gastos > Movimientos y deja de contar en tus saldos. No se puede deshacer. La factura nueva sale como pendiente.",
        };
        // Cuando la rectificativa no sale por lo mismo que se cobró, se
        // ofrece además corregir el importe del ingreso. No se hace solo:
        // es plata ya cargada en Gastos y puede estar bien como está (si
        // eso fue lo que entró al banco), así que lo decide Nadia.
        const actualizar = {
          id: "pasar-actualizar",
          titulo: "Pasarlo y actualizar el importe",
          detalle: `El ingreso queda en la factura nueva y su importe pasa de ${importeIngreso} a ${importeNuevo} ${sim}, el de la factura nueva. Elegí esto si el importe que estaba cobrado era el equivocado.`,
        };

        const eleccion = await pedirEleccion({
          titulo: "¿Qué hacemos con el ingreso ya cobrado?",
          bajada: `La factura ${anterior.numero} estaba pagada y tiene registrado un ingreso de ${importeIngreso} ${sim} del ${fechaLegible(mov.fecha)}.` +
            (mismoImporte ? "" : ` La factura nueva es por ${importeNuevo} ${sim}.`),
          opciones: mismoImporte ? [pasarTalCual, eliminar] : [actualizar, pasarTalCual, eliminar],
        });
        if (!eleccion) return;
        eliminarMovimiento = eleccion === "eliminar";
        montoMovimiento = eleccion === "pasar-actualizar" ? Number(total) : null;
      }
    }

    // Se emite con UNA sola llamada a la función emitir_factura de la base
    // (Claude outputs/facturas-emitir-atomico.sql): guarda la factura y sus
    // líneas juntas, así que o queda completa o no queda nada, y el número
    // no se gasta si algo falla. El número lo asigna la base (con un
    // candado por año); el que se mostró en el cuadro de confirmación es el
    // que corresponde en el 99,9% de los casos, pero el que manda es el que
    // vuelve de acá.
    //
    // Al rectificar se llama a rectificar_factura, que hace lo mismo y,
    // en la MISMA transacción, anula la factura vieja (y borra su ingreso si
    // se pidió): o pasa todo o no pasa nada.
    const argumentos = {
      p_anio: anio,
      p_fecha_emision:          datos.fechaEmision,
      p_fecha_operacion:        datos.fechaOperacion,
      p_fecha_vencimiento:      datos.fechaVencimiento,
      p_cliente_version_id:     datos.cliente.id,
      p_emisor_version_id:      datos.emisor.id,
      p_metodo_pago_version_id: datos.metodo ? datos.metodo.id : null,
      p_moneda_id:              datos.monedaId,
      p_iva_pct:  datos.ivaPct,
      p_irpf_pct: datos.irpfPct,
      p_base_imponible: base,
      p_importe_iva:    importeIva,
      p_importe_irpf:   importeIrpf,
      p_total:          total,
      p_notas: datos.notas || null,
      p_lineas: datos.lineas.map(l => ({
        concepto: String(l.concepto).trim(),
        precio_unitario: Number(String(l.precio).replace(",", ".")),
        cantidad: Number(String(l.cantidad).replace(",", ".")),
        total: totalLinea(l),
      })),
    };
    const { data, error } = rectificando
      ? await getClient().rpc("rectificar_factura", {
          p_factura_anterior_id: anterior.id,
          p_eliminar_movimiento: eliminarMovimiento,
          p_monto_movimiento: montoMovimiento,
          ...argumentos,
        })
      : await getClient().rpc("emitir_factura", argumentos);

    if (error) {
      // El unique(anio, correlativo) es la red de seguridad por si algo
      // raro repitiera un número. Decirlo en castellano y no con el error
      // de Postgres. Como todo se guarda junto, un error acá siempre
      // significa que NO quedó nada guardado.
      if (/duplicate key|unique/i.test(error.message || "")) {
        avisarError("Ese número de factura ya existe. Recargá la página y volvé a intentar: se va a tomar el siguiente.", "Número repetido");
      } else {
        avisarError(rectificando
          ? "No se pudo rectificar la factura. No se guardó nada: la factura " + anterior.numero + " sigue como estaba y el número no se gastó. Podés volver a intentar. Detalle: " + error.message
          : "No se pudo emitir la factura. No se guardó nada y el número no se gastó, podés volver a intentar. Detalle: " + error.message);
      }
      return;
    }

    // La base devuelve la fila de la factura; de ahí sale el número real.
    const fila = Array.isArray(data) ? data[0] : data;
    if (fila && fila.numero) datos.numero = fila.numero;

    // La pantalla se deja limpia para la próxima, pero antes se muestra la
    // factura recién emitida: lo primero que se quiere hacer después de
    // emitir es bajarla.
    const avisoOk = rectificando
      ? "Factura " + datos.numero + " emitida: rectifica a la " + anterior.numero + ", que quedó anulada. Ya podés descargarla."
      : "Factura " + datos.numero + " emitida. Ya podés descargarla.";
    limpiarFormulario();
    await cargarTodo();
    abrirPreview(dibujarFactura(datos), avisoOk, nombreDeEstaFactura(datos));
    if (anterior) irASolapa("emitidas");
  });
}

// ============================================================
// "Generar otra a partir de esta" (Facturas > Emitidas)
//
// Carga en el formulario de Facturar todo lo de una factura ya emitida
// MENOS el número y las fechas: el número lo decide el correlativo cuando
// se genere, y las fechas se recalculan para la factura nueva (hoy, el
// último día del mes anterior y el vencimiento según la configuración).
// Lo que se copia es lo que Nadia no quiere volver a tipear todos los
// meses: cliente, moneda, líneas, IVA, IRPF, notas y método de pago.
// ============================================================

// Deja el formulario como recién entrada: sin cliente, sin líneas, sin
// notas, con la moneda y los porcentajes por defecto de Otros y las fechas
// recalculadas. Lo usa el botón "Limpiar" y también se llama después de
// emitir, así los dos caminos dejan la pantalla exactamente igual.
export function limpiarFormulario() {
  lineas = [{ concepto: "", precio: "", cantidad: "" }];
  rectificando = null;   // vaciar el formulario también termina una rectificación

  const sel = document.getElementById("facturaCliente");
  if (sel) sel.value = "";
  document.getElementById("facturaNotas").value = "";

  const chkIva = document.getElementById("facturaIvaCheck");
  const inputIva = document.getElementById("facturaIvaPct");
  chkIva.checked = false; inputIva.disabled = true;
  inputIva.value = state.configuracionFacturas.iva_defecto ?? 21;

  const chkIrpf = document.getElementById("facturaIrpfCheck");
  const inputIrpf = document.getElementById("facturaIrpfPct");
  chkIrpf.checked = false; inputIrpf.disabled = true;
  inputIrpf.value = state.configuracionFacturas.irpf_defecto ?? 15;

  const chkMetodo = document.getElementById("facturaMetodoCheck");
  chkMetodo.checked = false;
  document.getElementById("facturaMetodo").disabled = true;

  // La moneda vuelve a la de por defecto: se vacía primero para que
  // poblarMonedas() no conserve la que estaba elegida.
  const selMoneda = document.getElementById("facturaMoneda");
  if (selMoneda) selMoneda.value = "";
  poblarMonedas();
  poblarMetodos();

  const hoy = fechaHoyISO();
  const ponerFecha = (fp, id, valor) => {
    if (fp) fp.setDate(valor, false);
    else document.getElementById(id).value = valor;
  };
  ponerFecha(fpEmision, "facturaEmision", hoy);
  ponerFecha(fpOperacion, "facturaOperacion", ultimoDiaDelMesAnterior());
  ponerFecha(fpVencimiento, "facturaVencimiento", sumarDias(hoy, state.configuracionFacturas.dias_vencimiento ?? 15));

  dibujarLineas();
  dibujarTotales();
  pintarModoRectificacion();
}

export function precargarDesdeFactura(datosPrecarga) {
  const { clienteId, monedaId, metodoPagoId, lineas: lns, ivaPct, irpfPct, notas, rectifica, fechas } = datosPrecarga;
  // Si viene "rectifica" ({ id, numero }) el formulario pasa a modo rectificación;
  // si no, "Repetir" y cualquier otra precarga lo sacan de ahí.
  rectificando = rectifica ? { id: rectifica.id, numero: rectifica.numero } : null;

  lineas = (lns && lns.length ? lns : [{ concepto: "", precio: "", cantidad: "" }])
    .map(l => ({ concepto: l.concepto, precio: l.precio, cantidad: l.cantidad }));

  const ponerSelect = (id, valor) => {
    const sel = document.getElementById(id);
    if (sel && valor !== null && valor !== undefined) sel.value = String(valor);
  };
  poblarClientes(); poblarMonedas(); poblarMetodos();
  ponerSelect("facturaCliente", clienteId);
  ponerSelect("facturaMoneda", monedaId);

  const chkIva = document.getElementById("facturaIvaCheck");
  const inputIva = document.getElementById("facturaIvaPct");
  chkIva.checked = ivaPct !== null && ivaPct !== undefined;
  inputIva.disabled = !chkIva.checked;
  if (chkIva.checked) inputIva.value = ivaPct;

  const chkIrpf = document.getElementById("facturaIrpfCheck");
  const inputIrpf = document.getElementById("facturaIrpfPct");
  chkIrpf.checked = irpfPct !== null && irpfPct !== undefined;
  inputIrpf.disabled = !chkIrpf.checked;
  if (chkIrpf.checked) inputIrpf.value = irpfPct;

  const chkMetodo = document.getElementById("facturaMetodoCheck");
  const selMetodo = document.getElementById("facturaMetodo");
  chkMetodo.checked = metodoPagoId !== null && metodoPagoId !== undefined;
  selMetodo.disabled = !chkMetodo.checked;
  if (chkMetodo.checked) ponerSelect("facturaMetodo", metodoPagoId);

  document.getElementById("facturaNotas").value = notas || "";

  // Fechas nuevas: esto es una factura nueva, no una copia de la vieja.
  const hoy = fechaHoyISO();
  const ponerFecha = (fp, id, valor) => {
    if (fp) fp.setDate(valor, false);
    else document.getElementById(id).value = valor;
  };
  // Al rectificar, la emisión es hoy (la factura nueva se emite hoy) pero la
  // operación es la de la factura que se corrige (la operación no cambió) y
  // el vencimiento también, salvo que ya haya pasado: ahí se recalcula.
  const vencimientoPorDefecto = sumarDias(hoy, state.configuracionFacturas.dias_vencimiento ?? 15);
  ponerFecha(fpEmision, "facturaEmision", hoy);
  ponerFecha(fpOperacion, "facturaOperacion", (fechas && fechas.operacion) || ultimoDiaDelMesAnterior());
  ponerFecha(fpVencimiento, "facturaVencimiento",
    fechas && fechas.vencimiento && fechas.vencimiento >= hoy ? fechas.vencimiento : vencimientoPorDefecto);

  dibujarLineas();
  dibujarTotales();
  renderFacturar();

  // Y se va a Facturar. Se hace clic en la solapa en vez de mostrarla a
  // mano para que pase por ui-tabs.js y quede guardada como la pestaña
  // activa, igual que si la hubiera tocado Nadia.
  irASolapa("facturar");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function irASolapa(nombre) {
  const solapa = document.querySelector(`#facturasSubtabs button[data-facturassub="${nombre}"]`);
  if (solapa) solapa.click();
}
