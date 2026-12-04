// Carga todos los datos desde Supabase (conceptos, monedas, orígenes,
// movimientos) y dispara el re-render de toda la app. Acá vive el orden
// de los movimientos: primero los más nuevos, según la fecha ingresada
// en el campo "fecha" de cada movimiento (con la fecha de creación como
// criterio de desempate si dos movimientos tienen la misma fecha).
//
// origen_id y moneda_id son claves foráneas hacia origenes.id y
// monedas.id; los nombres a mostrar se resuelven con lookups.js a partir
// de state.origenes / state.monedas.

import { getClient } from './config.js';
import { state } from './state.js';
import { renderPivot } from './dashboard.js';
import { renderMovimientos, poblarFiltros } from './gastos.js';
import { renderConfigLista } from './configuracion.js';
import { poblarSelects } from './modal.js';
import { renderConciliacion } from './conciliacion.js';
import { renderDistribucion } from './distribucion.js';
import { renderFlujoCaja } from './flujo-caja.js';
import { renderTipoCambio } from './tipo-cambio.js';
import { renderReservas } from './reservas.js';
import { renderAsignacion } from './asignacion.js';
import { renderEvolucion } from './evolucion.js';
import { renderBackup } from './backup.js';
import { renderFacturasConfig } from './facturas-config.js';
import { renderFacturar } from './facturas.js';
import { renderEmitidas } from './emitidas.js';

function ordenarMovimientos(lista) {
  // Más nuevo primero: por fecha descendente y, si coinciden, por
  // created_at descendente (para que el orden sea siempre estable y
  // predecible aunque dos movimientos tengan la misma fecha).
  return lista.slice().sort((a, b) => {
    if (a.fecha !== b.fecha) return a.fecha < b.fecha ? 1 : -1;
    return String(b.created_at || "").localeCompare(String(a.created_at || ""));
  });
}

// Errores "pasajeros": no son un problema de permisos ni de datos, se
// arreglan solos si se vuelve a intentar un instante después. El más típico
// es "JWT issued at future": el servidor que firma la sesión tiene el reloj
// un segundo o dos adelantado respecto del que la verifica, y por ese
// instante rechaza una sesión recién renovada. También se reintenta si no
// hubo conexión ("Failed to fetch"), por ejemplo al despertar la compu.
function esErrorPasajero(error) {
  return /JWT issued at future|Failed to fetch|NetworkError|Load failed/i.test(String((error && error.message) || ""));
}

const REINTENTOS_MAXIMOS = 3;
const ESPERA_ENTRE_REINTENTOS_MS = 1500;
const esperar = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Trae las 20 tablas. Si alguna falla por un error pasajero, espera un
// momento y vuelve a pedir todo (hasta REINTENTOS_MAXIMOS veces) antes de
// darse por vencida: así el cartel rojo de "No se pudieron cargar todos los
// datos" solo aparece si el problema es real.
async function traerTodo() {
  const supabaseClient = getClient();
  let resultados;
  for (let intento = 0; ; intento++) {
    resultados = await Promise.all([
      supabaseClient.from("conceptos").select("*").order("nombre"),
      supabaseClient.from("monedas").select("*").order("nombre"),
      supabaseClient.from("origenes").select("*").order("nombre"),
      supabaseClient.from("movimientos").select("*").order("fecha", { ascending: false }).order("created_at", { ascending: false }),
      supabaseClient.from("conciliacion_checks").select("*"),
      supabaseClient.from("tipos_cambio").select("*"),
      supabaseClient.from("reservas").select("*").order("nombre"),
      supabaseClient.from("configuracion_general").select("*"),
      supabaseClient.from("asignaciones").select("*"),
      supabaseClient.from("evolucion_comentarios").select("*"),
      supabaseClient.from("conciliaciones").select("*"),
      // Facturas > Configuración. "paises" se pide ordenado por nombre,
      // pero el orden que se ve en los combos lo decide
      // js/facturas-config.js (España y Argentina arriba de todo).
      supabaseClient.from("paises").select("*").order("nombre"),
      supabaseClient.from("clientes").select("*"),
      supabaseClient.from("configuracion_facturas").select("*"),
      // Historial de los datos impresos. Se pide ordenado por fecha para
      // que "la version vigente" sea siempre la ultima del array.
      supabaseClient.from("clientes_versiones").select("*").order("creado_en"),
      supabaseClient.from("emisor_versiones").select("*").order("creado_en"),
      supabaseClient.from("metodos_pago").select("*").order("id"),
      supabaseClient.from("metodos_pago_versiones").select("*").order("creado_en"),
      supabaseClient.from("facturas").select("*").order("anio").order("correlativo"),
      supabaseClient.from("facturas_lineas").select("*").order("orden"),
    ]);
    const hayPasajero = resultados.some(r => r.error && esErrorPasajero(r.error));
    if (!hayPasajero || intento >= REINTENTOS_MAXIMOS) break;
    await esperar(ESPERA_ENTRE_REINTENTOS_MS);
  }
  return resultados;
}

