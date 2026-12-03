// Facturas > Configuración. Son tres pantallas distintas que comparten
// archivo porque las tres son "configurar algo de la facturación" y las dos
// últimas son chiquitas:
//
//   Clientes            -> ABM completo contra la tabla "clientes"
//   Mis datos fiscales  -> formulario contra configuracion_facturas (1 fila)
//   Otros               -> mismo formulario/tabla, la parte de cobro e impuestos
//
// Decisiones ya tomadas con Nadia, para no re-discutirlas:
//
// * El ID fiscal es TEXTO, no número: su propio NIF es Y9504955N y los
//   CIF/CUIT tampoco son solo dígitos.
// * "Nombre comercial" es el nombre de fantasía (el término que usa una
//   gestoría); es opcional y, si está, es el que se muestra en la lista.
// * Un cliente se puede DESACTIVAR siempre. ELIMINAR solo si no tiene
//   facturas, y de eso se encarga la base de datos, no este archivo: cuando
//   exista la tabla "facturas", su columna cliente_id va a ir con
//   "on delete restrict", así que Postgres rechaza el borrado solo. Acá se
//   traduce ese rechazo a un cartel entendible (ver esEnUso más abajo).
//   Mientras no existan facturas, borrar un cliente funciona y está bien:
//   no hay nada que proteger todavía.
// * configuracion_facturas tiene UNA sola fila, con id = 1 garantizado por
//   un check en la tabla. Por eso acá siempre se hace update ... eq("id", 1)
//   y nunca insert: la fila la crea el SQL de instalación.

import { state } from './state.js';
import { getClient } from './config.js';
import { cargarTodo } from './data-service.js';
import { pedirConfirmacion } from './confirmar-modal.js';
import { avisar, avisarError } from './aviso-modal.js';

// Los dos países que Nadia usa van arriba de todo en cualquier combo, con
// una línea separadora, y después el resto alfabético. Son 250 países: sin
// esto, elegir España implica scrollear hasta la E todas las veces.
const PAISES_ARRIBA = ["ES", "AR"];

function paisesOrdenados() {
  const activos = state.paises.filter(p => p.activo);
  const arriba = PAISES_ARRIBA
    .map(codigo => activos.find(p => p.codigo === codigo))
    .filter(Boolean);
  const resto = activos.filter(p => !PAISES_ARRIBA.includes(p.codigo));
  return { arriba, resto };
}

// Llena un <select> de países manteniendo lo que estuviera elegido. Se
// vuelve a llamar en cada cargarTodo(), así que si no se preservara el valor
// se perdería la elección a mitad de carga de un formulario.
function poblarSelectPaises(selectId, idElegido) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  const valorPrevio = idElegido !== undefined ? idElegido : sel.value;
  const { arriba, resto } = paisesOrdenados();
  const opcion = p => `<option value="${p.id}">${escapar(p.nombre)}</option>`;
  sel.innerHTML =
    `<option value="">Elegí un país...</option>` +
    arriba.map(opcion).join("") +
    (arriba.length > 0 && resto.length > 0 ? `<option disabled>──────────</option>` : "") +
    resto.map(opcion).join("");
  if (valorPrevio !== null && valorPrevio !== undefined) sel.value = String(valorPrevio);
}

