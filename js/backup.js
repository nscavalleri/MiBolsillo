// Configuración > Backup: tildar qué reportes exportar a Excel (un archivo
// .xlsx por tilde) y generarlos con el botón "Generar Excel", a pedido de
// Nadia. No usa Supabase para nada propio: todo sale de lo que ya está
// cargado en memoria (state.js), que es lo mismo que ya ve en cada pantalla
// — así que "Backup" exporta una FOTO de lo que hay ahora mismo, no dispara
// ninguna consulta nueva.
//
// Con UN solo tilde se baja un .xlsx directo. Con DOS O MÁS, en vez de
// disparar varias descargas (una por tilde) se empaquetan todas en UN solo
// .zip — Nadia probó con los diez tildados y el navegador solo bajó el
// primer archivo (Snapshot), sin avisar nada; un solo .zip evita el
// problema de raíz sea cual sea la causa exacta. Ver el comentario grande
// más abajo, arriba de generarSeleccionados(), para el detalle.
//
// Reglas, tal como las pidió Nadia (no cambiar el default de ningún tilde
// sin volver a preguntarle):
//   Tildados por defecto: Snapshot, Evolución patrimonial, Distribución
//     histórica, Flujo de caja histórico, Movimientos, Asignación,
//     Conciliación.
//   Destildados por defecto: Distribución mensual, Flujo de caja mensual,
//     Configuración.
//   Facturas (agregado después, a pedido de Nadia: "incluí las facturas en
//     el backup"): arranca TILDADO, porque un backup que se olvida de las
//     facturas no sirve. Es un archivo con varias hojas (ver hojasFacturas()).
// El checkbox "Todo" de arriba tilda o destilda todos los reportes de un tirón;
// también se actualiza solo (tildado SOLO cuando están todos tildados,
// igual criterio que el "Todos" de check-list.js) cada vez que se toca
// cualquiera de los diez a mano.
//
// Movimientos tiene además su PROPIO checkbox "Todo" (a pedido de Nadia):
// tildarlo deshabilita el rango Desde/Hasta (que queda atenuado, mismo
// criterio que check-grid-deshabilitado) y hace que se exporten TODOS los
// movimientos cargados, sin filtrar por fecha.
//
// Nada de esta pantalla se guarda en Supabase (ni los tildes, ni el mes del
// Snapshot, ni el rango de Movimientos): son elecciones de "qué exportar
// ahora", no una preferencia de la app — por eso no entran en
// configuracion_general pese a la regla general de "toda preferencia nueva
// va ahí" (esa regla es para preferencias que tiene sentido recordar entre
// sesiones; esto no lo es). Los selectores de mes SÍ se recuerdan mientras
// se siga en la misma sesión del navegador (ver state.backup en state.js),
// igual criterio que distribucion.ordenHistorico.
//
// Cada reporte reusa el cálculo que ya tiene su propia pantalla (nunca lo
// duplica, a propósito — es la misma regla que ya sigue el resto de la
// app, ver por ejemplo saldoEnEurosPorOrigen en dashboard.js): Snapshot
// reusa construirPivot/totalEnEuros de dashboard.js, Evolución patrimonial
// reusa calcularEvolucion() de evolucion.js (ya era pura, sin cambios),
// Distribución mensual/histórica reusan varias piezas de distribucion.js,
// Flujo de caja mensual/histórico reusan datosFlujoCajaMensual/
// datosFlujoCajaHistorico de flujo-caja.js (escritas para esto), Asignación
// reusa calcularAsignacion() de asignacion.js (escrita para esto) y
// Conciliación reusa datosConciliacionParaExport() de conciliacion.js
// (escrita para esto). Configuración arma sus 5 hojas directo desde
// state.conceptos/monedas/origenes/tiposCambio/reservas, incluyendo el id
// de cada fila (a pedido de Nadia).
//
// "Distribución mensual" y "Flujo de caja mensual" tienen cada una SU
// PROPIO selector de mes/año acá (independiente del que esté elegido en
// Dashboard > Distribución > Mensual / Flujo de caja > Mensual — a pedido
// de Nadia, mismo motivo por el que Flujo de caja ya tiene su propio mes
// separado del de Distribución), con el mes y año en curso por defecto.

import { state } from './state.js';
import { nombreConcepto, nombreOrigen, nombreMoneda } from './lookups.js';
import { nombreDePais, nombreMetodoPago } from './facturas-config.js';
import { avisarError } from './aviso-modal.js';
import { calcularEvolucion } from './evolucion.js';
import { construirPivot, totalEnEuros } from './dashboard.js';
import {
  mesActualTexto, poblarSelectMes, poblarSelectAnio, leerMesSeleccionado, escribirMesSeleccionado,
  formatoMesLegible, convertirAEuros, promediar, historicoPorConcepto, totalesEnEurosDelMes,
  datosDistribucionMensualPorMoneda, calcularHistoricoPorMoneda, calcularHistoricoEnEuros,
} from './distribucion.js';
import { datosFlujoCajaMensual, datosFlujoCajaHistorico } from './flujo-caja.js';
import { calcularAsignacion } from './asignacion.js';
import { datosConciliacionParaExport } from './conciliacion.js';

