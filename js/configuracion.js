// Configuración > Conceptos / Monedas / Orígenes: listar, activar/desactivar,
// editar (renombrar) y eliminar cada ítem; agregar ítems nuevos.

import { getClient } from './config.js';
import { cargarTodo } from './data-service.js';
import { pedirConfirmacion } from './confirmar-modal.js';
import { abrirModalEditar } from './editar-modal.js';
import { avisarError } from './aviso-modal.js';
import { nombreMoneda, nombreOrigen } from './lookups.js';

// Título lindo para el modal de editar, según la tabla ("Editar concepto",
// no "Editar conceptos").
const TITULO_EDITAR = { conceptos: "Editar concepto", monedas: "Editar moneda", origenes: "Editar origen" };

// Conceptos "de sistema": la propia app los usa para cargar movimientos
// automáticos — "Cambio de moneda" desde js/cambio-moneda.js y
// "Conciliación" desde el botón "Δ" de Gastos > Conciliación
// (js/conciliacion.js) — buscándolos por NOMBRE, igual que esEuros() en
// distribucion.js (los ids cambian de instalación a instalación). Si Nadia
// les cambiara acá el tipo fijo/variable, los desactivara o los eliminara,
// esas pantallas dejarían de encontrarlos y la carga automática se
// rompería; por eso su fila aparece grisada, sin tipo ni interruptor
// tocables y sin botones de editar ni eliminar — nada más un ícono con la
// explicación al pasar el mouse (se acepta "conciliación" con o sin tilde,
// igual que en conciliacion.js).
const CONCEPTOS_SISTEMA = {
  "cambio de moneda": "Concepto del sistema para cargar automáticamente los movimientos de cambio.",
  "conciliación": "Concepto del sistema para cargar automáticamente los movimientos de conciliación.",
  "conciliacion": "Concepto del sistema para cargar automáticamente los movimientos de conciliación.",
};

function descripcionConceptoSistema(nombre) {
  return CONCEPTOS_SISTEMA[String(nombre || "").trim().toLowerCase()] || null;
}

// Nadia pidió poder ver, en la lista, qué moneda/origen por defecto tiene
// cargado cada concepto (hasta ahora solo se veía adentro del modal de
// editar) "como con una etiqueta con el valor elegido". Se arman hasta dos
// etiquetas chicas (una por cada campo que SÍ tenga algo cargado; si un
// concepto no tiene ninguno de los dos, no se dibuja nada acá — mismo
// criterio que la descripción opcional de Reservas, que tampoco muestra
// una línea vacía). El nombre de la moneda/origen sale de lookups.js, así
// que si algún día se referenciara un id ya borrado se vería
// "(moneda eliminada)"/"(origen eliminado)" en vez de romperse.
// El símbolo de cada moneda, como etiqueta en la lista, con el mismo
// formato que las etiquetas de moneda/origen por defecto de Conceptos. Una
// moneda sin símbolo muestra un aviso en vez de una etiqueta vacía: sin
// símbolo, las facturas imprimen el nombre completo de la moneda.
function etiquetaSimboloMoneda(it) {
  const texto = it.simbolo
    ? `Símbolo: ${it.simbolo}`
    : "Sin símbolo — en las facturas va a salir el nombre";
  return `<div class="config-item-etiquetas"><span class="chip-defecto">${texto}</span></div>`;
}

function etiquetasDefectoConcepto(it) {
  const partes = [];
  if (it.moneda_defecto_id != null) {
    partes.push(`<span class="chip-defecto">Moneda: ${nombreMoneda(it.moneda_defecto_id)}</span>`);
  }
  if (it.origen_defecto_id != null) {
    partes.push(`<span class="chip-defecto">Origen: ${nombreOrigen(it.origen_defecto_id)}</span>`);
  }
  return partes.length ? `<div class="config-item-etiquetas">${partes.join("")}</div>` : "";
}