// Los nombres de clientes los escribe Nadia, así que podrían traer < o &.
// Todo lo que entra a un template string pasa por acá (mismo criterio que
// aviso-modal.js, que arma su cuerpo con textContent por la misma razón).
function escapar(texto) {
  return String(texto === null || texto === undefined ? "" : texto)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function nombrePais(paisId) {
  const p = state.paises.find(x => String(x.id) === String(paisId));
  return p ? p.nombre : "";
}

// Lo que se ve como título de un cliente: el nombre comercial si lo cargó,
// y si no el legal. Nunca vacío, porque el legal es obligatorio.
export function nombreCliente(c) {
  if (!c) return "";
  return (c.nombre_comercial && c.nombre_comercial.trim()) ? c.nombre_comercial : c.nombre_legal;
}

// Postgres devuelve el rechazo de una clave foránea con el código 23503.
// Es lo que va a pasar al intentar borrar un cliente que ya tiene facturas,
// una vez que exista esa tabla.
function esEnUso(error) {
  return error && (error.code === "23503" || /foreign key|viola.*clave|violates foreign/i.test(error.message || ""));
}

// ============================================================
// CLIENTES
// ============================================================

export function renderClientes() {
  const el = document.getElementById("listaClientes");
  if (!el) return;

  if (state.clientes.length === 0) {
    el.innerHTML = `<div class="empty">Todavía no cargaste ningún cliente.</div>`;
    return;
  }

  // Activos primero y, dentro de cada grupo, por el nombre que se muestra.
  const ordenados = state.clientes.slice().sort((a, b) => {
    if (a.activo !== b.activo) return a.activo ? -1 : 1;
    return nombreCliente(a).localeCompare(nombreCliente(b), "es");
  });

  el.innerHTML = ordenados.map(c => {
    const lugar = [c.ciudad, nombrePais(c.pais_id)].filter(Boolean).join(", ");
    return `
    <div class="config-item">
      <div class="info">
        <span class="nombre ${c.activo ? "" : "inactivo"}">${escapar(nombreCliente(c))}</span>
        <div class="detalle">${escapar(c.id_fiscal)}${lugar ? " · " + escapar(lugar) : ""}</div>
      </div>
      <label class="switch" title="${c.activo ? "Activo" : "Inactivo"}">
        <input type="checkbox" ${c.activo ? "checked" : ""} data-toggle-cliente="${c.id}" />
        <span class="slider"></span>
      </label>
      <button class="icon-btn" data-editar-cliente="${c.id}" title="Editar">✎</button>
      <button class="icon-btn" data-eliminar-cliente="${c.id}" title="Eliminar">🗑</button>
    </div>`;
  }).join("");

  el.querySelectorAll("[data-toggle-cliente]").forEach(chk => {
    chk.addEventListener("change", async () => {
      const { error } = await getClient()
        .from("clientes").update({ activo: chk.checked }).eq("id", chk.dataset.toggleCliente);
      if (error) { avisarError("Error: " + error.message); chk.checked = !chk.checked; return; }
      await cargarTodo();
    });
  });

  el.querySelectorAll("[data-editar-cliente]").forEach(btn => {
    btn.addEventListener("click", () => {
      const c = state.clientes.find(x => String(x.id) === String(btn.dataset.editarCliente));
      if (c) abrirModalCliente(c);
    });
  });

  el.querySelectorAll("[data-eliminar-cliente]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.eliminarCliente;
      const c = state.clientes.find(x => String(x.id) === String(id));
      const confirmado = await pedirConfirmacion({
        titulo: "¿Eliminar este cliente?",
        lineas: [
          `Vas a eliminar <strong>${escapar(nombreCliente(c))}</strong>.`,
          "Esto no se puede deshacer. Si lo que querés es dejar de usarlo pero conservar el historial, cerrá este cuadro y desactivalo con el interruptor.",
        ],
        peligro: true,
        textoSi: "Sí, eliminalo",
        textoNo: "No, dejalo",
      });
      if (!confirmado) return;

      const { error } = await getClient().from("clientes").delete().eq("id", id);
      if (error) {
        if (esEnUso(error)) {
          avisarError(
            "Este cliente ya tiene facturas emitidas, así que no se puede eliminar: si se borrara, esas facturas quedarían sin destinatario. Desactivalo con el interruptor y deja de aparecer al facturar.",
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

function abrirModalCliente(cliente) {
  const esNuevo = !cliente;
  document.getElementById("clienteTitulo").textContent = esNuevo ? "Nuevo cliente" : "Editar cliente";
  document.getElementById("clienteId").value = esNuevo ? "" : cliente.id;

  const poner = (id, valor) => { document.getElementById(id).value = valor || ""; };
  poner("clienteIdFiscal",        esNuevo ? "" : cliente.id_fiscal);
  poner("clienteNombreLegal",     esNuevo ? "" : cliente.nombre_legal);
  poner("clienteNombreComercial", esNuevo ? "" : cliente.nombre_comercial);
  poner("clienteDireccion",       esNuevo ? "" : cliente.direccion);
  poner("clienteCiudad",          esNuevo ? "" : cliente.ciudad);
  poner("clienteAdicional",       esNuevo ? "" : cliente.adicional);
  poner("clienteCp",              esNuevo ? "" : cliente.codigo_postal);
  poner("clienteEmail",           esNuevo ? "" : cliente.email);
  poner("clienteTelefono",        esNuevo ? "" : cliente.telefono);
  poner("clienteContactoNombre",  esNuevo ? "" : cliente.contacto_nombre);
  poner("clienteContactoApellido",esNuevo ? "" : cliente.contacto_apellido);
  poner("clienteContactoEmail",   esNuevo ? "" : cliente.contacto_email);
  poner("clienteContactoTelefono",esNuevo ? "" : cliente.contacto_telefono);

  // Un cliente nuevo arranca en España, que es lo que Nadia factura casi
  // siempre; uno existente, en el suyo.
  const paisPorDefecto = (state.paises.find(p => p.codigo === "ES") || {}).id || "";
  poblarSelectPaises("clientePais", esNuevo ? paisPorDefecto : cliente.pais_id);

  document.getElementById("clienteOverlay").classList.add("open");
  document.getElementById("clienteIdFiscal").focus();
}

function cerrarModalCliente() {
  document.getElementById("clienteOverlay").classList.remove("open");
}

// Convierte "" en null antes de mandar a la base: un campo opcional vacío
// tiene que quedar NULL, no una cadena vacía, así "¿tiene email?" es una
// sola pregunta en vez de dos.
function oNulo(id) {
  const v = document.getElementById(id).value.trim();
  return v === "" ? null : v;
}

function setupClientes() {
  const overlay = document.getElementById("clienteOverlay");
  const form = document.getElementById("formCliente");
  const btnNuevo = document.getElementById("btnNuevoCliente");
  if (!overlay || !form || !btnNuevo) return;

  btnNuevo.addEventListener("click", () => abrirModalCliente(null));
  document.getElementById("clienteClose").addEventListener("click", cerrarModalCliente);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) cerrarModalCliente(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay.classList.contains("open")) cerrarModalCliente();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const paisId = document.getElementById("clientePais").value;
    if (!paisId) { avisarError("Elegí un país."); return; }

    const datos = {
      id_fiscal:         document.getElementById("clienteIdFiscal").value.trim(),
      nombre_legal:      document.getElementById("clienteNombreLegal").value.trim(),
      nombre_comercial:  oNulo("clienteNombreComercial"),
      pais_id:           Number(paisId),
      direccion:         document.getElementById("clienteDireccion").value.trim(),
      ciudad:            document.getElementById("clienteCiudad").value.trim(),
      adicional:         oNulo("clienteAdicional"),
      codigo_postal:     document.getElementById("clienteCp").value.trim(),
      email:             oNulo("clienteEmail"),
      telefono:          oNulo("clienteTelefono"),
      contacto_nombre:   oNulo("clienteContactoNombre"),
      contacto_apellido: oNulo("clienteContactoApellido"),
      contacto_email:    oNulo("clienteContactoEmail"),
      contacto_telefono: oNulo("clienteContactoTelefono"),
    };

    const id = document.getElementById("clienteId").value;
    const cliente = getClient();
    const { error } = id
      ? await cliente.from("clientes").update(datos).eq("id", id)
      : await cliente.from("clientes").insert(datos);

    if (error) { avisarError("Error guardando: " + error.message); return; }
    cerrarModalCliente();
    await cargarTodo();
  });
}

// ============================================================
// MIS DATOS FISCALES
// ============================================================

export function renderMisDatos() {
  const form = document.getElementById("formMisDatos");
  if (!form) return;
  const cfg = state.configuracionFacturas || {};

  // Si el campo está enfocado no se pisa: cargarTodo() corre después de
  // cualquier guardado de la app y, sin este guard, escribir en el
  // formulario mientras se guarda otra cosa borraría lo tipeado.
  const poner = (id, valor) => {
    const el = document.getElementById(id);
    if (el && document.activeElement !== el) el.value = valor === null || valor === undefined ? "" : valor;
  };
  poner("misDatosNombre",    cfg.nombre);
  poner("misDatosIdFiscal",  cfg.id_fiscal);
  poner("misDatosDireccion", cfg.direccion);
  poner("misDatosCiudad",    cfg.ciudad);
  poner("misDatosAdicional", cfg.adicional);
  poner("misDatosCp",        cfg.codigo_postal);
  poner("misDatosTelefono",  cfg.telefono);
  poner("misDatosEmail",     cfg.email);
  poblarSelectPaises("misDatosPais", cfg.pais_id || "");
}

function setupMisDatos() {
  const form = document.getElementById("formMisDatos");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const paisId = document.getElementById("misDatosPais").value;
    if (!paisId) { avisarError("Elegí un país."); return; }

    const { error } = await getClient().from("configuracion_facturas").update({
      nombre:        document.getElementById("misDatosNombre").value.trim(),
      id_fiscal:     document.getElementById("misDatosIdFiscal").value.trim(),
      direccion:     document.getElementById("misDatosDireccion").value.trim(),
      ciudad:        document.getElementById("misDatosCiudad").value.trim(),
      adicional:     oNulo("misDatosAdicional"),
      codigo_postal: document.getElementById("misDatosCp").value.trim(),
      pais_id:       Number(paisId),
      telefono:      oNulo("misDatosTelefono"),
      email:         oNulo("misDatosEmail"),
    }).eq("id", 1);

    if (error) { avisarError("Error guardando: " + error.message); return; }
    await cargarTodo();
    avisar("Tus datos fiscales quedaron guardados.");
  });
}

// ============================================================
// OTROS (cómo cobrás + parámetros de la factura)
// ============================================================

// Los datos de la cuenta solo tienen sentido si cobra por transferencia.
// Se ocultan en vez de deshabilitarse para que la pantalla no muestre
// cuatro campos muertos.
function actualizarVisibilidadBanco() {
  const metodo = document.getElementById("otrosMetodoPago");
  const bloque = document.getElementById("otrosBloqueBanco");
  if (!metodo || !bloque) return;
  bloque.style.display = metodo.value === "cuenta_bancaria" ? "block" : "none";
}

export function renderOtros() {
  const form = document.getElementById("formOtros");
  if (!form) return;
  const cfg = state.configuracionFacturas || {};

  const poner = (id, valor) => {
    const el = document.getElementById(id);
    if (el && document.activeElement !== el) el.value = valor === null || valor === undefined ? "" : valor;
  };
  poner("otrosMetodoPago",  cfg.metodo_pago || "cuenta_bancaria");
  poner("otrosBancoNombre", cfg.banco_nombre);
  poner("otrosBancoTitular",cfg.banco_titular);
  poner("otrosBancoIban",   cfg.banco_iban);
  poner("otrosBancoSwift",  cfg.banco_swift);
  poner("otrosIva",  cfg.iva_defecto  === undefined || cfg.iva_defecto  === null ? 21 : cfg.iva_defecto);
  poner("otrosIrpf", cfg.irpf_defecto === undefined || cfg.irpf_defecto === null ? 15 : cfg.irpf_defecto);
  actualizarVisibilidadBanco();
}

function setupOtros() {
  const form = document.getElementById("formOtros");
  if (!form) return;

  document.getElementById("otrosMetodoPago").addEventListener("change", actualizarVisibilidadBanco);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const metodo = document.getElementById("otrosMetodoPago").value;
    const iva = Number(document.getElementById("otrosIva").value);
    const irpf = Number(document.getElementById("otrosIrpf").value);
    if (!Number.isFinite(iva) || iva < 0 || iva > 100) { avisarError("El IVA tiene que ser un número entre 0 y 100."); return; }
    if (!Number.isFinite(irpf) || irpf < 0 || irpf > 100) { avisarError("El IRPF tiene que ser un número entre 0 y 100."); return; }

    if (metodo === "cuenta_bancaria" && !document.getElementById("otrosBancoIban").value.trim()) {
      avisarError("Si cobrás por cuenta bancaria, cargá al menos el IBAN: es el dato que va en la factura para que te puedan pagar.");
      return;
    }

    // Si pasa a Efectivo, los datos del banco NO se borran: se guardan
    // igual y quedan ahí para cuando vuelva a elegir cuenta bancaria. Lo
    // que decide qué sale en la factura es metodo_pago, no si el IBAN está
    // cargado.
    const { error } = await getClient().from("configuracion_facturas").update({
      metodo_pago:   metodo,
      banco_nombre:  oNulo("otrosBancoNombre"),
      banco_titular: oNulo("otrosBancoTitular"),
      banco_iban:    oNulo("otrosBancoIban"),
      banco_swift:   oNulo("otrosBancoSwift"),
      iva_defecto:   iva,
      irpf_defecto:  irpf,
    }).eq("id", 1);

    if (error) { avisarError("Error guardando: " + error.message); return; }
    await cargarTodo();
    avisar("La configuración quedó guardada.");
  });
}

// ============================================================

export function renderFacturasConfig() {
  renderClientes();
  renderMisDatos();
  renderOtros();
}

export function setupFacturasConfig() {
  setupClientes();
  setupMisDatos();
  setupOtros();
}
