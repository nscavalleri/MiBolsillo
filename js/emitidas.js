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
import { pedirEleccion } from './elegir-modal.js';
import { pedirCobro } from './cobro-modal.js';
import { nombreMoneda } from './lookups.js';
import { nombreArchivo, imprimirConNombre, bajarZipDeFacturas } from './factura-descarga.js';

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

// El estado se muestra y se cambia con UN SOLO control: el <select> de
// cada fila, pintado del color que le toca. Antes había además un cartelito
// al lado y decía lo mismo dos veces.
//
// "Vencida" no es una opción elegible (se calcula), así que cuando
// corresponde se agrega como una opción más, marcada y deshabilitada: el
// select muestra "Vencida" y la lista desplegable sigue ofreciendo los tres
// estados que sí se pueden elegir.

const nImporte = new Intl.NumberFormat("es-ES", {
  minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always",
});

// Facturas tildadas para bajar juntas. Vive acá y no en state.js porque es
// de esta visita nomás: no tiene sentido recordar entre sesiones qué
// facturas habías tildado. Se mantiene entre renders (cargarTodo() vuelve a
// dibujar la tabla) para no perder lo tildado al cambiar un estado.
const seleccionadas = new Set();

function fechaLegible(iso) {
  if (!iso) return "";
  const [a, m, d] = String(iso).split("-");
  return `${d}/${m}/${a}`;
}

// ============================================================
// RECTIFICAR
//
// Rectificar = emitir una factura nueva que reemplaza a otra, y anular la
// vieja. La pantalla de armar la nueva es la de Facturar (modo
// rectificación, ver js/facturas.js); acá solo se decide si se puede, se
// precargan los datos y se muestran las marcas en el listado.
// En la base: facturas.rectifica_factura_id (en la NUEVA) apunta a la
// vieja. Claude outputs/facturas-rectificar.sql.
// ============================================================

// La factura que esta rectifica (si esta es una rectificativa), o null.
function facturaQueRectifica(f) {
  if (f.rectifica_factura_id === null || f.rectifica_factura_id === undefined) return null;
  return state.facturas.find(x => String(x.id) === String(f.rectifica_factura_id)) || null;
}

// La factura que rectificó a esta (si ya la reemplazaron), o null.
function facturaRectificadora(f) {
  return state.facturas.find(x => String(x.rectifica_factura_id) === String(f.id)) || null;
}

// Lo que se precarga en Facturar, tanto al Repetir como al Rectificar.
// Se apunta al CLIENTE y al MÉTODO de hoy (no a la versión vieja): la
// factura nueva tiene que salir con los datos actuales. La versión vieja
// sirve para redibujar la factura vieja, no para hacer una nueva.
function datosParaPrecargar(f) {
  const v = state.clientesVersiones.find(x => String(x.id) === String(f.cliente_version_id));
  const metodoVersion = f.metodo_pago_version_id
    ? state.metodosPagoVersiones.find(x => String(x.id) === String(f.metodo_pago_version_id))
    : null;
  const lineas = state.facturasLineas
    .filter(l => String(l.factura_id) === String(f.id))
    .slice().sort((a, b) => Number(a.orden) - Number(b.orden))
    .map(l => ({ concepto: l.concepto, precio: String(l.precio_unitario), cantidad: String(l.cantidad) }));
  return {
    clienteId: v ? v.cliente_id : null,
    monedaId: f.moneda_id,
    metodoPagoId: metodoVersion ? metodoVersion.metodo_pago_id : null,
    lineas,
    ivaPct: f.iva_pct,
    irpfPct: f.irpf_pct,
    notas: f.notas,
  };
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
    // Si es una rectificativa, el papel dice a cuál rectifica.
    rectifica: (original => original ? original.numero : null)(facturaQueRectifica(f)),
    // Los importes que quedaron guardados mandan sobre cualquier recálculo.
    importes: {
      base: Number(f.base_imponible),
      importeIva: Number(f.importe_iva),
      importeIrpf: Number(f.importe_irpf),
      total: Number(f.total),
    },
  };
}

