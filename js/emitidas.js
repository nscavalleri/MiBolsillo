// Facturas > Emitidas: el listado de todo lo facturado, con buscador.
//
// LO IMPORTANTE: acá NO se guarda ningún archivo. Una factura se vuelve a
// dibujar cada vez a partir de lo que quedó guardado en la base — y lo que
// quedó guardado NO son los datos de hoy del cliente, sino la VERSIÓN que
// estaba vigente el día que se emitió (ver la entrada 57 del CONTEXTO).
// Por eso una factura de hace años sale idéntica a la que se mandó, aunque
// el cliente se haya mudado diez veces.
//
// Se usa la MISMA función que la vista previa de Facturar
// (dibujarFactura de js/facturas.js): si alguna vez hay que cambiar cómo
// se ve una factura, se cambia ahí y cambia en los dos lados.

import { state } from './state.js';
import { getClient } from './config.js';
import { cargarTodo } from './data-service.js';
import { dibujarFactura, precargarDesdeFactura, simboloDeMoneda } from './facturas.js';
import { nombreCliente, escaparTexto } from './facturas-config.js';
import { avisar, avisarError } from './aviso-modal.js';
import { pedirConfirmacion } from './confirmar-modal.js';

// ============================================================
// ESTADO
//
// Guardados hay tres: pendiente, pagada y anulada. "Vencida" NO se guarda:
// se calcula. Una factura está vencida si está pendiente y su fecha de
// vencimiento ya pasó. Hacerlo así evita tener que marcar nada a mano y
// que un estado quede desactualizado: el día que vence aparece sola, y el
// día que la cobrás deja de aparecer.
// ============================================================

const ESTADOS = [
  ["pendiente", "Pendiente"],
  ["pagada",    "Pagada"],
  ["anulada",   "Anulada"],
];

function hoyISO() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

// Lo que se MUESTRA, que puede ser "vencida" aunque lo guardado diga
// "pendiente".
export function estadoVisible(f) {
  const estado = f.estado || "pendiente";
  if (estado === "pendiente" && f.fecha_vencimiento && f.fecha_vencimiento < hoyISO()) return "vencida";
  return estado;
}

const ETIQUETA_ESTADO = {
  pendiente: "Pendiente", vencida: "Vencida", pagada: "Pagada", anulada: "Anulada",
};

const nImporte = new Intl.NumberFormat("es-ES", {
  minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always",
});

function fechaLegible(iso) {
  if (!iso) return "";
  const [a, m, d] = String(iso).split("-");
  return `${d}/${m}/${a}`;
}

// ============================================================
// RECONSTRUIR UNA FACTURA GUARDADA
//
// Junta, a partir de la fila de "facturas", todo lo que necesita
// dibujarFactura(): las tres versiones a las que apunta y sus líneas.
// Devuelve null si falta alguna pieza, en vez de dibujar una factura a
// medias.
// ============================================================

function armarDatos(f) {
  const emisor = state.emisorVersiones.find(v => String(v.id) === String(f.emisor_version_id));
  const cliente = state.clientesVersiones.find(v => String(v.id) === String(f.cliente_version_id));
  if (!emisor || !cliente) return null;

  const metodo = f.metodo_pago_version_id
    ? state.metodosPagoVersiones.find(v => String(v.id) === String(f.metodo_pago_version_id)) || null
    : null;

  const lineas = state.facturasLineas
    .filter(l => String(l.factura_id) === String(f.id))
    .slice()
    .sort((a, b) => Number(a.orden) - Number(b.orden))
    .map(l => ({ concepto: l.concepto, precio: l.precio_unitario, cantidad: l.cantidad }));

  return {
    numero: f.numero,
    monedaId: f.moneda_id,
    fechaEmision: f.fecha_emision,
    fechaOperacion: f.fecha_operacion,
    fechaVencimiento: f.fecha_vencimiento,
    emisor, cliente, metodo, lineas,
    ivaPct: f.iva_pct, irpfPct: f.irpf_pct,
    notas: f.notas,
    // Los importes que quedaron guardados mandan sobre cualquier recálculo.
    importes: {
      base: Number(f.base_imponible),
      importeIva: Number(f.importe_iva),
      importeIrpf: Number(f.importe_irpf),
      total: Number(f.total),
    },
  };
}

function abrirFactura(f, imprimir) {
  const datos = armarDatos(f);
  if (!datos) {
    avisar(
      "No se pudieron encontrar los datos guardados de la factura " + f.numero +
      ". Avisá, porque es algo que no debería pasar: la factura está pero le falta a qué cliente apuntaba.",
      "Falta información"
    );
    return;
  }
  document.getElementById("facturaPapel").innerHTML = dibujarFactura(datos);
  const aviso = document.getElementById("previewAviso");
  aviso.textContent = "";
  aviso.style.display = "none";
  document.getElementById("previewOverlay").classList.add("open");
  // "Descargar" abre directamente el diálogo del navegador; "Ver" solo
  // muestra. Se espera un instante a que el modal termine de dibujarse,
  // porque window.print() congela la página en el estado en que está.
  if (imprimir) setTimeout(() => window.print(), 300);
}

