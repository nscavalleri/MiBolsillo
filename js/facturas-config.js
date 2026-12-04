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
export function escapar(texto) {
  return String(texto === null || texto === undefined ? "" : texto)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function nombrePais(paisId) {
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
// HISTORIAL DE LOS DATOS QUE SE IMPRIMEN
//
// Regla: una version nueva nace SOLO si cambio un campo que sale en el
// papel. Cambiar el mail, el telefono, la persona de contacto, el nombre
// comercial o el activo/inactivo no genera nada, porque nada de eso se
// imprime. Asi el historial dice algo en vez de llenarse de ruido.
//
// Para que sirve: cuando emitamos una factura, va a apuntar a la version
// vigente en ese momento. Regenerarla años despues devuelve la MISMA
// factura aunque el cliente se haya mudado diez veces.
//
// Si agregas un campo nuevo al papel de la factura, agregalo tambien a
// estas listas o los cambios de ese campo no van a quedar registrados y
// las facturas viejas van a empezar a mentir.
// ============================================================

const CAMPOS_CLIENTE = [
  ["id_fiscal",     "ID fiscal"],
  ["nombre_legal",  "Nombre legal"],
  ["pais_id",       "País"],
  ["direccion",     "Dirección"],
  ["ciudad",        "Ciudad"],
  ["adicional",     "Adicional"],
  ["codigo_postal", "Código postal"],
];

const CAMPOS_METODO = [
  ["tipo",  "Tipo"],
  ["banco", "Banco"],
  ["datos", "Datos bancarios"],
];

const CAMPOS_EMISOR = [
  ["nombre",        "Nombre y apellido"],
  ["id_fiscal",     "ID fiscal"],
  ["pais_id",       "País"],
  ["direccion",     "Dirección"],
  ["ciudad",        "Ciudad"],
  ["adicional",     "Adicional"],
  ["codigo_postal", "Código postal"],
];

// Las versiones llegan ordenadas por fecha desde data-service.js, asi que
// la vigente es la ULTIMA. Si alguna vez se saca ese .order(), esto deja de
// ser cierto en silencio.
function versionVigenteCliente(clienteId) {
  const suyas = state.clientesVersiones.filter(v => String(v.cliente_id) === String(clienteId));
  return suyas.length ? suyas[suyas.length - 1] : null;
}

function versionVigenteMetodo(metodoId) {
  const suyas = state.metodosPagoVersiones.filter(v => String(v.metodo_pago_id) === String(metodoId));
  return suyas.length ? suyas[suyas.length - 1] : null;
}

function versionVigenteEmisor() {
  const v = state.emisorVersiones;
  return v.length ? v[v.length - 1] : null;
}

// Compara campo por campo tratando null, undefined y "" como lo mismo: un
// campo opcional que estaba vacio y sigue vacio no es un cambio, aunque la
// base devuelva null y el formulario devuelva "".
function hayCambioImpreso(campos, anterior, nuevo) {
  if (!anterior) return true;   // no hay version previa: siempre se crea
  return campos.some(([campo]) => {
    const a = anterior[campo], b = nuevo[campo];
    const vacio = x => x === null || x === undefined || x === "";
    if (vacio(a) && vacio(b)) return false;
    return String(a) !== String(b);
  });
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
      <button class="icon-btn" data-historial-cliente="${c.id}" title="Historial de cambios">🕑</button>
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

  el.querySelectorAll("[data-historial-cliente]").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.historialCliente;
      const c = state.clientes.find(x => String(x.id) === String(id));
      abrirHistorial(
        "Historial de " + nombreCliente(c),
        CAMPOS_CLIENTE,
        state.clientesVersiones.filter(v => String(v.cliente_id) === String(id))
      );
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
  poner("clienteContacto",        esNuevo ? "" : cliente.contacto);
  poner("clienteEmail",           esNuevo ? "" : cliente.email);
  poner("clienteTelefono",        esNuevo ? "" : cliente.telefono);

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
      // Un solo bloque de contacto, no uno de la empresa y otro de la
      // persona: eran el mismo dato dos veces. "contacto" guarda nombre y
      // apellido juntos, porque nunca hace falta separarlos.
      contacto:          oNulo("clienteContacto"),
      email:             oNulo("clienteEmail"),
      telefono:          oNulo("clienteTelefono"),
    };

    const id = document.getElementById("clienteId").value;
    const cliente = getClient();

    // Primero la ficha. Si es alta, se pide el id de vuelta (.select()):
    // hace falta para colgarle su primera version.
    let clienteId = id;
    if (id) {
      const { error } = await cliente.from("clientes").update(datos).eq("id", id);
      if (error) { avisarError("Error guardando: " + error.message); return; }
    } else {
      const { data, error } = await cliente.from("clientes").insert(datos).select();
      if (error) { avisarError("Error guardando: " + error.message); return; }
      clienteId = data && data[0] && data[0].id;
    }

    // Y despues la version, SOLO si cambio algo que se imprime.
    //
    // El orden importa: la ficha es la que ve Nadia, asi que si algo falla
    // preferimos que falle la version y avisarlo, antes que dejar una
    // version que no coincide con ninguna ficha. Las dos tienen que decir
    // lo mismo siempre: si alguna vez se ven distintas, el problema esta
    // en este bloque.
    const vigente = id ? versionVigenteCliente(clienteId) : null;
    if (clienteId && hayCambioImpreso(CAMPOS_CLIENTE, vigente, datos)) {
      const { error: errorVersion } = await cliente.from("clientes_versiones").insert({
        cliente_id:    Number(clienteId),
        id_fiscal:     datos.id_fiscal,
        nombre_legal:  datos.nombre_legal,
        pais_id:       datos.pais_id,
        direccion:     datos.direccion,
        ciudad:        datos.ciudad,
        adicional:     datos.adicional,
        codigo_postal: datos.codigo_postal,
      });
      if (errorVersion) {
        avisarError(
          "Los datos del cliente se guardaron, pero no se pudo registrar el cambio en el historial: " +
          errorVersion.message + " Volvé a guardar para que queden iguales.",
          "Se guardó a medias"
        );
      }
    }

    cerrarModalCliente();
    await cargarTodo();
  });
}