// "20261204 - 20260012 - Afternow": la fecha de emisión, el número de
// factura y a quién se le facturó. Para
// el nombre se usa el nombre de HOY del cliente (el comercial si tiene) y
// no la versión vieja: es una etiqueta para encontrar el archivo, no un
// dato de la factura. Lo que se imprime adentro sigue saliendo de la
// versión guardada.
function nombreDeArchivo(f) {
  // La factura no apunta al cliente sino a la VERSIÓN de sus datos, así que
  // hay que dar ese rodeo para llegar a la ficha de hoy.
  const version = state.clientesVersiones.find(v => String(v.id) === String(f.cliente_version_id));
  const ficha = version && state.clientes.find(c => String(c.id) === String(version.cliente_id));
  return nombreArchivo(f.fecha_emision, f.numero, nombreCliente(ficha) || (version && version.nombre_legal));
}

// Una sola factura se ABRE nomás: el botón "Descargar" ya está arriba de la
// vista previa, así que un segundo botón de descargar en cada fila decía lo
// mismo dos veces. Bajar VARIAS de una sí tiene su propio camino
// (bajarSeleccionadas), porque ahí no hay dónde tocar después.
function abrirFactura(f) {
  const datos = armarDatos(f);
  if (!datos) {
    avisar(
      "No se pudieron encontrar los datos guardados de la factura " + f.numero +
      ". Avisá, porque es algo que no debería pasar: la factura está pero le falta a qué cliente apuntaba.",
      "Falta información"
    );
    return;
  }
  const papel = document.getElementById("facturaPapel");
  papel.innerHTML = dibujarFactura(datos);
  // Lo lee el botón "Descargar" de arriba de la vista previa para sugerirle
  // el nombre al navegador (ver imprimirConNombre en factura-descarga.js).
  papel.dataset.nombre = nombreDeArchivo(f);
  const aviso = document.getElementById("previewAviso");
  aviso.textContent = "";
  aviso.style.display = "none";
  document.getElementById("previewOverlay").classList.add("open");
}

// Bajar varias facturas de una: dos caminos y los elige Nadia, porque cada
// uno tiene su contra y no hay uno que gane siempre (ver la cabecera de
// js/factura-descarga.js).
//
//   TEXTO -> un solo archivo con todas, una por página. Letras de verdad
//            (se busca, se copia, un lector automático la lee) y liviano,
//            pero el navegador no deja partirlo en archivos sueltos.
//   FOTO  -> un ZIP con un archivo por factura, cada uno con su nombre.
//            Es una imagen: no se busca ni se copia y pesa el doble.
//
// Con UNA sola tildada no se pregunta nada: va por texto, que es el mejor
// de los dos, y ahí no hay nada que repartir.

function armarParaBajar(elegidas) {
  const listas = [];
  const fallaron = [];
  elegidas.forEach(f => {
    const datos = armarDatos(f);
    if (datos) listas.push({ factura: f, nombre: nombreDeArchivo(f), html: dibujarFactura(datos) });
    else fallaron.push(f.numero);
  });
  return { listas, fallaron };
}

// Camino TEXTO: se dibujan todas seguidas dentro del mismo cuadro y el CSS
// de impresión mete un salto de página entre una y la siguiente. El
// navegador hace el resto cuando se elige "Guardar como PDF".
function bajarEnUnArchivo(listas, fallaron) {
  const papel = document.getElementById("facturaPapel");
  papel.innerHTML = listas.map(l => l.html).join("");
  papel.dataset.nombre = listas.length === 1 ? listas[0].nombre : "Facturas";

  const aviso = document.getElementById("previewAviso");
  // Si alguna no se pudo armar se dice cuál, en vez de bajar un PDF al que
  // le falta una factura sin avisar.
  if (fallaron.length) {
    aviso.textContent = "No se pudieron armar estas facturas y quedaron afuera: " + fallaron.join(", ") + ".";
  } else if (listas.length > 1) {
    aviso.textContent = listas.length + " facturas, una por página.";
  } else {
    aviso.textContent = "";
  }
  aviso.style.display = aviso.textContent ? "block" : "none";

  document.getElementById("previewOverlay").classList.add("open");
  setTimeout(() => imprimirConNombre(papel.dataset.nombre), 300);
}