// ============================================================
// FILTROS
// ============================================================

function facturasFiltradas() {
  const texto = (document.getElementById("filtroFacturaTexto")?.value || "").trim().toLowerCase();
  const clienteId = document.getElementById("filtroFacturaCliente")?.value || "";
  const anio = document.getElementById("filtroFacturaAnio")?.value || "";
  const estado = document.getElementById("filtroFacturaEstado")?.value || "";

  return state.facturas.filter(f => {
    if (anio && String(f.anio) !== String(anio)) return false;
    // Se filtra por el estado VISIBLE, así "Vencidas" funciona aunque lo
    // guardado diga "pendiente".
    if (estado && estadoVisible(f) !== estado) return false;

    if (clienteId) {
      const v = state.clientesVersiones.find(x => String(x.id) === String(f.cliente_version_id));
      if (!v || String(v.cliente_id) !== String(clienteId)) return false;
    }

    if (texto) {
      const v = state.clientesVersiones.find(x => String(x.id) === String(f.cliente_version_id));
      const conceptos = state.facturasLineas
        .filter(l => String(l.factura_id) === String(f.id))
        .map(l => l.concepto).join(" ");
      // Se busca en el número, el nombre del cliente tal como salió en ESA
      // factura, los conceptos de sus líneas y las notas.
      const donde = [f.numero, v ? v.nombre_legal : "", conceptos, f.notas || ""].join(" ").toLowerCase();
      if (!donde.includes(texto)) return false;
    }
    return true;
  });
}

function poblarFiltros() {
  const selCliente = document.getElementById("filtroFacturaCliente");
  if (selCliente && document.activeElement !== selCliente) {
    const previo = selCliente.value;
    // Solo los clientes que REALMENTE tienen facturas: filtrar por uno sin
    // ninguna no sirve de nada.
    const conFactura = new Set(state.facturas.map(f => {
      const v = state.clientesVersiones.find(x => String(x.id) === String(f.cliente_version_id));
      return v ? String(v.cliente_id) : null;
    }).filter(Boolean));
    const clientes = state.clientes.filter(c => conFactura.has(String(c.id)));
    selCliente.innerHTML = `<option value="">Todos</option>` +
      clientes.map(c => `<option value="${c.id}">${escaparTexto(nombreCliente(c))}</option>`).join("");
    selCliente.value = previo;
  }

  const selAnio = document.getElementById("filtroFacturaAnio");
  if (selAnio && document.activeElement !== selAnio) {
    const previo = selAnio.value;
    const anios = [...new Set(state.facturas.map(f => Number(f.anio)))].sort((a, b) => b - a);
    selAnio.innerHTML = `<option value="">Todos</option>` +
      anios.map(a => `<option value="${a}">${a}</option>`).join("");
    selAnio.value = previo;
  }
}

// ============================================================