// Nadia pidió poder marcar, desde la UI, si un concepto "es ingreso o
// egreso" — la columna conceptos.tipo_concepto_principal ya existía en la
// base (apunta a la tabla tipo_concepto: 1 = Ingreso, 2 = Egreso, 3 = No
// aplica) y ya se USABA para sugerir el tipo al elegir un concepto en
// Agregar/Editar movimiento (ver tipoSegunConcepto en js/modal.js), pero
// hasta ahora no había forma de verla ni cambiarla desde ningún lado de la
// app. Los nombres ("Ingreso"/"Egreso"/"No aplica") se dejan fijos acá, en
// vez de leerlos de la tabla tipo_concepto: esa tabla tiene RLS prendido
// SIN ninguna política (ver RIESGOS.md), así que si la app la consultara
// le devolvería 0 filas sin ningún error — mismo motivo por el que
// tipoSegunConcepto en modal.js ya trabaja directo con los números 1/2/3
// en vez de buscar el nombre en esa tabla.
const NOMBRE_TIPO_PRINCIPAL = { 1: "Ingreso", 2: "Egreso", 3: "No aplica" };

// Chip de texto igual en espíritu al de Fijo/Variable (mismo tamaño, mismo
// patrón de toggle), con los colores celeste/fucsia de la app (var(--accent)/
// var(--brand-fucsia)) para Ingreso/Egreso — los mismos que ya usan los
// toggles de Agregar/Editar movimiento y de Editar concepto (ver entrada 25
// del changelog). Antes este chip usaba var(--income)/var(--expense) (rojo/
// verde, los mismos colores que los montos de Gastos y los gráficos de
// Distribución) a propósito, para distinguirlo del celeste de Tipo — pero
// Nadia después pidió que Ingreso/Egreso sea celeste/fucsia en TODOS lados
// donde aparece, no solo en los dos modales (entrada 27). Un concepto sin
// tipo_concepto_principal cargado (no debería pasar, pero por las dudas) se
// trata como Egreso — mismo criterio de respaldo que ya usa
// tipoSegunConcepto() en modal.js.
function chipSignoConcepto(tabla, it) {
  const esIngreso = it.tipo_concepto_principal === 1;
  return `<button type="button" class="tipo-chip ${esIngreso ? "ingreso" : "egreso"}" data-toggle-signo="${tabla}:${it.id}" title="Tocá para cambiar entre Ingreso y Egreso">${esIngreso ? "Ingreso" : "Egreso"}</button>`;
}