// --- Rango de fechas por defecto de Movimientos -----------------------------
//
// "Desde" es 1 año antes del mes ACTUAL de hoy (no antes de "Hasta"): a
// pedido de Nadia, con su ejemplo — hoy Octubre 2026, cargás un movimiento
// de Noviembre 2026 => Hasta = Noviembre 2026 (el mes del movimiento más
// reciente) y Desde = Octubre 2025 (12 meses antes de HOY, no antes de
// Noviembre).
function restarMeses(mesTexto, n) {
  const [anioTexto, mesNumTexto] = mesTexto.split("-");
  let anio = Number(anioTexto);
  let mes = Number(mesNumTexto) - n;
  while (mes <= 0) {
    mes += 12;
    anio -= 1;
  }
  return anio + "-" + String(mes).padStart(2, "0");
}

// El mes-año (texto "YYYY-MM") del movimiento más reciente cargado, o el mes
// actual si todavía no hay ningún movimiento. Se exporta para poder probarlo
// suelto.
export function mesMovimientoMasReciente() {
  if (state.movimientos.length === 0) return mesActualTexto();
  return state.movimientos.reduce((max, m) => {
    const mes = String(m.fecha).slice(0, 7);
    return mes > max ? mes : max;
  }, "0000-00");
}

// --- Datos de cada hoja (funciones puras, sin tocar XLSX ni el DOM) --------
//
// Separadas a propósito de las que arman el .xlsx (más abajo): así se
// pueden probar con jsdom/node sin necesitar la librería SheetJS cargada,
// comparando directamente los objetos que devuelven.

function conceptoIdsDistribucion() {
  return new Set(state.conceptos.filter(c => c.incluir_en_distribucion !== false).map(c => String(c.id)));
}

function monedaIdsDistribucion() {
  return new Set(state.monedas.filter(m => m.incluir_en_distribucion !== false).map(m => String(m.id)));
}

export function filasSnapshot(mesTexto) {
  const esMesActual = mesTexto === mesActualTexto();
  const mesCorte = esMesActual ? null : mesTexto;
  const convertir = (monedaId, monto) => convertirAEuros(mesTexto, monedaId, monto);
  const { pivot, listaMonedaIds, listaOrigenIds } = construirPivot(mesCorte);

  const filas = listaOrigenIds.map(origenId => {
    const fila = { Origen: nombreOrigen(origenId) };
    listaMonedaIds.forEach(monedaId => {
      fila[nombreMoneda(monedaId)] = Number((pivot[origenId][monedaId] || 0).toFixed(2));
    });
    const { total, incompleto } = totalEnEuros(pivot[origenId], listaMonedaIds, convertir);
    fila["Total (€)"] = Number(total.toFixed(2));
    fila["Incompleto"] = incompleto ? "Sí" : "";
    return fila;
  });

  if (listaOrigenIds.length > 0) {
    const totalesPorMoneda = {};
    listaMonedaIds.forEach(monedaId => {
      totalesPorMoneda[monedaId] = listaOrigenIds.reduce((s, o) => s + (pivot[o][monedaId] || 0), 0);
    });
    const filaTotal = { Origen: "Total" };
    listaMonedaIds.forEach(monedaId => {
      filaTotal[nombreMoneda(monedaId)] = Number((totalesPorMoneda[monedaId] || 0).toFixed(2));
    });
    const { total: totalGeneral, incompleto: totalIncompleto } = totalEnEuros(totalesPorMoneda, listaMonedaIds, convertir);
    filaTotal["Total (€)"] = Number(totalGeneral.toFixed(2));
    filaTotal["Incompleto"] = totalIncompleto ? "Sí" : "";
    filas.push(filaTotal);
  }
  return filas;
}

export function filasEvolucion() {
  const { filas, monedaIds } = calcularEvolucion();
  return filas.map(f => {
    const fila = { Mes: formatoMesLegible(f.mes) };
    monedaIds.forEach(id => { fila[nombreMoneda(id)] = Number((f.porMoneda[id] || 0).toFixed(2)); });
    fila["Total (€)"] = Number(f.total.toFixed(2));
    fila["Variación (€)"] = f.diferencia == null ? "" : Number(f.diferencia.toFixed(2));
    fila["Variación (%)"] = f.porcentaje == null ? "" : Number(f.porcentaje.toFixed(2));
    fila["Incompleto"] = f.incompleto ? "Sí" : "";
    return fila;
  });
}