export function renderEmitidas() {
  const el = document.getElementById("listaEmitidas");
  if (!el) return;
  poblarFiltros();

  const resumen = document.getElementById("resumenEmitidas");

  if (state.facturas.length === 0) {
    el.innerHTML = `<div class="empty">Todavía no emitiste ninguna factura.</div>`;
    if (resumen) resumen.textContent = "";
    return;
  }

  // Más nuevas primero: por año y correlativo, que es el orden real de
  // emisión. Ordenar por fecha no serviría, porque se puede emitir hoy una
  // factura con fecha de operación del mes pasado.
  const lista = facturasFiltradas().slice().sort((a, b) =>
    Number(b.anio) - Number(a.anio) || Number(b.correlativo) - Number(a.correlativo));

  if (resumen) {
    resumen.textContent = lista.length === state.facturas.length
      ? `${state.facturas.length} factura${state.facturas.length === 1 ? "" : "s"}`
      : `${lista.length} de ${state.facturas.length}`;
  }

  if (lista.length === 0) {
    el.innerHTML = `<div class="empty">Ninguna factura coincide con lo que buscaste.</div>`;
    return;
  }

  el.innerHTML = `
    <div class="pivot-wrap"><table class="pivot emitidas-tabla">
      <thead><tr>
        <th>Número</th><th>Cliente</th><th>Emisión</th><th>Total</th><th>Estado</th><th></th>
      </tr></thead>
      <tbody>${lista.map(f => {
        const v = state.clientesVersiones.find(x => String(x.id) === String(f.cliente_version_id));
        // Se muestra el nombre tal como salió EN ESA FACTURA, no el de hoy.
        const nombre = v ? v.nombre_legal : "(sin datos)";
        const total = nImporte.format(Number(f.total)) + " " + simboloDeMoneda(f.moneda_id);
        const vis = estadoVisible(f);
        return `
        <tr class="${vis === "anulada" ? "factura-anulada" : ""}">
          <td class="emitidas-numero">${escaparTexto(f.numero)}</td>
          <td class="emitidas-cliente">${escaparTexto(nombre)}</td>
          <td class="emitidas-fecha">${fechaLegible(f.fecha_emision)}</td>
          <td class="emitidas-total">${escaparTexto(total)}</td>
          <td class="emitidas-estado">
            <span class="estado-chip estado-${vis}">${ETIQUETA_ESTADO[vis]}</span>
            <select class="estado-select" data-estado-factura="${f.id}" title="Cambiar el estado">
              ${ESTADOS.map(([v, t]) => `<option value="${v}" ${(f.estado || "pendiente") === v ? "selected" : ""}>${t}</option>`).join("")}
            </select>
          </td>
          <td class="emitidas-acciones">
            <button class="icon-btn" data-ver-factura="${f.id}" title="Ver">👁</button>
            <button class="icon-btn" data-bajar-factura="${f.id}" title="Descargar">⬇</button>
            <button class="icon-btn" data-rectificar-factura="${f.id}" title="Rectificar">✎</button>
            <button class="icon-btn" data-repetir-factura="${f.id}" title="Repetir: crear una factura nueva con estos mismos datos">⧉</button>
          </td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>`;

  const buscar = id => state.facturas.find(f => String(f.id) === String(id));

  el.querySelectorAll("[data-ver-factura]").forEach(btn => {
    btn.addEventListener("click", () => abrirFactura(buscar(btn.dataset.verFactura), false));
  });
  el.querySelectorAll("[data-bajar-factura]").forEach(btn => {
    btn.addEventListener("click", () => abrirFactura(buscar(btn.dataset.bajarFactura), true));
  });

  // Rectificar todavía no se implementó. El botón está para que se vea que
  // es lo que va a ir ahí, pero avisa en vez de hacer de cuenta que anda.
  el.querySelectorAll("[data-estado-factura]").forEach(sel => {
    // Se guarda el valor de antes para poder volver atrás si se cancela la
    // confirmación de anular: un <select> ya cambió en pantalla cuando se
    // dispara el "change".
    const anterior = sel.value;
    sel.addEventListener("change", async () => {
      const nuevo = sel.value;
      const f = buscar(sel.dataset.estadoFactura);

      if (nuevo === "anulada") {
        const confirmado = await pedirConfirmacion({
          titulo: "¿Anular esta factura?",
          lineas: [
            `Vas a anular la factura <strong>${escaparTexto(f.numero)}</strong>.`,
            "Queda en el listado y su número sigue usado para siempre: la numeración tiene que ser correlativa y sin huecos. Podés volver a ponerla en pendiente si te equivocaste.",
          ],
          peligro: true,
          textoSi: "Sí, anulala",
          textoNo: "No, dejala",
        });
        if (!confirmado) { sel.value = anterior; return; }
      }

      const { error } = await getClient().from("facturas").update({ estado: nuevo }).eq("id", f.id);
      if (error) { avisarError("No se pudo cambiar el estado: " + error.message); sel.value = anterior; return; }
      await cargarTodo();
    });
  });

  el.querySelectorAll("[data-rectificar-factura]").forEach(btn => {
    btn.addEventListener("click", () => {
      avisar(
        "Rectificar una factura todavía no está hecho. Una factura emitida no se corrige ni se borra: se emite otra que la rectifica, y las dos quedan.",
        "Todavía no"
      );
    });
  });

  el.querySelectorAll("[data-repetir-factura]").forEach(btn => {
    btn.addEventListener("click", () => {
      const f = buscar(btn.dataset.repetirFactura);
      const v = state.clientesVersiones.find(x => String(x.id) === String(f.cliente_version_id));
      const metodoVersion = f.metodo_pago_version_id
        ? state.metodosPagoVersiones.find(x => String(x.id) === String(f.metodo_pago_version_id))
        : null;
      const lineas = state.facturasLineas
        .filter(l => String(l.factura_id) === String(f.id))
        .slice().sort((a, b) => Number(a.orden) - Number(b.orden))
        .map(l => ({ concepto: l.concepto, precio: String(l.precio_unitario), cantidad: String(l.cantidad) }));

      // Se precarga apuntando al CLIENTE y al MÉTODO de hoy (no a la
      // versión vieja): la factura nueva tiene que salir con los datos
      // actuales. La versión vieja sirve para redibujar la factura vieja,
      // no para hacer una nueva.
      precargarDesdeFactura({
        clienteId: v ? v.cliente_id : null,
        monedaId: f.moneda_id,
        metodoPagoId: metodoVersion ? metodoVersion.metodo_pago_id : null,
        lineas,
        ivaPct: f.iva_pct,
        irpfPct: f.irpf_pct,
        notas: f.notas,
      });
    });
  });
}

export function setupEmitidas() {
  ["filtroFacturaTexto", "filtroFacturaCliente", "filtroFacturaAnio", "filtroFacturaEstado"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", renderEmitidas);
    el.addEventListener("change", renderEmitidas);
  });
}