// ============================================================
// EL POPUP DE HISTORIAL
//
// Muestra SOLO lo que cambio en cada fecha: el valor viejo tachado y el
// nuevo al lado. La primera version se muestra como "Alta" con todos los
// campos, porque ahi no hay nada contra que comparar.
//
// Es de solo lectura: no hay forma de editar ni borrar una version desde
// la app, y tiene que seguir siendo asi. Una factura emitida va a apuntar
// a una de estas filas; si se pudieran tocar, las facturas viejas podrian
// cambiar solas.
// ============================================================

function valorLegible(campo, valor) {
  if (campo === "pais_id") return nombrePais(valor) || "—";
  if (valor === null || valor === undefined || valor === "") return "—";
  return String(valor);
}

function fechaLegible(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${dd}/${mm}/${d.getFullYear()} ${hh}:${mi}`;
}

// Arma el contenido del popup a partir de una lista de versiones ordenada
// de la mas vieja a la mas nueva. Se muestra al reves (lo ultimo arriba),
// que es lo que uno quiere ver primero.
function dibujarHistorial(campos, versiones) {
  if (!versiones || versiones.length === 0) {
    return `<div class="empty">Todavía no hay cambios registrados.</div>`;
  }

  const bloques = versiones.map((v, i) => {
    const anterior = i === 0 ? null : versiones[i - 1];

    if (!anterior) {
      const filas = campos.map(([campo, etiqueta]) =>
        `<div class="hist-campo"><span class="hist-etiqueta">${escapar(etiqueta)}</span>` +
        `<span class="hist-nuevo">${escapar(valorLegible(campo, v[campo]))}</span></div>`
      ).join("");
      return `<div class="hist-version">
        <div class="hist-fecha">${escapar(fechaLegible(v.creado_en))} · Alta</div>
        ${filas}
      </div>`;
    }

    const cambiados = campos.filter(([campo]) => {
      const vacio = x => x === null || x === undefined || x === "";
      if (vacio(anterior[campo]) && vacio(v[campo])) return false;
      return String(anterior[campo]) !== String(v[campo]);
    });
    // No deberia pasar (solo se graba una version si algo cambio), pero si
    // alguna vez queda una fila sin diferencias, mejor decirlo que mostrar
    // un bloque vacio sin explicacion.
    if (cambiados.length === 0) {
      return `<div class="hist-version">
        <div class="hist-fecha">${escapar(fechaLegible(v.creado_en))}</div>
        <div class="hist-campo"><span class="hist-etiqueta">Sin diferencias</span></div>
      </div>`;
    }

    const filas = cambiados.map(([campo, etiqueta]) =>
      `<div class="hist-campo">
        <span class="hist-etiqueta">${escapar(etiqueta)}</span>
        <span class="hist-viejo">${escapar(valorLegible(campo, anterior[campo]))}</span>
        <span class="hist-flecha">→</span>
        <span class="hist-nuevo">${escapar(valorLegible(campo, v[campo]))}</span>
      </div>`
    ).join("");

    return `<div class="hist-version">
      <div class="hist-fecha">${escapar(fechaLegible(v.creado_en))}</div>
      ${filas}
    </div>`;
  });

  return bloques.reverse().join("");
}

function abrirHistorial(titulo, campos, versiones) {
  document.getElementById("historialTitulo").textContent = titulo;
  document.getElementById("historialCuerpo").innerHTML = dibujarHistorial(campos, versiones);
  document.getElementById("historialOverlay").classList.add("open");
}

function cerrarHistorial() {
  document.getElementById("historialOverlay").classList.remove("open");
}

function setupHistorial() {
  const overlay = document.getElementById("historialOverlay");
  if (!overlay) return;
  document.getElementById("historialClose").addEventListener("click", cerrarHistorial);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) cerrarHistorial(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay.classList.contains("open")) cerrarHistorial();
  });

  const btnMisDatos = document.getElementById("btnHistorialMisDatos");
  if (btnMisDatos) {
    btnMisDatos.addEventListener("click", () =>
      abrirHistorial("Historial de mis datos fiscales", CAMPOS_EMISOR, state.emisorVersiones));
  }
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

    const datos = {
      nombre:        document.getElementById("misDatosNombre").value.trim(),
      id_fiscal:     document.getElementById("misDatosIdFiscal").value.trim(),
      direccion:     document.getElementById("misDatosDireccion").value.trim(),
      ciudad:        document.getElementById("misDatosCiudad").value.trim(),
      adicional:     oNulo("misDatosAdicional"),
      codigo_postal: document.getElementById("misDatosCp").value.trim(),
      pais_id:       Number(paisId),
      telefono:      oNulo("misDatosTelefono"),
      email:         oNulo("misDatosEmail"),
    };

    const { error } = await getClient().from("configuracion_facturas").update(datos).eq("id", 1);
    if (error) { avisarError("Error guardando: " + error.message); return; }

    // Igual que con los clientes: version nueva solo si cambio algo que se
    // imprime. Cambiar el telefono o el mail no deja rastro, a proposito.
    if (hayCambioImpreso(CAMPOS_EMISOR, versionVigenteEmisor(), datos)) {
      const { error: errorVersion } = await getClient().from("emisor_versiones").insert({
        nombre:        datos.nombre,
        id_fiscal:     datos.id_fiscal,
        pais_id:       datos.pais_id,
        direccion:     datos.direccion,
        ciudad:        datos.ciudad,
        adicional:     datos.adicional,
        codigo_postal: datos.codigo_postal,
      });
      if (errorVersion) {
        avisarError(
          "Tus datos se guardaron, pero no se pudo registrar el cambio en el historial: " +
          errorVersion.message + " Volvé a guardar para que queden iguales.",
          "Se guardó a medias"
        );
        await cargarTodo();
        return;
      }
    }

    await cargarTodo();
    avisar("Tus datos fiscales quedaron guardados.");
  });
}

// ============================================================
// OTROS: metodos de pago + parametros de la factura
//
// Un metodo de pago es algo que TENES (efectivo, la cuenta del BBVA, una
// cuenta en Argentina), no un ajuste: en cada factura elegis con cual
// cobras. Por eso es un ABM con su propio historial, igual que los
// clientes, y no un formulario suelto.
//
// El TITULAR no se guarda en el metodo: sale de "Mis datos fiscales" y se
// muestra de solo lectura. Guardarlo dos veces solo serviria para que algun
// dia digan cosas distintas.
//
// El IVA y el IRPF de abajo son solo SUGERENCIAS para cuando se cree una
// factura: cada factura va a guardar los suyos. Por eso no tienen
// historial — cambiarlos no afecta a ninguna factura ya emitida.
// ============================================================

// Lo que se ve en la lista y en los combos. Para una cuenta, el nombre del
// banco; para efectivo, "Efectivo". Nadia eligio que fuera el banco y no un
// nombre aparte, asi que si tiene dos cuentas en el mismo banco se van a
// ver igual: se distinguen por los datos de abajo.
export function nombreMetodoPago(m) {
  if (!m) return "";
  if (m.tipo === "efectivo") return "Efectivo";
  return m.banco || "Cuenta bancaria";
}

export function renderMetodosPago() {
  const el = document.getElementById("listaMetodosPago");
  if (!el) return;

  if (state.metodosPago.length === 0) {
    el.innerHTML = `<div class="empty">Todavía no cargaste ningún método de pago.</div>`;
  } else {
    const ordenados = state.metodosPago.slice().sort((a, b) => {
      if (a.activo !== b.activo) return a.activo ? -1 : 1;
      return nombreMetodoPago(a).localeCompare(nombreMetodoPago(b), "es");
    });

    el.innerHTML = ordenados.map(m => {
      // Los datos bancarios son de varias lineas; en la lista se muestran
      // en una sola, separados por un punto, para que la fila no crezca.
      const resumen = m.tipo === "efectivo"
        ? "Se cobra en efectivo"
        : String(m.datos || "").split("\n").map(x => x.trim()).filter(Boolean).join(" · ");
      return `
      <div class="config-item">
        <div class="info">
          <span class="nombre ${m.activo ? "" : "inactivo"}">${escapar(nombreMetodoPago(m))}</span>
          ${resumen ? `<div class="detalle">${escapar(resumen)}</div>` : ""}
        </div>
        <label class="switch" title="${m.activo ? "Activo" : "Inactivo"}">
          <input type="checkbox" ${m.activo ? "checked" : ""} data-toggle-metodo="${m.id}" />
          <span class="slider"></span>
        </label>
        <button class="icon-btn" data-historial-metodo="${m.id}" title="Historial de cambios">🕑</button>
        <button class="icon-btn" data-editar-metodo="${m.id}" title="Editar">✎</button>
        <button class="icon-btn" data-eliminar-metodo="${m.id}" title="Eliminar">🗑</button>
      </div>`;
    }).join("");

    el.querySelectorAll("[data-toggle-metodo]").forEach(chk => {
      chk.addEventListener("change", async () => {
        const id = chk.dataset.toggleMetodo;
        // El metodo que esta puesto por defecto no se puede desactivar: si
        // no, al crear una factura se propondria uno que ya no se usa.
        if (!chk.checked && String(state.configuracionFacturas.metodo_pago_defecto_id) === String(id)) {
          avisarError("Este es tu método de pago por defecto. Elegí otro por defecto antes de desactivarlo.", "No se puede desactivar");
          chk.checked = true;
          return;
        }
        const { error } = await getClient().from("metodos_pago").update({ activo: chk.checked }).eq("id", id);
        if (error) { avisarError("Error: " + error.message); chk.checked = !chk.checked; return; }
        await cargarTodo();
      });
    });

    el.querySelectorAll("[data-historial-metodo]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.historialMetodo;
        const m = state.metodosPago.find(x => String(x.id) === String(id));
        abrirHistorial(
          "Historial de " + nombreMetodoPago(m),
          CAMPOS_METODO,
          state.metodosPagoVersiones.filter(v => String(v.metodo_pago_id) === String(id))
        );
      });
    });

    el.querySelectorAll("[data-editar-metodo]").forEach(btn => {
      btn.addEventListener("click", () => {
        const m = state.metodosPago.find(x => String(x.id) === String(btn.dataset.editarMetodo));
        if (m) abrirModalMetodo(m);
      });
    });

    el.querySelectorAll("[data-eliminar-metodo]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.eliminarMetodo;
        const m = state.metodosPago.find(x => String(x.id) === String(id));
        if (String(state.configuracionFacturas.metodo_pago_defecto_id) === String(id)) {
          avisarError("Este es tu método de pago por defecto. Elegí otro por defecto antes de eliminarlo.", "No se puede eliminar");
          return;
        }
        const confirmado = await pedirConfirmacion({
          titulo: "¿Eliminar este método de pago?",
          lineas: [
            `Vas a eliminar <strong>${escapar(nombreMetodoPago(m))}</strong> y su historial de cambios.`,
            "Esto no se puede deshacer. Si lo que querés es dejar de usarlo pero conservar el historial, cerrá este cuadro y desactivalo con el interruptor.",
          ],
          peligro: true,
          textoSi: "Sí, eliminalo",
          textoNo: "No, dejalo",
        });
        if (!confirmado) return;
        const { error } = await getClient().from("metodos_pago").delete().eq("id", id);
        if (error) {
          if (esEnUso(error)) {
            avisarError(
              "Este método de pago ya se usó en alguna factura, así que no se puede eliminar: si se borrara, esas facturas no podrían decir cómo se cobraron. Desactivalo con el interruptor y deja de aparecer al facturar.",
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

  // El combo del método por defecto. Solo los activos: proponer uno
  // desactivado al crear una factura no tendría sentido.
  const sel = document.getElementById("metodoDefecto");
  if (sel && document.activeElement !== sel) {
    const activos = state.metodosPago.filter(m => m.activo);
    sel.innerHTML = activos.length === 0
      ? `<option value="">No hay métodos de pago activos</option>`
      : activos.map(m => `<option value="${m.id}">${escapar(nombreMetodoPago(m))}</option>`).join("");
    const elegido = state.configuracionFacturas.metodo_pago_defecto_id;
    if (elegido !== null && elegido !== undefined) sel.value = String(elegido);
  }
}

function actualizarVisibilidadBanco() {
  const tipo = document.getElementById("metodoTipo");
  const bloque = document.getElementById("metodoBloqueBanco");
  if (!tipo || !bloque) return;
  bloque.style.display = tipo.value === "cuenta_bancaria" ? "block" : "none";
}

function abrirModalMetodo(metodo) {
  const esNuevo = !metodo;
  document.getElementById("metodoTitulo").textContent = esNuevo ? "Nuevo método de pago" : "Editar método de pago";
  document.getElementById("metodoId").value = esNuevo ? "" : metodo.id;
  document.getElementById("metodoTipo").value = esNuevo ? "cuenta_bancaria" : metodo.tipo;
  document.getElementById("metodoBanco").value = esNuevo ? "" : (metodo.banco || "");
  document.getElementById("metodoDatos").value = esNuevo ? "" : (metodo.datos || "");
  // El titular es de solo lectura y sale de Mis datos fiscales.
  document.getElementById("metodoTitular").value = state.configuracionFacturas.nombre || "";
  actualizarVisibilidadBanco();
  document.getElementById("metodoOverlay").classList.add("open");
}

function cerrarModalMetodo() {
  document.getElementById("metodoOverlay").classList.remove("open");
}

function setupMetodosPago() {
  const overlay = document.getElementById("metodoOverlay");
  const form = document.getElementById("formMetodo");
  const btnNuevo = document.getElementById("btnNuevoMetodo");
  if (!overlay || !form || !btnNuevo) return;

  btnNuevo.addEventListener("click", () => abrirModalMetodo(null));
  document.getElementById("metodoClose").addEventListener("click", cerrarModalMetodo);
  document.getElementById("metodoTipo").addEventListener("change", actualizarVisibilidadBanco);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) cerrarModalMetodo(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay.classList.contains("open")) cerrarModalMetodo();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const tipo = document.getElementById("metodoTipo").value;

    // Para efectivo no se guardan banco ni datos: la factura solo dice que
    // se cobra en efectivo. Si se cargaron y despues se cambio a efectivo,
    // se limpian, para que el historial no muestre datos de una cuenta en
    // un metodo que ya no es una cuenta.
    const datos = tipo === "efectivo"
      ? { tipo, banco: null, datos: null }
      : {
          tipo,
          banco: document.getElementById("metodoBanco").value.trim() || null,
          datos: document.getElementById("metodoDatos").value.trim() || null,
        };

    if (tipo === "cuenta_bancaria") {
      if (!datos.banco) { avisarError("Poné el nombre del banco: es lo que vas a ver al elegir el método en la factura."); return; }
      if (!datos.datos) { avisarError("Cargá los datos bancarios: es lo que necesita tu cliente para pagarte."); return; }
    }

    // Una sola fila de efectivo alcanza: dos serían indistinguibles en el
    // combo de la factura.
    const id = document.getElementById("metodoId").value;
    if (tipo === "efectivo" && state.metodosPago.some(m => m.tipo === "efectivo" && String(m.id) !== String(id))) {
      avisarError("Ya tenés cargado el efectivo como método de pago.");
      return;
    }

    const cliente = getClient();
    let metodoId = id;
    if (id) {
      const { error } = await cliente.from("metodos_pago").update(datos).eq("id", id);
      if (error) { avisarError("Error guardando: " + error.message); return; }
    } else {
      const { data, error } = await cliente.from("metodos_pago").insert(datos).select();
      if (error) { avisarError("Error guardando: " + error.message); return; }
      metodoId = data && data[0] && data[0].id;
    }

    const vigente = id ? versionVigenteMetodo(metodoId) : null;
    if (metodoId && hayCambioImpreso(CAMPOS_METODO, vigente, datos)) {
      const { error: errorVersion } = await cliente.from("metodos_pago_versiones").insert({
        metodo_pago_id: Number(metodoId),
        tipo:  datos.tipo,
        banco: datos.banco,
        datos: datos.datos,
      });
      if (errorVersion) {
        avisarError(
          "El método de pago se guardó, pero no se pudo registrar el cambio en el historial: " +
          errorVersion.message + " Volvé a guardar para que queden iguales.",
          "Se guardó a medias"
        );
      }
    }

    cerrarModalMetodo();
    await cargarTodo();
  });

  // El método por defecto se guarda aparte: es una preferencia, no un
  // método, y no versiona nada.
  const formDefecto = document.getElementById("formMetodoDefecto");
  if (formDefecto) {
    formDefecto.addEventListener("submit", async (e) => {
      e.preventDefault();
      const valor = document.getElementById("metodoDefecto").value;
      if (!valor) { avisarError("Cargá al menos un método de pago activo antes de elegir el de por defecto."); return; }
      const { error } = await getClient().from("configuracion_facturas")
        .update({ metodo_pago_defecto_id: Number(valor) }).eq("id", 1);
      if (error) { avisarError("Error guardando: " + error.message); return; }
      await cargarTodo();
      avisar("Listo, es el método que se va a proponer al crear una factura.");
    });
  }
}

export function renderOtros() {
  const form = document.getElementById("formOtros");
  if (!form) return;
  const cfg = state.configuracionFacturas || {};
  const poner = (id, valor) => {
    const el = document.getElementById(id);
    if (el && document.activeElement !== el) el.value = valor === null || valor === undefined ? "" : valor;
  };
  // Moneda por defecto: la que se propone al crear una factura. Solo las
  // activas, con su símbolo al lado para que se vea cuál es cuál.
  const selMoneda = document.getElementById("otrosMoneda");
  if (selMoneda && document.activeElement !== selMoneda) {
    const activas = state.monedas.filter(m => m.activo);
    selMoneda.innerHTML = activas.length === 0
      ? `<option value="">No hay monedas activas</option>`
      : activas.map(m => {
          const sim = (m.simbolo && m.simbolo.trim()) ? ` (${escapar(m.simbolo.trim())})` : "";
          return `<option value="${m.id}">${escapar(m.nombre)}${sim}</option>`;
        }).join("");
    if (cfg.moneda_defecto_id !== null && cfg.moneda_defecto_id !== undefined) {
      selMoneda.value = String(cfg.moneda_defecto_id);
    }
  }
  poner("otrosIva",  cfg.iva_defecto  === undefined || cfg.iva_defecto  === null ? 21 : cfg.iva_defecto);
  poner("otrosIrpf", cfg.irpf_defecto === undefined || cfg.irpf_defecto === null ? 15 : cfg.irpf_defecto);
  poner("otrosDiasVencimiento", cfg.dias_vencimiento === undefined || cfg.dias_vencimiento === null ? 15 : cfg.dias_vencimiento);
}

function setupOtros() {
  const form = document.getElementById("formOtros");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const iva = Number(document.getElementById("otrosIva").value);
    const irpf = Number(document.getElementById("otrosIrpf").value);
    if (!Number.isFinite(iva) || iva < 0 || iva > 100) { avisarError("El IVA tiene que ser un número entre 0 y 100."); return; }
    if (!Number.isFinite(irpf) || irpf < 0 || irpf > 100) { avisarError("El IRPF tiene que ser un número entre 0 y 100."); return; }
    const dias = Number(document.getElementById("otrosDiasVencimiento").value);
    if (!Number.isInteger(dias) || dias < 0 || dias > 365) { avisarError("Los días hasta el vencimiento tienen que ser un número entero entre 0 y 365."); return; }
    const monedaId = document.getElementById("otrosMoneda").value;
    if (!monedaId) { avisarError("Elegí la moneda por defecto.", "Faltan datos"); return; }

    const { error } = await getClient().from("configuracion_facturas")
      .update({ iva_defecto: iva, irpf_defecto: irpf, dias_vencimiento: dias, moneda_defecto_id: Number(monedaId) }).eq("id", 1);
    if (error) { avisarError("Error guardando: " + error.message); return; }
    await cargarTodo();
    avisar("La configuración quedó guardada.");
  });
}

// ============================================================

export function renderFacturasConfig() {
  renderClientes();
  renderMisDatos();
  renderMetodosPago();
  renderOtros();
}

export function setupFacturasConfig() {
  setupHistorial();
  setupClientes();
  setupMisDatos();
  setupMetodosPago();
  setupOtros();
}

// Alias con nombres más explícitos, para quien lo importa desde afuera
// (js/facturas.js). Adentro de este archivo se siguen usando los cortos.
export { escapar as escaparTexto, nombrePais as nombreDePais };