export function filasDistribucionMensual(mesTexto) {
  const conceptoIdsIncluidos = conceptoIdsDistribucion();

  if (state.distribucion.convertirEuros) {
    const { totales, incompletos } = totalesEnEurosDelMes(mesTexto, conceptoIdsIncluidos);
    const { enEuros, faltaTasa } = historicoPorConcepto(mesTexto);
    return state.conceptos
      .filter(c => totales[c.id] !== undefined)
      .sort((a, b) => a.nombre.localeCompare(b.nombre))
      .map(c => {
        const { promedio } = promediar(enEuros[c.id], faltaTasa[c.id]);
        return {
          Concepto: c.nombre,
          "Total (€)": Number((totales[c.id] || 0).toFixed(2)),
          "Promedio (€)": promedio == null ? "" : Number(promedio.toFixed(2)),
          Incompleto: incompletos[c.id] ? "Sí" : "",
        };
      });
  }

  const monedaIdsIncluidas = monedaIdsDistribucion();
  const { porConceptoMoneda, listaMonedaIds } = datosDistribucionMensualPorMoneda(mesTexto, conceptoIdsIncluidos, monedaIdsIncluidas);
  const { porMoneda } = historicoPorConcepto(mesTexto);
  return state.conceptos
    .filter(c => porConceptoMoneda[c.id])
    .sort((a, b) => a.nombre.localeCompare(b.nombre))
    .map(c => {
      const fila = { Concepto: c.nombre };
      listaMonedaIds.forEach(monedaId => {
        const v = (porConceptoMoneda[c.id] && porConceptoMoneda[c.id][monedaId]) || 0;
        const { promedio } = promediar(porMoneda[c.id + "|" + monedaId]);
        fila[nombreMoneda(monedaId)] = Number(v.toFixed(2));
        fila["Promedio " + nombreMoneda(monedaId)] = promedio == null ? "" : Number(promedio.toFixed(2));
      });
      return fila;
    });
}

export function hojasDistribucionHistorica() {
  const conceptoIdsIncluidos = conceptoIdsDistribucion();
  const conceptosIncluidos = state.conceptos
    .filter(c => conceptoIdsIncluidos.has(String(c.id)))
    .sort((a, b) => a.nombre.localeCompare(b.nombre));

  function filasDeHoja(porMesConcepto, mesesUsados) {
    return Array.from(mesesUsados).sort().map(mes => {
      const fila = { Mes: formatoMesLegible(mes) };
      conceptosIncluidos.forEach(c => {
        fila[c.nombre] = Number(((porMesConcepto[mes] && porMesConcepto[mes][c.id]) || 0).toFixed(2));
      });
      return fila;
    });
  }

  if (state.distribucion.convertirEuros) {
    const { porMesConcepto, mesesUsados } = calcularHistoricoEnEuros(conceptoIdsIncluidos);
    return [{ nombre: "Total en Euros", filas: filasDeHoja(porMesConcepto, mesesUsados) }];
  }

  const monedaIdsIncluidas = monedaIdsDistribucion();
  return state.monedas
    .filter(m => monedaIdsIncluidas.has(String(m.id)))
    .map(moneda => {
      const { porMesConcepto, mesesUsados } = calcularHistoricoPorMoneda(moneda.id, conceptoIdsIncluidos);
      return { nombre: moneda.nombre, filas: filasDeHoja(porMesConcepto, mesesUsados) };
    })
    .filter(hoja => hoja.filas.length > 0);
}

// Las nueve columnas de Flujo de caja, en el mismo orden que la tabla de
// Histórica (COLUMNAS_HISTORICO_FLUJO en flujo-caja.js) — se repite acá la
// lista en vez de importarla para no atar el orden de las columnas del
// Excel a un detalle interno de esa tabla.
const COLUMNAS_FLUJO = [
  ["ingresoTotal", "Ingresos totales"], ["ingresoFijo", "Ingresos fijos"], ["ingresoVariable", "Ingresos variables"],
  ["gastoTotal", "Gastos totales"], ["gastoFijo", "Gastos fijos"], ["gastoVariable", "Gastos variables"],
  ["proporcionGastos", "% Gastado"], ["ahorroPct", "% Ahorrado"], ["ahorroImporte", "Importe ahorrado"],
];

function filaFlujoAPlano(metricas) {
  const fila = {};
  COLUMNAS_FLUJO.forEach(([clave, etiqueta]) => {
    const v = metricas[clave];
    fila[etiqueta] = v == null ? "" : Number(v.toFixed(2));
  });
  return fila;
}

export function filasFlujoCajaMensual(mesTexto) {
  const { filas, incompleto } = datosFlujoCajaMensual(mesTexto);
  return filas.map(f => ({
    Moneda: f.etiqueta,
    ...filaFlujoAPlano(f),
    Incompleto: incompleto ? "Sí" : "",
  }));
}

export function hojasFlujoCajaHistorico() {
  const { hojas } = datosFlujoCajaHistorico();
  return hojas.map(h => ({
    nombre: h.nombre,
    filas: h.filas.map(f => ({
      Mes: formatoMesLegible(f.mes),
      ...filaFlujoAPlano(f),
      Incompleto: f.incompleto ? "Sí" : "",
    })),
  }));
}

// "desde"/"hasta" en null (o undefined) significa "sin filtrar" — lo usa el
// checkbox "Todo" de Movimientos (a pedido de Nadia) para exportar todo lo
// cargado sin importar el rango elegido en los selectores.
export function filasMovimientos(desde, hasta) {
  return state.movimientos
    .filter(m => {
      if (desde == null && hasta == null) return true;
      const mes = String(m.fecha).slice(0, 7);
      return mes >= desde && mes <= hasta;
    })
    .map(m => ({
      Fecha: m.fecha,
      Tipo: m.tipo === "ingreso" ? "Ingreso" : "Egreso",
      Concepto: nombreConcepto(m.concepto_id),
      Origen: nombreOrigen(m.origen_id),
      Moneda: nombreMoneda(m.moneda_id),
      Monto: Number(Number(m.monto).toFixed(2)),
      "Descripción": m.descripcion || "",
    }));
}