// Camino FOTO: fotografiar veinte facturas tarda unos segundos, así que
// mientras tanto el botón cuenta por dónde va y queda deshabilitado. Si no,
// parece que la app se colgó y se termina tocando el botón dos veces.
async function bajarEnArchivosSeparados(listas, fallaron) {
  const boton = document.getElementById("btnBajarSeleccionadas");
  const textoOriginal = boton ? boton.textContent : "";
  const avisarAvance = (hechas, total) => {
    if (boton) boton.textContent = "Generando " + Math.min(hechas + 1, total) + " de " + total + "...";
  };
  if (boton) boton.disabled = true;
  try {
    await bajarZipDeFacturas(listas, "Facturas.zip", avisarAvance);
    if (fallaron.length) {
      avisar(
        "El ZIP se bajó, pero estas facturas no se pudieron armar y quedaron afuera: " + fallaron.join(", ") + ".",
        "Falta información"
      );
    }
  } catch (e) {
    avisarError(e.message || "No se pudieron generar los archivos.", "No se pudo bajar");
  } finally {
    if (boton) { boton.disabled = false; boton.textContent = textoOriginal; }
  }
}

async function bajarSeleccionadas() {
  const elegidas = state.facturas
    .filter(f => seleccionadas.has(String(f.id)))
    .sort((a, b) => Number(a.anio) - Number(b.anio) || Number(a.correlativo) - Number(b.correlativo));

  const { listas, fallaron } = armarParaBajar(elegidas);
  if (listas.length === 0) {
    avisarError("No se pudo armar ninguna de las facturas tildadas.", "Falta información");
    return;
  }

  if (listas.length === 1) { bajarEnUnArchivo(listas, fallaron); return; }

  const modo = await pedirEleccion({
    titulo: "¿Cómo querés bajar las " + listas.length + " facturas?",
    bajada: "Las dos opciones bajan las mismas facturas; cambia en qué formato quedan.",
    opciones: [
      {
        id: "texto",
        titulo: "Todas en un archivo",
        detalle: "Un solo PDF con las " + listas.length + " facturas, una por página. Queda en modo texto: se puede buscar y copiar lo que dice adentro, y pesa poco. Lo guarda el navegador, así que el nombre lo elegís vos al guardarlo.",
      },
      {
        id: "foto",
        titulo: "Un archivo por factura",
        detalle: "Un ZIP con " + listas.length + " PDF adentro, cada uno llamado \"" + listas[0].nombre + "\". Cada factura queda como una foto: se ve igual, pero no se puede buscar ni copiar el texto, y pesa alrededor del doble.",
      },
    ],
  });
  if (!modo) return;

  if (modo === "texto") bajarEnUnArchivo(listas, fallaron);
  else await bajarEnArchivosSeparados(listas, fallaron);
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
        <th class="emitidas-tilde"><input type="checkbox" id="tildarTodasFacturas" title="Tildar todas las de la lista" /></th>
        <th>Número</th><th>Cliente</th><th>Emisión</th><th title="Fecha del ingreso registrado en Gastos para esta factura">Pago</th><th>Total</th><th>Estado</th><th></th>
      </tr></thead>
      <tbody>${lista.map(f => {
        const v = state.clientesVersiones.find(x => String(x.id) === String(f.cliente_version_id));
        // Se muestra el nombre tal como salió EN ESA FACTURA, no el de hoy.
        const nombre = v ? v.nombre_legal : "(sin datos)";
        const total = nImporte.format(Number(f.total)) + " " + simboloDeMoneda(f.moneda_id);
        const vis = estadoVisible(f);
        return `
        <tr class="${vis === "anulada" ? "factura-anulada" : ""}">
          <td class="emitidas-tilde"><input type="checkbox" data-tildar-factura="${f.id}" ${seleccionadas.has(String(f.id)) ? "checked" : ""} /></td>
          <td class="emitidas-numero">${escaparTexto(f.numero)}${(() => {
            const rectifica = facturaQueRectifica(f);
            const rectificadora = facturaRectificadora(f);
            return (rectifica ? `<div class="emitidas-marca">Rectifica a la ${escaparTexto(rectifica.numero)}</div>` : "") +
                   (rectificadora ? `<div class="emitidas-marca">Rectificada por la ${escaparTexto(rectificadora.numero)}</div>` : "");
          })()}</td>
          <td class="emitidas-cliente">${escaparTexto(nombre)}</td>
          <td class="emitidas-fecha">${fechaLegible(f.fecha_emision)}</td>
          <td class="emitidas-fecha">${(() => {
            // Solo si está pagada Y tiene su ingreso asociado: la fecha es la
            // del movimiento. Pagada sin movimiento (o cualquier otro
            // estado) queda en blanco, y así se ve cuáles tienen movimiento.
            const mov = f.estado === "pagada" ? movimientoDe(f) : null;
            return mov ? fechaLegible(mov.fecha) : "—";
          })()}</td>
          <td class="emitidas-total">${escaparTexto(total)}</td>
          <td class="emitidas-estado">
            <select class="estado-select estado-${vis}" data-estado-factura="${f.id}" title="Cambiar el estado">
              ${vis === "vencida" ? `<option value="vencida" selected disabled>Vencida</option>` : ""}
              ${ESTADOS.map(([v, t]) =>
                `<option value="${v}" ${vis !== "vencida" && (f.estado || "pendiente") === v ? "selected" : ""}>${t}</option>`
              ).join("")}
            </select>
          </td>
          <td class="emitidas-acciones">
            <button class="icon-btn" data-ver-factura="${f.id}" title="Ver">👁</button>
            <button class="icon-btn" data-rectificar-factura="${f.id}" title="Rectificar">✎</button>
            <button class="icon-btn" data-repetir-factura="${f.id}" title="Repetir: crear una factura nueva con estos mismos datos">⧉</button>
          </td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>`;

  const buscar = id => state.facturas.find(f => String(f.id) === String(id));

  // --- tildar para bajar varias juntas ---
  const idsVisibles = lista.map(f => String(f.id));

  function refrescarSeleccion() {
    const tildadasVisibles = idsVisibles.filter(id => seleccionadas.has(id));
    const maestro = document.getElementById("tildarTodasFacturas");
    if (maestro) {
      maestro.checked = tildadasVisibles.length > 0 && tildadasVisibles.length === idsVisibles.length;
      // Tri-estado, igual que el "Todos" de los demás checkboxes de la app.
      maestro.indeterminate = tildadasVisibles.length > 0 && tildadasVisibles.length < idsVisibles.length;
    }
    const btn = document.getElementById("btnBajarSeleccionadas");
    if (btn) {
      btn.style.display = tildadasVisibles.length > 0 ? "inline-block" : "none";
      btn.textContent = tildadasVisibles.length === 1
        ? "Descargar la tildada"
        : `Descargar las ${tildadasVisibles.length} tildadas`;
    }
  }

  el.querySelectorAll("[data-tildar-factura]").forEach(chk => {
    chk.addEventListener("change", () => {
      const id = String(chk.dataset.tildarFactura);
      if (chk.checked) seleccionadas.add(id); else seleccionadas.delete(id);
      refrescarSeleccion();
    });
  });

  const maestro = document.getElementById("tildarTodasFacturas");
  if (maestro) {
    maestro.addEventListener("change", () => {
      // El maestro actúa solo sobre lo que se está viendo: si hay un filtro
      // puesto, no tilda facturas que no están en pantalla.
      idsVisibles.forEach(id => { if (maestro.checked) seleccionadas.add(id); else seleccionadas.delete(id); });
      el.querySelectorAll("[data-tildar-factura]").forEach(c => { c.checked = maestro.checked; });
      refrescarSeleccion();
    });
  }

  const btnBajar = document.getElementById("btnBajarSeleccionadas");
  if (btnBajar && !btnBajar.dataset.listo) {
    btnBajar.dataset.listo = "1";
    btnBajar.addEventListener("click", bajarSeleccionadas);
  }
  refrescarSeleccion();

  el.querySelectorAll("[data-ver-factura]").forEach(btn => {
    btn.addEventListener("click", () => abrirFactura(buscar(btn.dataset.verFactura)));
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
      // Si en pantalla decía "Vencida" (se calcula, no se guarda) y se elige
      // "Pendiente", el estado guardado ya es ese: no hay nada que cambiar.
      if (nuevo === (f.estado || "pendiente")) { sel.value = anterior; return; }

      const cambiado = await cambiarEstado(f, nuevo);
      if (!cambiado) { sel.value = anterior; return; }
      await cargarTodo();
    });
  });

  el.querySelectorAll("[data-rectificar-factura]").forEach(btn => {
    btn.addEventListener("click", () => {
      const f = buscar(btn.dataset.rectificarFactura);
      // Primero "ya fue rectificada": una factura rectificada siempre está
      // anulada, y ese aviso explica más (dice cuál la reemplazó).
      const rectificadora = facturaRectificadora(f);
      if (rectificadora) {
        avisar(
          `La factura ${f.numero} ya fue rectificada por la ${rectificadora.numero}. Si hay que corregirla otra vez, rectificá la ${rectificadora.numero}.`,
          "Ya fue rectificada"
        );
        return;
      }
      if ((f.estado || "pendiente") === "anulada") {
        avisar(
          `La factura ${f.numero} está anulada, y una factura anulada no se rectifica. Si necesitás una nueva con los mismos datos, usá el botón de repetir (⧉).`,
          "No se puede rectificar"
        );
        return;
      }
      // No se anula nada acá: se abre Facturar con todo precargado y la
      // vieja recién se anula cuando se confirma la nueva.
      precargarDesdeFactura({
        ...datosParaPrecargar(f),
        rectifica: { id: f.id, numero: f.numero },
        fechas: { operacion: f.fecha_operacion, vencimiento: f.fecha_vencimiento },
      });
    });
  });

  el.querySelectorAll("[data-repetir-factura]").forEach(btn => {
    btn.addEventListener("click", () => {
      precargarDesdeFactura(datosParaPrecargar(buscar(btn.dataset.repetirFactura)));
    });
  });
}

// ============================================================
// COBRO: pasar una factura a "Pagada" y su movimiento asociado
//
// Al pasar a Pagada se ofrece registrar el ingreso en Gastos > Movimientos
// (cuadro de js/cobro-modal.js), y la factura queda apuntando a ese
// movimiento (facturas.movimiento_id). Si después se la saca de Pagada
// (a Pendiente o a Anulada) se ofrece borrar ese movimiento.
//
// Las dos cosas pasan por funciones de la base (cobrar_factura y
// descobrar_factura, ver Claude outputs/facturas-cobro.sql) para que el
// cambio de estado y el movimiento se hagan juntos o no se haga nada.
// ============================================================

// Quita tildes y mayúsculas para comparar nombres ("Freelance" = "freelance").
function normalizarNombre(t) {
  return String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}

// Lo sugerido en el cuadro de cobro se busca por NOMBRE (el concepto
// "Freelance" y el origen "BBVA"), no por id: así no depende de qué número
// les tocó en la base. Si no existe, el campo queda vacío para elegirlo.
const CONCEPTO_DE_COBRO = "Freelance";
const ORIGEN_DE_COBRO = "BBVA";

function idPorNombre(lista, nombre) {
  const x = lista.find(i => i.activo !== false && normalizarNombre(i.nombre) === normalizarNombre(nombre));
  return x ? x.id : null;
}

// El movimiento que registra el cobro de esta factura, si todavía existe.
function movimientoDe(f) {
  if (f.movimiento_id === null || f.movimiento_id === undefined) return null;
  return state.movimientos.find(m => String(m.id) === String(f.movimiento_id)) || null;
}

// La "descripción de la factura" es lo que dicen sus líneas: los conceptos
// separados por " + ". Es la última parte de la descripción que se le
// sugiere al movimiento (ver sugerenciaDeCobro).
function descripcionDeCobro(f) {
  return state.facturasLineas
    .filter(l => String(l.factura_id) === String(f.id))
    .slice().sort((a, b) => Number(a.orden) - Number(b.orden))
    .map(l => String(l.concepto || "").trim())
    .filter(Boolean)
    .join(" + ");
}

function textoImporte(monto, monedaId) {
  return Number(monto).toFixed(2) + " " + (simboloDeMoneda(monedaId) || nombreMoneda(monedaId));
}

function sugerenciaDeCobro(f) {
  const v = state.clientesVersiones.find(x => String(x.id) === String(f.cliente_version_id));
  const ficha = v ? state.clientes.find(c => String(c.id) === String(v.cliente_id)) : null;
  const nombreDelCliente = ficha ? nombreCliente(ficha) : (v ? v.nombre_legal : "");
  // Descripción sugerida del movimiento: "Cliente - Factura 20260003 - lo que
  // dicen las líneas". Se arma así para que, mirando Gastos, se sepa de qué
  // cliente y de qué factura es el ingreso. Es solo una sugerencia: se edita.
  const descripcion = [nombreDelCliente, `Factura ${f.numero}`, descripcionDeCobro(f)]
    .map(t => String(t || "").trim()).filter(Boolean).join(" - ");
  return {
    resumen: `Factura ${f.numero} · ${nombreDelCliente} · ${textoImporte(f.total, f.moneda_id)}`,
    conceptos: state.conceptos.filter(c => c.activo),
    origenes: state.origenes.filter(o => o.activo),
    valores: {
      fecha: hoyISO(),
      conceptoId: idPorNombre(state.conceptos, CONCEPTO_DE_COBRO),
      origenId: idPorNombre(state.origenes, ORIGEN_DE_COBRO),
      monto: Number(f.total),
      descripcion,
      monedaNombre: nombreMoneda(f.moneda_id),
    },
  };
}

// Cambia el estado de una factura. Devuelve true si se cambió y false si
// hay que dejar el <select> como estaba (se canceló o hubo un error).
async function cambiarEstado(f, nuevo) {
  const guardado = f.estado || "pendiente";
  const cliente = getClient();

  // Una factura que ya fue rectificada quedó anulada a propósito: si se la
  // reactivara habría dos facturas vigentes por lo mismo.
  const rectificadora = facturaRectificadora(f);
  if (rectificadora && nuevo !== "anulada") {
    avisar(
      `La factura ${f.numero} fue rectificada por la ${rectificadora.numero} y tiene que quedar anulada. Si la ${rectificadora.numero} estaba mal, anulala a ella y emití una nueva.`,
      "No se puede reactivar"
    );
    return false;
  }

  const fallo = (error) => {
    avisarError("No se pudo cambiar el estado: " + error.message);
    return false;
  };

  // --- A "Pagada" ------------------------------------------------------
  if (nuevo === "pagada") {
    // Si ya tiene un movimiento asociado no se pregunta ni se crea otro
    // (pasa si se la sacó de Pagada sin borrarlo y se la vuelve a pagar).
    if (movimientoDe(f)) {
      const { error } = await cliente.from("facturas").update({ estado: "pagada" }).eq("id", f.id);
      return error ? fallo(error) : true;
    }

    const r = await pedirCobro(sugerenciaDeCobro(f));
    if (!r) return false;

    if (r.accion === "solo") {
      const { error } = await cliente.from("facturas").update({ estado: "pagada" }).eq("id", f.id);
      return error ? fallo(error) : true;
    }

    const { error } = await cliente.rpc("cobrar_factura", {
      p_factura_id: f.id,
      p_crear_movimiento: true,
      p_fecha: r.fecha,
      p_concepto_id: r.conceptoId,
      p_origen_id: r.origenId,
      p_descripcion: r.descripcion,
      p_monto: r.monto,
    });
    if (error) return fallo(error);
    avisar("La factura quedó como pagada y el ingreso está registrado en Gastos > Movimientos.", "Listo");
    return true;
  }

  // --- A "Pendiente" o "Anulada" ----------------------------------------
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
    if (!confirmado) return false;
  }

  // Si estaba pagada y tiene su movimiento, se pregunta qué hacer con él.
  const mov = guardado === "pagada" ? movimientoDe(f) : null;
  if (mov) {
    const eleccion = await pedirEleccion({
      titulo: "¿Qué hacemos con el ingreso de esta factura?",
      bajada: `La factura ${f.numero} tiene registrado un ingreso de ${textoImporte(mov.monto, mov.moneda_id)} del ${mov.fecha} en ${nombreOrigenDe(mov)}.`,
      opciones: [
        { id: "eliminar", titulo: "Eliminar el movimiento", detalle: "Se borra de Gastos > Movimientos y deja de contar en tus saldos. No se puede deshacer." },
        { id: "mantener", titulo: "Dejar el movimiento", detalle: "La plata sigue registrada en Gastos. Si ya no corresponde, lo tenés que borrar a mano." },
      ],
    });
    if (!eleccion) return false;

    const { error } = await cliente.rpc("descobrar_factura", {
      p_factura_id: f.id,
      p_nuevo_estado: nuevo,
      p_eliminar_movimiento: eleccion === "eliminar",
    });
    return error ? fallo(error) : true;
  }

  const { error } = await cliente.from("facturas").update({ estado: nuevo }).eq("id", f.id);
  return error ? fallo(error) : true;
}

function nombreOrigenDe(mov) {
  const o = state.origenes.find(x => String(x.id) === String(mov.origen_id));
  return o ? o.nombre : "—";
}

export function setupEmitidas() {
  ["filtroFacturaTexto", "filtroFacturaCliente", "filtroFacturaAnio", "filtroFacturaEstado"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", renderEmitidas);
    el.addEventListener("change", renderEmitidas);
  });
}