export async function cargarTodo() {
  const [c, m, o, mv, cc, tc, r, cg, asig, evo, conc, pais, cli, cfgFact, cliVer, emiVer, metPago, metVer, fact, factLin] = await traerTodo();

  const errores = [c.error, m.error, o.error, mv.error, cc.error, tc.error, r.error, cg.error, asig.error, evo.error, conc.error, pais.error, cli.error, cfgFact.error, cliVer.error, emiVer.error, metPago.error, metVer.error, fact.error, factLin.error].filter(Boolean);
  const errEl = document.getElementById("loadError");
  if (errores.length > 0) {
    console.error("Error cargando datos de Supabase:", errores);
    errEl.textContent = "No se pudieron cargar todos los datos (" + errores.map(e => e.message).join(" / ") + "). Revisá la conexión o las políticas de acceso.";
    errEl.style.display = "block";
  } else {
    errEl.style.display = "none";
  }

  // Importante: origenes y monedas se guardan antes que movimientos, ya
  // que dashboard.js / gastos.js / conciliacion.js resuelven origen_id y
  // moneda_id contra estas listas al armar el render.
  state.conceptos = c.data || [];
  state.monedas = m.data || [];
  state.origenes = o.data || [];
  // Se reordena también acá (además del .order() de la consulta) como
  // resguardo: así el criterio de "más nuevo primero" queda garantizado
  // sin depender únicamente de lo que devuelva la base de datos.
  state.movimientos = ordenarMovimientos(mv.data || []);

  // Estado de los tildes de conciliación en curso, indexado por
  // "origen_id::moneda_id".
  state.conciliacionChecks = {};
  (cc.data || []).forEach(row => {
    state.conciliacionChecks[row.origen_id + "::" + row.moneda_id] = !!row.conciliado;
  });

  state.tiposCambio = tc.data || [];
  state.reservas = r.data || [];
  state.asignaciones = asig.data || [];
  state.evolucionComentarios = evo.data || [];
  state.conciliaciones = conc.data || [];

  // Preferencias generales (clave/valor), indexadas por clave para que sea
  // fácil de leer (state.configuracionGeneral.convertir_euros); acá se
  // deriva además "convertirEuros" de Distribución a partir de esta tabla,
  // en vez del navegador, para que se recuerde sin importar desde dónde
  // entres.
  state.configuracionGeneral = {};
  (cg.data || []).forEach(row => {
    state.configuracionGeneral[row.clave] = row.valor;
  });
  state.distribucion.convertirEuros = state.configuracionGeneral.convertir_euros === "true";

  // Cuántos movimientos se muestran por página en Gastos > Movimientos.
  // Solo se aceptan los tres valores del selector; cualquier otra cosa
  // (nunca guardada, o una fila editada a mano en la base) cae en 10.
  const porPaginaGuardado = Number(state.configuracionGeneral.movimientos_por_pagina);
  state.paginacion.porPagina = [10, 50, 100].includes(porPaginaGuardado) ? porPaginaGuardado : 10;

  // Facturas > Configuración. configuracion_facturas tiene una sola fila
  // (id = 1, garantizado por un check en la tabla), así que se guarda como
  // objeto suelto y no como array. Si por lo que fuera no viniera ninguna
  // fila, queda {} y los formularios muestran sus valores por defecto en
  // vez de romperse.
  state.paises = pais.data || [];
  state.clientes = cli.data || [];
  state.configuracionFacturas = (cfgFact.data && cfgFact.data[0]) || {};
  state.clientesVersiones = cliVer.data || [];
  state.emisorVersiones = emiVer.data || [];
  state.metodosPago = metPago.data || [];
  state.metodosPagoVersiones = metVer.data || [];
  state.facturas = fact.data || [];
  state.facturasLineas = factLin.data || [];

  renderTodo();
}

function renderTodo() {
  renderPivot();
  renderMovimientos();
  renderConfigLista("conceptos", state.conceptos, "listaConceptos");
  renderConfigLista("monedas", state.monedas, "listaMonedas");
  renderConfigLista("origenes", state.origenes, "listaOrigenes");
  poblarSelects();
  poblarFiltros();
  renderConciliacion();
  renderDistribucion();
  renderFlujoCaja();
  renderTipoCambio();
  renderReservas();
  renderAsignacion();
  renderEvolucion();
  renderBackup();
  renderFacturasConfig();
  renderFacturar();
  renderEmitidas();
}