export function hojasAsignacion() {
  const { filas, reservas, resumen } = calcularAsignacion();
  const reparticion = filas.map(f => {
    const fila = { Cuenta: f.nombre, "Total (€)": Number(f.total.toFixed(2)) };
    reservas.forEach(r => { fila[r.nombre] = Number((f.porReserva[r.id] || 0).toFixed(2)); });
    fila["Sin asignar (€)"] = Number(f.restante.toFixed(2));
    fila["Incompleto"] = f.incompleto ? "Sí" : "";
    return fila;
  });
  const resumenFilas = resumen.map(r => ({
    Reserva: r.nombre,
    "Objetivo (€)": Number(r.objetivo.toFixed(2)),
    "Asignado (€)": Number(r.asignado.toFixed(2)),
    "Diferencia (€)": Number(r.diferencia.toFixed(2)),
  }));
  return [
    { nombre: "Repartición", filas: reparticion },
    { nombre: "Resumen por reserva", filas: resumenFilas },
  ];
}

export function filasConciliacion() {
  return datosConciliacionParaExport().map(f => ({
    Origen: f.origen,
    Moneda: f.moneda,
    "Saldo actual": Number(f.saldoActual.toFixed(2)),
    "Última conciliación": f.ultimaFecha || "–",
    "Valor conciliado": f.ultimoValor == null ? "" : Number(f.ultimoValor.toFixed(2)),
  }));
}

export function hojasConfiguracion() {
  const conceptos = state.conceptos.map(c => ({
    Id: c.id,
    Nombre: c.nombre,
    Activo: c.activo ? "Sí" : "No",
    Tipo: c.tipo_gasto === "fijo" ? "Fijo" : "Variable",
    Signo: c.tipo_concepto_principal === 1 ? "Ingreso" : c.tipo_concepto_principal === 2 ? "Egreso" : "No aplica",
    "Moneda por defecto (id)": c.moneda_defecto_id ?? "",
    "Origen por defecto (id)": c.origen_defecto_id ?? "",
    "Incluir en Distribución": c.incluir_en_distribucion !== false ? "Sí" : "No",
    "Incluir en Snapshot": c.incluir_en_snapshot !== false ? "Sí" : "No",
    "Incluir en Flujo de caja": c.incluir_en_flujo_caja !== false ? "Sí" : "No",
  }));
  const monedas = state.monedas.map(m => ({
    Id: m.id,
    Nombre: m.nombre,
    Activo: m.activo ? "Sí" : "No",
    "Incluir en Distribución": m.incluir_en_distribucion !== false ? "Sí" : "No",
  }));
  const origenes = state.origenes.map(o => ({
    Id: o.id,
    Nombre: o.nombre,
    Activo: o.activo ? "Sí" : "No",
    "Remanente a reserva (id)": o.reserva_remanente_id ?? "",
    "Incluir en Snapshot": o.incluir_en_snapshot !== false ? "Sí" : "No",
  }));
  const tiposCambio = state.tiposCambio.map(tc => ({
    Id: tc.id,
    Mes: formatoMesLegible(tc.mes),
    "Moneda (id)": tc.moneda_id,
    Moneda: nombreMoneda(tc.moneda_id),
    Valor: tc.valor_eur == null ? "" : Number(Number(tc.valor_eur).toFixed(6)),
  }));
  const reservas = state.reservas.map(r => ({
    Id: r.id,
    Nombre: r.nombre,
    Activo: r.activo ? "Sí" : "No",
    "Cantidad reservada (€)": Number(Number(r.cantidad_reservada || 0).toFixed(2)),
    "Descripción": r.descripcion || "",
  }));
  return [
    { nombre: "Conceptos", filas: conceptos },
    { nombre: "Monedas", filas: monedas },
    { nombre: "Orígenes", filas: origenes },
    { nombre: "Tipos de cambio", filas: tiposCambio },
    { nombre: "Reservas", filas: reservas },
  ];
}

// Facturas: UN archivo con varias hojas, pensado para que se pueda
// reconstruir todo lo que hay en Facturas sin depender de la base:
//   Facturas  una fila por factura, con TODO lo que sale impreso en el papel
//             (cliente, emisor y método de pago tal como estaban el día que
//             se emitió: son las VERSIONES a las que apunta la factura, no
//             los datos de hoy), sus importes, su estado y, si es una
//             rectificativa, a cuál rectifica.
//   Líneas    los renglones de cada factura (se cruzan por el número).
//   Clientes  las fichas de hoy, con los datos que no se imprimen (mail,
//             teléfono, contacto) y si siguen activos.
//   Mis datos fiscales   el historial de TUS datos (una fila por versión).
//   Métodos de pago      efectivo y cada cuenta, con sus datos.
//   Configuración de facturas  IVA/IRPF por defecto, días de vencimiento, etc.
// Las columnas "Id" y "Movimiento (id)" se incluyen a propósito, igual que
// en la hoja de Configuración: sirven para volver a vincular cosas.
// "Estado" es el guardado (Pendiente / Pagada / Anulada); "Vencida" no existe
// acá porque se calcula (ver estadoVisible en emitidas.js).
const ESTADOS_FACTURA = { pendiente: "Pendiente", pagada: "Pagada", anulada: "Anulada" };