export function renderConfigLista(tabla, items, contenedorId) {
  const el = document.getElementById(contenedorId);
  // Por ahora "Tipo" (Fijo/Variable) es un campo propio de Conceptos, no de
  // Monedas ni Orígenes — por eso esta función (compartida entre las tres)
  // solo agrega la columna y el encabezado cuando tabla === "conceptos".
  const esConceptos = tabla === "conceptos";
  if (items.length === 0) {
    el.innerHTML = `<div class="empty">Todavía no agregaste nada acá.</div>`;
    return;
  }
  // Antes había acá un encabezado fijo ("Tipo" / "Movimiento" / "Estado")
  // arriba de la lista. Nadia pidió sacarlo (ya sabe qué es cada chip, y en
  // pantallas angostas el texto "Movimiento" quedaba cortado contra
  // "Estado" pese al ajuste de word-break) — cada chip ya es autoexplicativo
  // por su propio texto ("Fijo"/"Variable", "Ingreso"/"Egreso"), así que no
  // hace falta rótulo de columna.
  el.innerHTML = items.map(it => {
    const esFijo = it.tipo_gasto === "fijo";
    const descripcionSistema = esConceptos ? descripcionConceptoSistema(it.nombre) : null;
    // Chip de texto (no otro switch mudo al lado del de Activo): dice "Fijo"
    // o "Variable" directamente, así no hace falta memorizar qué lado es
    // cuál — el encabezado de arriba es un refuerzo, no la única pista.
    // Para un concepto de sistema es un <span>, no un <button>: no tiene
    // data-toggle-tipo, así que ni siquiera queda enganchado ningún listener.
    const chipTipo = esConceptos
      ? (descripcionSistema
          ? `<span class="tipo-chip tipo-chip-disabled ${esFijo ? "fijo" : "variable"}">${esFijo ? "Fijo" : "Variable"}</span>`
          : `<button type="button" class="tipo-chip ${esFijo ? "fijo" : "variable"}" data-toggle-tipo="${tabla}:${it.id}" title="Tocá para cambiar entre Fijo y Variable">${esFijo ? "Fijo" : "Variable"}</button>`)
      : "";
    // "Cambio de moneda"/"Conciliación" ya vienen con tipo_concepto_principal
    // = 3 ("No aplica") cargado en la base: pueden generar tanto un ingreso
    // como un egreso según el movimiento real, así que acá NO se ofrece
    // como un tercer estado tocable del toggle (que es a propósito binario,
    // Ingreso/Egreso nomás, como pidió Nadia) — se muestra fijo y grisado,
    // igual de intocable que el resto de su fila.
    const chipSigno = esConceptos
      ? (descripcionSistema
          ? `<span class="tipo-chip tipo-chip-disabled">${NOMBRE_TIPO_PRINCIPAL[it.tipo_concepto_principal] || "No aplica"}</span>`
          : chipSignoConcepto(tabla, it))
      : "";
    const etiquetasDefecto = esConceptos ? etiquetasDefectoConcepto(it)
      : (tabla === "monedas" ? etiquetaSimboloMoneda(it) : "");

    if (descripcionSistema) {
      // Fila grisada de un concepto de sistema: se ve el nombre y el estado
      // actual (tipo/activo) pero nada es tocable — ni tipo, ni el
      // interruptor (queda con "disabled"), ni editar/eliminar (esos
      // botones directamente no se dibujan). El "title" de la fila entera
      // muestra la explicación al pasar el mouse por cualquier parte,
      // reforzada con el ícono ℹ del lugar donde iban editar/eliminar.
      return `
      <div class="config-item config-item-sistema" title="${descripcionSistema}">
        <div class="info">
          <span class="nombre ${it.activo ? "" : "inactivo"}">${it.nombre}</span>
          ${etiquetasDefecto}
        </div>
        ${chipTipo}
        ${chipSigno}
        <label class="switch switch-disabled">
          <input type="checkbox" ${it.activo ? "checked" : ""} disabled />
          <span class="slider"></span>
        </label>
        <span class="icon-btn icon-btn-info" title="${descripcionSistema}">ℹ</span>
      </div>
    `;
    }

    return `
    <div class="config-item">
      <div class="info">
        <span class="nombre ${it.activo ? "" : "inactivo"}">${it.nombre}</span>
        ${etiquetasDefecto}
      </div>
      ${chipTipo}
      ${chipSigno}
      <label class="switch">
        <input type="checkbox" ${it.activo ? "checked" : ""} data-toggle="${tabla}:${it.id}" />
        <span class="slider"></span>
      </label>
      <button class="icon-btn" data-editar-item="${tabla}:${it.id}" title="Editar">✎</button>
      <button class="icon-btn" data-eliminar="${tabla}:${it.id}" title="Eliminar">🗑</button>
    </div>
  `;
  }).join("");

  el.querySelectorAll("[data-toggle-tipo]").forEach(chip => {
    chip.addEventListener("click", async () => {
      const [tab, id] = chip.dataset.toggleTipo.split(":");
      const actual = items.find(x => String(x.id) === String(id));
      const nuevoTipo = actual && actual.tipo_gasto === "fijo" ? "variable" : "fijo";
      const { error } = await getClient().from(tab).update({ tipo_gasto: nuevoTipo }).eq("id", id);
      if (error) { avisarError("Error: " + error.message); return; }
      await cargarTodo();
    });
  });

  // Toggle de Ingreso/Egreso (tipo_concepto_principal): igual patrón que el
  // de Tipo de arriba, pero guardando 1 (Ingreso) o 2 (Egreso) — nunca 3
  // ("No aplica"), que queda reservado a los conceptos de sistema y no es
  // alcanzable tocando este chip.
  el.querySelectorAll("[data-toggle-signo]").forEach(chip => {
    chip.addEventListener("click", async () => {
      const [tab, id] = chip.dataset.toggleSigno.split(":");
      const actual = items.find(x => String(x.id) === String(id));
      const nuevoSigno = actual && actual.tipo_concepto_principal === 1 ? 2 : 1;
      const { error } = await getClient().from(tab).update({ tipo_concepto_principal: nuevoSigno }).eq("id", id);
      if (error) { avisarError("Error: " + error.message); return; }
      await cargarTodo();
    });
  });

  el.querySelectorAll("[data-toggle]").forEach(chk => {
    chk.addEventListener("change", async () => {
      const [tab, id] = chk.dataset.toggle.split(":");
      const { error } = await getClient().from(tab).update({ activo: chk.checked }).eq("id", id);
      if (error) { avisarError("Error: " + error.message); return; }
      await cargarTodo();
    });
  });
  el.querySelectorAll("[data-editar-item]").forEach(btn => {
    btn.addEventListener("click", () => {
      const [tab, id] = btn.dataset.editarItem.split(":");
      const actual = items.find(x => String(x.id) === String(id));
      if (!actual) return;
      // Moneda/origen y Signo (Ingreso/Egreso) por defecto: solo para
      // Conceptos (ver el comentario de arriba de editar-modal.js). Acá no
      // hace falta pasar la lista de monedas/orígenes: el modal ya la lee
      // de state.js directamente.
      const extra = tab === "conceptos"
        ? {
            campoMoneda: "moneda_defecto_id", monedaId: actual.moneda_defecto_id,
            campoOrigen: "origen_defecto_id", origenId: actual.origen_defecto_id,
            campoSigno: "tipo_concepto_principal", signoValor: actual.tipo_concepto_principal,
          }
        // El símbolo es solo de las Monedas: es lo que sale al lado de cada
        // importe en una factura emitida en esa moneda.
        : tab === "monedas"
        ? { campoSimbolo: "simbolo", simbolo: actual.simbolo }
        : {};
      abrirModalEditar({ tabla: tab, id, nombre: actual.nombre, titulo: TITULO_EDITAR[tab], ...extra });
    });
  });
  el.querySelectorAll("[data-eliminar]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const [tab, id] = btn.dataset.eliminar.split(":");
      const actual = items.find(x => String(x.id) === String(id));
      const confirmado = await pedirConfirmacion({
        titulo: "¿Eliminar esta opción?",
        lineas: [
          `Vas a eliminar <strong>${actual ? actual.nombre : "esta opción"}</strong>.`,
          "Si ya está usada en algún movimiento o en una factura emitida, la base no va a dejar borrarla. En ese caso podés desactivarla con el interruptor: deja de aparecer como opción y no se pierde el historial.",
        ],
        peligro: true,
        textoSi: "Sí, eliminala",
        textoNo: "No, dejala",
      });
      if (!confirmado) return;
      const { error } = await getClient().from(tab).delete().eq("id", id);
      if (error) {
        // 23503 = violación de clave foránea: significa que este
        // concepto/moneda/origen ya está usado en otra tabla, así que la
        // base de datos no deja borrarlo. Puede ser un movimiento, una
        // conciliación, un tipo de cambio o —desde que existen facturas—
        // una factura emitida: la columna facturas.moneda_id va con
        // "on delete restrict" justamente para esto.
        if (error.code === "23503") {
          avisarError(
            "Ya está usado en movimientos cargados o en una factura emitida, así que no se puede eliminar: si se borrara, esos registros quedarían apuntando a algo que no existe. Desactivalo con el interruptor de la izquierda y deja de aparecer como opción, sin perder el historial.",
            "No se puede eliminar"
          );
        } else {
          avisarError("Error: " + error.message);
        }
        return;
      }
      await cargarTodo();
    });
  });
}

export function setupAddItemRows() {
  document.querySelectorAll(".add-item-row").forEach(row => {
    const btn = row.querySelector("button[data-tabla]");
    // La fila de "agregar" de Reservas también usa la clase .add-item-row
    // (mismo estilo visual), pero se arma y se conecta aparte en
    // reservas.js porque tiene un campo más (cantidad); acá se salta, si
    // no explotaba tratando de leer data-tabla/data-input de un botón que
    // no los tiene.
    if (!btn) return;
    const tabla = btn.dataset.tabla;
    const input = document.getElementById(btn.dataset.input);

    async function agregarItem() {
      const nombre = input.value.trim();
      if (!nombre) return;
      const { error } = await getClient().from(tabla).insert({ nombre });
      if (error) { avisarError("Error agregando: " + error.message); return; }
      input.value = "";
      await cargarTodo();
    }

    btn.addEventListener("click", agregarItem);
    // Enter en el campo de texto agrega el ítem sin necesidad de hacer clic
    // en el botón (igual para conceptos, monedas y orígenes).
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      agregarItem();
    });
  });
}