export function hojasFacturas() {
  const num2 = x => (x === null || x === undefined || x === "") ? "" : Number(Number(x).toFixed(2));
  const sino = v => v ? "Sí" : "No";
  const porNumero = (a, b) => Number(a.anio) - Number(b.anio) || Number(a.correlativo) - Number(b.correlativo);
  const facturas = state.facturas.slice().sort(porNumero);

  const filasFacturas = facturas.map(f => {
    const cli = state.clientesVersiones.find(v => String(v.id) === String(f.cliente_version_id)) || {};
    const emi = state.emisorVersiones.find(v => String(v.id) === String(f.emisor_version_id)) || {};
    const met = f.metodo_pago_version_id
      ? state.metodosPagoVersiones.find(v => String(v.id) === String(f.metodo_pago_version_id)) || null
      : null;
    const original = (f.rectifica_factura_id !== null && f.rectifica_factura_id !== undefined)
      ? state.facturas.find(x => String(x.id) === String(f.rectifica_factura_id)) || null
      : null;
    // Fecha de pago: la del movimiento asociado, solo si está pagada (igual
    // que la columna "Pago" de Facturas > Emitidas).
    const mov = f.estado === "pagada" && f.movimiento_id != null
      ? state.movimientos.find(m => String(m.id) === String(f.movimiento_id)) || null
      : null;
    return {
      Id: f.id,
      "Número": f.numero,
      Estado: ESTADOS_FACTURA[f.estado || "pendiente"] || f.estado,
      "Rectifica a": original ? original.numero : "",
      "Fecha de emisión": f.fecha_emision,
      "Fecha de operación": f.fecha_operacion,
      Vencimiento: f.fecha_vencimiento,
      "Fecha de pago": mov ? mov.fecha : "",
      "Movimiento (id)": f.movimiento_id ?? "",
      Moneda: nombreMoneda(f.moneda_id),
      "Base imponible": num2(f.base_imponible),
      "IVA (%)": f.iva_pct == null ? "" : Number(f.iva_pct),
      "Importe IVA": f.iva_pct == null ? "" : num2(f.importe_iva),
      "IRPF (%)": f.irpf_pct == null ? "" : Number(f.irpf_pct),
      "Importe IRPF": f.irpf_pct == null ? "" : num2(f.importe_irpf),
      Total: num2(f.total),
      "Cliente (nombre legal)": cli.nombre_legal || "",
      "Cliente (ID fiscal)": cli.id_fiscal || "",
      "Cliente (dirección)": cli.direccion || "",
      "Cliente (código postal)": cli.codigo_postal || "",
      "Cliente (ciudad)": cli.ciudad || "",
      "Cliente (adicional)": cli.adicional || "",
      "Cliente (país)": nombreDePais(cli.pais_id),
      "Emisor (nombre)": emi.nombre || "",
      "Emisor (ID fiscal)": emi.id_fiscal || "",
      "Emisor (dirección)": emi.direccion || "",
      "Emisor (código postal)": emi.codigo_postal || "",
      "Emisor (ciudad)": emi.ciudad || "",
      "Emisor (adicional)": emi.adicional || "",
      "Emisor (país)": nombreDePais(emi.pais_id),
      "Método de pago": met ? nombreMetodoPago(met) : "",
      "Datos de pago": met ? (met.datos || "") : "",
      Notas: f.notas || "",
    };
  });

  const ordenFactura = new Map(facturas.map((f, i) => [String(f.id), i]));
  const numeroDe = new Map(facturas.map(f => [String(f.id), f.numero]));
  const filasLineas = state.facturasLineas
    .filter(l => numeroDe.has(String(l.factura_id)))
    .slice()
    .sort((a, b) => ordenFactura.get(String(a.factura_id)) - ordenFactura.get(String(b.factura_id)) || Number(a.orden) - Number(b.orden))
    .map(l => ({
      "Factura": numeroDe.get(String(l.factura_id)),
      Orden: Number(l.orden) + 1,
      Concepto: l.concepto,
      "Precio unitario": num2(l.precio_unitario),
      Cantidad: Number(l.cantidad),
      Total: num2(l.total),
    }));

  const filasClientes = state.clientes.map(c => ({
    Id: c.id,
    "Nombre legal": c.nombre_legal,
    "Nombre comercial": c.nombre_comercial || "",
    "ID fiscal": c.id_fiscal,
    "País": nombreDePais(c.pais_id),
    "Dirección": c.direccion,
    "Código postal": c.codigo_postal,
    Ciudad: c.ciudad,
    Adicional: c.adicional || "",
    Email: c.email || "",
    "Teléfono": c.telefono || "",
    "Contacto (nombre)": c.contacto_nombre || "",
    "Contacto (apellido)": c.contacto_apellido || "",
    "Contacto (email)": c.contacto_email || "",
    "Contacto (teléfono)": c.contacto_telefono || "",
    Activo: sino(c.activo),
  }));

  const filasEmisor = state.emisorVersiones.slice()
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map(v => ({
      Id: v.id,
      "Desde": v.creado_en ? String(v.creado_en).slice(0, 10) : "",
      Nombre: v.nombre,
      "ID fiscal": v.id_fiscal,
      "País": nombreDePais(v.pais_id),
      "Dirección": v.direccion,
      "Código postal": v.codigo_postal,
      Ciudad: v.ciudad,
      Adicional: v.adicional || "",
    }));

  const filasMetodos = state.metodosPago.map(m => ({
    Id: m.id,
    Tipo: m.tipo === "efectivo" ? "Efectivo" : "Cuenta bancaria",
    Banco: m.banco || "",
    Datos: m.datos || "",
    Activo: sino(m.activo),
  }));

  const cfg = state.configuracionFacturas || {};
  const metodoDefecto = cfg.metodo_pago_defecto_id != null
    ? state.metodosPago.find(m => String(m.id) === String(cfg.metodo_pago_defecto_id)) : null;
  const filasConfig = [
    { Campo: "IVA por defecto (%)", Valor: cfg.iva_defecto ?? "" },
    { Campo: "IRPF por defecto (%)", Valor: cfg.irpf_defecto ?? "" },
    { Campo: "Días hasta el vencimiento", Valor: cfg.dias_vencimiento ?? "" },
    { Campo: "Moneda por defecto", Valor: cfg.moneda_defecto_id != null ? nombreMoneda(cfg.moneda_defecto_id) : "" },
    { Campo: "Método de pago por defecto", Valor: metodoDefecto ? nombreMetodoPago(metodoDefecto) : "" },
  ];

  return [
    { nombre: "Facturas", filas: filasFacturas },
    { nombre: "Líneas", filas: filasLineas },
    { nombre: "Clientes", filas: filasClientes },
    { nombre: "Mis datos fiscales", filas: filasEmisor },
    { nombre: "Métodos de pago", filas: filasMetodos },
    { nombre: "Configuración de facturas", filas: filasConfig },
  ];
}

// --- Qué checkbox genera qué archivo ----------------------------------------
//
// Un archivo por tilde (a pedido de Nadia), salvo Asignación y Configuración
// que van en UN archivo con varias hojas (eso también lo pidió así). El
// orden de la lista es el orden en que se generan los archivos.
const REPORTES = [
  {
    chk: "backupChkSnapshot", archivo: "snapshot",
    construir: () => [{ nombre: "Snapshot", filas: filasSnapshot(state.backup.snapshotMes || mesActualTexto()) }],
  },
  {
    chk: "backupChkEvolucion", archivo: "evolucion_patrimonial",
    construir: () => [{ nombre: "Evolución patrimonial", filas: filasEvolucion() }],
  },
  {
    chk: "backupChkDistribMensual", archivo: "distribucion_mensual",
    construir: () => [{ nombre: "Distribución mensual", filas: filasDistribucionMensual(state.backup.distribMensualMes || mesActualTexto()) }],
  },
  {
    chk: "backupChkDistribHistorica", archivo: "distribucion_historica",
    construir: hojasDistribucionHistorica,
  },
  {
    chk: "backupChkFlujoMensual", archivo: "flujo_caja_mensual",
    construir: () => [{ nombre: "Flujo de caja mensual", filas: filasFlujoCajaMensual(state.backup.flujoMensualMes || mesActualTexto()) }],
  },
  {
    chk: "backupChkFlujoHistorico", archivo: "flujo_caja_historico",
    construir: hojasFlujoCajaHistorico,
  },
  {
    chk: "backupChkMovimientos", archivo: "movimientos",
    construir: () => [{
      nombre: "Movimientos",
      filas: state.backup.movTodo
        ? filasMovimientos(null, null)
        : filasMovimientos(state.backup.movDesde || restarMeses(mesActualTexto(), 12), state.backup.movHasta || mesMovimientoMasReciente()),
    }],
  },
  {
    chk: "backupChkAsignacion", archivo: "asignacion",
    construir: hojasAsignacion,
  },
  {
    chk: "backupChkConciliacion", archivo: "conciliacion",
    construir: () => [{ nombre: "Conciliación", filas: filasConciliacion() }],
  },
  {
    chk: "backupChkFacturas", archivo: "facturas",
    construir: hojasFacturas,
  },
  {
    chk: "backupChkConfiguracion", archivo: "configuracion",
    construir: hojasConfiguracion,
  },
];

// --- Generar los .xlsx (acá sí se usa window.XLSX/window.JSZip) ------------
//
// Si se tilda UN solo reporte, se baja directo como .xlsx — igual que
// siempre. Si se tildan DOS O MÁS, en vez de disparar una descarga de
// archivo por tilde se arma UN solo .zip con todos adentro (cada reporte
// adentro conserva su propio nombre de archivo .xlsx, así que "un archivo
// por tilde" sigue siendo cierto, solo que empaquetados).
//
// Por qué: antes se disparaban las descargas espaciadas 400ms una de otra
// (para esquivar el bloqueo de "varias ventanas emergentes" de algunos
// navegadores), pero Nadia probó con los diez tildados y solo bajó
// Snapshot (el primero) — SIN ningún aviso de descargas bloqueadas en el
// navegador. Es decir, el espaciado no alcanzaba: lo que sea que cortaba
// las descargas siguientes lo hacía en silencio. Empaquetar todo en un
// solo .zip elimina el problema de raíz, sea cual sea la causa exacta:
// deja de haber "varias descargas", pasa a haber una sola.

function nombreHojaSegura(nombre) {
  // Excel no admite : \ / ? * [ ] en el nombre de una hoja, ni más de 31
  // caracteres — se sanean para no romper la generación por un nombre con
  // alguno de esos símbolos (ninguno de los nuestros los tiene hoy, pero es
  // gratis cubrirlo).
  return String(nombre).replace(/[:\\/?*[\]]/g, "-").slice(0, 31);
}

function nombreArchivoConFecha(base, extension) {
  const hoy = new Date();
  const fecha = hoy.getFullYear() + "-" + String(hoy.getMonth() + 1).padStart(2, "0") + "-" + String(hoy.getDate()).padStart(2, "0");
  return `mibolsillo_${base}_${fecha}.${extension || "xlsx"}`;
}

// El .zip (caso de 2+ tildes) usa su PROPIO patrón de nombre, a pedido de
// Nadia — "YYYYMMDD - Mi bolsillo Backup.zip" — distinto del de cada
// .xlsx individual (nombreArchivoConFecha de arriba, que no cambió).
function nombreZipConFecha() {
  const hoy = new Date();
  const aaaammdd = hoy.getFullYear() + String(hoy.getMonth() + 1).padStart(2, "0") + String(hoy.getDate()).padStart(2, "0");
  return `${aaaammdd} - Mi bolsillo Backup.zip`;
}

function armarLibro(hojas) {
  const XLSX = window.XLSX;
  const wb = XLSX.utils.book_new();
  hojas.forEach(h => {
    const ws = XLSX.utils.json_to_sheet(h.filas);
    XLSX.utils.book_append_sheet(wb, ws, nombreHojaSegura(h.nombre));
  });
  return wb;
}

// Caso de UN solo reporte: se baja directo como .xlsx (XLSX.writeFile ya
// arma el Blob y dispara la descarga solo, no hace falta tocar nada más).
function descargarLibro(archivoBase, hojas) {
  window.XLSX.writeFile(armarLibro(hojas), nombreArchivoConFecha(archivoBase, "xlsx"));
}

// Caso de dos o más reportes: cada uno se arma en memoria (sin disparar
// descarga propia) y se agrega al .zip con su nombre de archivo de
// siempre.
function agregarLibroAlZip(zip, archivoBase, hojas) {
  const buffer = window.XLSX.write(armarLibro(hojas), { bookType: "xlsx", type: "array" });
  zip.file(nombreArchivoConFecha(archivoBase, "xlsx"), buffer);
}

// Dispara UNA sola descarga (de un Blob ya armado, el .zip) con un <a>
// temporal — mismo mecanismo que usa XLSX.writeFile por dentro.
function descargarBlob(blob, nombreArchivo) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombreArchivo;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function mostrarNota(texto) {
  const nota = document.getElementById("backupNota");
  if (!nota) return;
  if (!texto) { nota.style.display = "none"; return; }
  nota.textContent = texto;
  nota.style.display = "block";
}

// Genera los reportes tildados: uno solo -> .xlsx directo; dos o más -> un
// solo .zip con todos adentro (ver el comentario grande de arriba).
async function generarSeleccionados() {
  if (!window.XLSX) {
    mostrarNota("No se pudo cargar la librería para generar Excel (XLSX). Revisá la conexión a internet y volvé a intentar.");
    return;
  }
  const seleccionados = REPORTES.filter(r => {
    const el = document.getElementById(r.chk);
    return el && el.checked;
  });
  if (seleccionados.length === 0) {
    mostrarNota("Tildá al menos un reporte para generar.");
    return;
  }
  mostrarNota("");

  if (seleccionados.length === 1) {
    const r = seleccionados[0];
    try {
      descargarLibro(r.archivo, r.construir());
    } catch (err) {
      avisarError(`No se pudo generar el Excel de "${r.archivo}": ${err.message}`);
    }
    return;
  }

  if (!window.JSZip) {
    mostrarNota("No se pudo cargar la librería para armar el .zip (JSZip). Revisá la conexión a internet y volvé a intentar.");
    return;
  }
  const zip = new window.JSZip();
  let huboError = false;
  seleccionados.forEach(r => {
    try {
      agregarLibroAlZip(zip, r.archivo, r.construir());
    } catch (err) {
      huboError = true;
      avisarError(`No se pudo generar el Excel de "${r.archivo}": ${err.message}`);
    }
  });
  try {
    const blob = await zip.generateAsync({ type: "blob" });
    descargarBlob(blob, nombreZipConFecha());
  } catch (err) {
    avisarError(`No se pudo armar el .zip: ${err.message}`);
    return;
  }
  if (huboError) {
    mostrarNota("El .zip se generó, pero algún reporte falló (ver el aviso de error) y quedó afuera.");
  }
}

// --- UI: checkboxes, selectores de mes y el botón ---------------------------

function actualizarMarcarTodos() {
  const chkTodos = document.getElementById("backupMarcarTodos");
  if (!chkTodos) return;
  chkTodos.checked = REPORTES.every(r => {
    const el = document.getElementById(r.chk);
    return el && el.checked;
  });
}

// Se llama desde renderTodo() (data-service.js) en cada carga, igual que el
// resto de las pantallas: completa los selectores de mes con su valor por
// defecto LA PRIMERA VEZ (ver el comentario grande de arriba del archivo),
// y en cualquier otro momento vuelve a escribir en los <select> lo que haya
// en state.backup — mismo motivo que el resto de la app (un <select> recién
// poblado no queda "vacío" solo).
// Los cuatro selectores de mes/año de esta pantalla (Snapshot, Distribución
// mensual, Flujo de caja mensual, y el par Desde/Hasta de Movimientos se
// arman aparte, más abajo): cada uno con su propio prefijo de <select> (ver
// poblarSelectMes/escribirMesSeleccionado de distribucion.js) y su propia
// clave en state.backup, para no mezclarse entre sí ni con el mes "real" de
// Distribución > Mensual o Flujo de caja > Mensual.
const PREFIJOS_MES = [
  { prefijo: "backupSnapshot", clave: "snapshotMes" },
  { prefijo: "backupDistribMensual", clave: "distribMensualMes" },
  { prefijo: "backupFlujoMensual", clave: "flujoMensualMes" },
];

// Mientras "Todo" (Movimientos) está tildado, el rango Desde/Hasta no se
// usa para exportar — se deshabilitan los cuatro <select> y se atenúa el
// contenedor, para que se note (mismo criterio que
// check-grid-deshabilitado). Se llama tanto desde renderBackup() (por si
// state.backup.movTodo ya venía tildado de antes en esta sesión) como
// desde el listener del checkbox.
function actualizarFechaRangoMovimientos() {
  const deshabilitado = !!state.backup.movTodo;
  ["backupMovDesdeMesNombre", "backupMovDesdeAnio", "backupMovHastaMesNombre", "backupMovHastaAnio"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = deshabilitado;
  });
  const cont = document.getElementById("backupMovFechaRango");
  if (cont) cont.classList.toggle("backup-fecha-rango-deshabilitado", deshabilitado);
}

export function renderBackup() {
  PREFIJOS_MES.forEach(({ prefijo, clave }) => {
    if (!state.backup[clave]) state.backup[clave] = mesActualTexto();
    escribirMesSeleccionado(prefijo, state.backup[clave]);
  });

  if (!state.backup.movHasta) state.backup.movHasta = mesMovimientoMasReciente();
  if (!state.backup.movDesde) state.backup.movDesde = restarMeses(mesActualTexto(), 12);
  escribirMesSeleccionado("backupMovDesde", state.backup.movDesde);
  escribirMesSeleccionado("backupMovHasta", state.backup.movHasta);

  const chkMovTodo = document.getElementById("backupMovTodo");
  if (chkMovTodo) chkMovTodo.checked = !!state.backup.movTodo;
  actualizarFechaRangoMovimientos();
}

export function setupBackup() {
  PREFIJOS_MES.forEach(({ prefijo, clave }) => {
    poblarSelectMes(prefijo);
    poblarSelectAnio(prefijo);
    ["MesNombre", "Anio"].forEach(sufijo => {
      document.getElementById(prefijo + sufijo).addEventListener("change", () => {
        state.backup[clave] = leerMesSeleccionado(prefijo);
      });
    });
  });

  poblarSelectMes("backupMovDesde");
  poblarSelectAnio("backupMovDesde");
  poblarSelectMes("backupMovHasta");
  poblarSelectAnio("backupMovHasta");
  document.getElementById("backupMovDesdeMesNombre").addEventListener("change", () => {
    state.backup.movDesde = leerMesSeleccionado("backupMovDesde");
  });
  document.getElementById("backupMovDesdeAnio").addEventListener("change", () => {
    state.backup.movDesde = leerMesSeleccionado("backupMovDesde");
  });
  document.getElementById("backupMovHastaMesNombre").addEventListener("change", () => {
    state.backup.movHasta = leerMesSeleccionado("backupMovHasta");
  });
  document.getElementById("backupMovHastaAnio").addEventListener("change", () => {
    state.backup.movHasta = leerMesSeleccionado("backupMovHasta");
  });

  const chkMovTodo = document.getElementById("backupMovTodo");
  if (chkMovTodo) {
    chkMovTodo.addEventListener("change", () => {
      state.backup.movTodo = chkMovTodo.checked;
      actualizarFechaRangoMovimientos();
    });
  }

  const chkTodos = document.getElementById("backupMarcarTodos");
  if (chkTodos) {
    chkTodos.addEventListener("change", () => {
      REPORTES.forEach(r => {
        const el = document.getElementById(r.chk);
        if (el) el.checked = chkTodos.checked;
      });
    });
  }
  REPORTES.forEach(r => {
    const el = document.getElementById(r.chk);
    if (el) el.addEventListener("change", actualizarMarcarTodos);
  });
  actualizarMarcarTodos();

  const btn = document.getElementById("btnGenerarBackup");
  if (btn) btn.addEventListener("click", generarSeleccionados);
}
