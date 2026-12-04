// Estado compartido de la aplicación. Es un solo objeto mutable para que
// cualquier módulo pueda leer y modificar sus propiedades sin tener que
// reasignar el import (los módulos ES no permiten reasignar un binding
// importado, pero sí modificar las propiedades de un objeto importado).

export const state = {
  conceptos: [],
  monedas: [],
  origenes: [],
  movimientos: [],
  tipoActual: "egreso",
  editandoId: null,
  // Cantidad (a pedido de Nadia): un signo (</=/>) y un número, para
  // filtrar Gastos > Movimientos por importe (ver aplicarFiltros en
  // gastos.js). "cantidadSigno" arranca en ">" (el caso más común, "más de
  // tanto") pero no filtra nada hasta que "cantidadValor" tenga un número
  // cargado.
  filtros: {
    texto: "", mes: "", tipo: "", concepto: "", origen: "", moneda: "",
    cantidadSigno: ">", cantidadValor: "",
  },
  // Gastos > Movimientos: paginación de la lista. "porPagina" (10, 50 o
  // 100) arranca en 10 acá, pero cargarTodo() lo pisa enseguida con lo
  // último guardado en la tabla configuracion_general (clave
  // "movimientos_por_pagina"), así se recuerda sin importar desde qué
  // navegador o dispositivo entres. "pagina" en cambio es solo de esta
  // visita: arranca siempre en la primera y vuelve a la 1 cada vez que se
  // toca un filtro o se cambia cuántos movimientos se muestran.
  paginacion: { porPagina: 10, pagina: 1 },
  // Estado de los tildes de conciliación en curso (todavía no cerrado con
  // "Conciliar mes"). Clave "origen::moneda" -> true/false. Se guarda en la
  // tabla conciliacion_checks para no perderlo si se recarga la página o se
  // sigue tildando otro día dentro del mismo mes.
  conciliacionChecks: {},
  // Dashboard > Distribución. "mes" (para Mensual) se completa con el mes
  // actual la primera vez que se renderiza. "ordenHistorico" es el orden de
  // las filas en Histórica ("asc" = más antiguo primero, por defecto;
  // "desc" = más reciente primero); no se guarda entre sesiones, se elige
  // cada vez que se entra. Qué conceptos y monedas se incluyen en los
  // reportes no se guarda acá: son las columnas *.incluir_en_distribucion
  // (así se recuerdan entre sesiones, igual que "activo").
  // "convertirEuros" (tildar "Convertir todo a Euros" en Monedas a incluir)
  // arranca en false acá, pero cargarTodo() lo pisa enseguida con lo último
  // guardado en la tabla configuracion_general (ver state.configuracionGeneral
  // más abajo), así se recuerda sin importar desde qué navegador o
  // dispositivo entres. "ordenHistorico" en cambio sí arranca de cero cada
  // vez que se entra.
  distribucion: { mes: "", ordenHistorico: "asc", convertirEuros: false },
  // Dashboard > Flujo de caja: tiene su PROPIO "mes" (no el de Distribución
  // > Mensual), para poder mirar un mes distinto del que está elegido ahí —
  // a propósito, a pedido de Nadia. Se completa con el mes actual la
  // primera vez que se renderiza, igual que distribucion.mes. Desde que
  // Flujo de caja también tiene sus propias sub-pestañas Mensual/Histórica
  // (a pedido de Nadia, espejo de Distribución), "ordenHistorico" es el
  // orden de esa Histórica — independiente de distribucion.ordenHistorico,
  // mismo criterio que ese: no se guarda entre sesiones, arranca en "asc"
  // cada vez que se entra. Qué conceptos entran (incluir_en_flujo_caja) SÍ
  // es compartido entre Mensual y Histórica de acá, a pedido de Nadia —
  // mismo mecanismo que Distribución (una sola lista arriba de las dos).
  flujoCaja: { mes: "", ordenHistorico: "asc" },
  // Dashboard > Snapshot: qué mes mirar. Por defecto (string vacío) se
  // completa con el mes actual la primera vez que se renderiza, igual que
  // distribucion.mes/flujoCaja.mes — con esa diferencia: mientras el mes
  // elegido siga siendo el actual, el pivot se calcula EXACTAMENTE como
  // antes de que existiera este selector (todos los movimientos sin
  // importar la fecha, con el tipo de cambio más reciente cargado). Elegir
  // cualquier OTRO mes activa el modo "foto histórica": solo entran los
  // movimientos con fecha hasta el fin de ese mes, convertidos con el tipo
  // de cambio de ESE mes (mismo criterio que ya usan Evolución/Distribución/
  // Flujo de caja), no con el más reciente. No tiene "ordenHistorico"
  // porque Snapshot no tiene sub-pestaña Histórica.
  snapshot: { mes: "" },
  // Configuración > Tipo de cambio: una fila por cada combinación
  // mes-moneda con un valor cargado (tabla tipos_cambio). La usa
  // "Convertir todo a Euros" de Distribución para pasar todo a euros.
  tiposCambio: [],
  // Configuración > Reservas: montos reservados en euros (nombre, cantidad,
  // descripción opcional y activo/inactivo), con su propio ABM (reservas.js).
  reservas: [],
  // Gastos > Asignación: cuánto de cada cuenta está destinado a cada
  // reserva (tabla asignaciones: origen_id, reserva_id, monto en euros).
  // Una fila por combinación cuenta-reserva; las combinaciones sin plata
  // asignada simplemente no tienen fila.
  asignaciones: [],
  // Gastos > Conciliación: el histórico de meses ya cerrados (tabla
  // conciliaciones). Es la foto que quedó guardada de cada cierre: mes,
  // saldo, si estaba tildado y cuándo se guardó. No se usa para calcular
  // nada, solo para mostrar cuándo fue la última vez que se concilió cada
  // combinación de origen y moneda.
  conciliaciones: [],
  // Dashboard > Evolución: la nota libre de cada mes (tabla
  // evolucion_comentarios: mes/comentario). Qué movimientos son
  // "excepcionales" no vive acá: es la columna movimientos.excepcional, así
  // que viaja con cada movimiento.
  evolucionComentarios: [],
  // Preferencias generales de la app, guardadas en Supabase (tabla
  // configuracion_general: clave/valor) en vez del navegador, para que se
  // recuerden sin importar desde dónde entres. Por ahora tiene
  // "convertir_euros" ("true"/"false", como texto: la tabla es genérica
  // para poder sumar otras preferencias más adelante sin tener que agregar
  // columnas nuevas) y "movimientos_por_pagina" ("10" / "50" / "100",
  // también como texto), pero data-service.js guarda todas las filas acá tal
  // cual vienen, así que cualquier módulo puede leer otras claves futuras.
  configuracionGeneral: {},
  // Configuración > Backup: qué mes mirar en cada hoja que lo necesita
  // (Snapshot, Distribución mensual, Flujo de caja mensual — cada una el
  // suyo, independiente de la pantalla real de Distribución/Flujo de caja,
  // a pedido de Nadia), el rango Desde/Hasta de la hoja "Movimientos", y
  // "movTodo" — el checkbox "Todo" de Movimientos (a pedido de Nadia): si
  // está tildado, el rango Desde/Hasta se ignora al exportar y se manda
  // TODO lo cargado (los selectores quedan además deshabilitados en
  // pantalla, para que se note). Arrancan vacíos/false y se completan con
  // su valor por defecto (ver renderBackup en js/backup.js) la PRIMERA vez
  // que se entra a la pantalla, pero no se guardan entre sesiones — mismo
  // criterio que distribucion.ordenHistorico: si Nadia los cambia a mano,
  // el cambio se mantiene mientras siga en esta sesión del navegador, pero
  // al volver a entrar a la app arrancan de cero (confirmado con ella).
  // Qué reportes están tildados para exportar NO vive acá (son checkbox
  // sueltos en el HTML, sin estado propio): se leen directo del DOM al
  // tocar "Generar Excel", así que tampoco se recuerdan entre sesiones —
  // a propósito, mismo criterio.
  backup: { snapshotMes: "", distribMensualMes: "", flujoMensualMes: "", movDesde: "", movHasta: "", movTodo: false },
  // Facturas > Configuración.
  // "paises" es la lista del combo de países (tabla paises: nombre + código
  // ISO de dos letras + activo). Son 250 filas que no cambian nunca; se
  // guardan en la base, y no en el código, porque Nadia quiso poder
  // editarlas. En los combos, España y Argentina se muestran arriba de todo
  // (ver PAISES_ARRIBA en js/facturas-config.js).
  paises: [],
  // "clientes" es a quién le factura. Un cliente se desactiva (activo =
  // false) cuando deja de usarse, y solo se puede ELIMINAR si no tiene
  // facturas — eso lo garantiza la base de datos, no el JavaScript.
  clientes: [],
  // "configuracionFacturas" es LA ÚNICA FILA de la tabla
  // configuracion_facturas (id = 1, garantizado por un check en la tabla):
  // los datos fiscales de Nadia, cómo cobra (efectivo o cuenta bancaria, con
  // los datos del banco) y el IVA/IRPF por defecto. Es un objeto suelto, no
  // un array, justamente porque es una sola fila. Arranca en {} y
  // cargarTodo() lo completa.
  configuracionFacturas: {},
  // Historial de los datos QUE SE IMPRIMEN en la factura.
  //
  // Por que existe: una factura emitida tiene que poder regenerarse años
  // despues y salir IDENTICA a la que se mando. Si apuntara al cliente por
  // su id, cambiarle la direccion hoy cambiaria todas sus facturas viejas.
  // Por eso cada vez que cambia un campo impreso nace una VERSION, y la
  // factura va a apuntar a la version vigente en el momento de emitirla.
  //
  // Solo versionan los campos que salen en el papel (ID fiscal, nombre
  // legal, direccion, ciudad, adicional, codigo postal y pais). Cambiar el
  // mail, el telefono, la persona de contacto, el nombre comercial o el
  // activo/inactivo NO genera version: no se imprimen.
  //
  clientesVersiones: [],
  emisorVersiones: [],
  // Metodos de pago: efectivo y cada cuenta bancaria. NO son un ajuste sino
  // algo que Nadia TIENE: en cada factura elige con cual cobra. Por eso son
  // una lista con su propio historial y no un par de campos en
  // configuracion_facturas (que solo guarda cual es el de por defecto, en
  // metodo_pago_defecto_id).
  //
  // "datos" es texto libre a proposito: una cuenta de España lleva IBAN y
  // SWIFT/BIC y una de Argentina lleva alias y CBU. El TITULAR no esta ahi:
  // sale de configuracion_facturas.nombre, que ya tiene su propio
  // historial.
  metodosPago: [],
  metodosPagoVersiones: [],
  // Facturas emitidas y sus lineas. Una factura NO guarda el cliente ni
  // "mis datos": guarda a que VERSION apuntaba el dia que se emitio
  // (cliente_version_id, emisor_version_id, metodo_pago_version_id). Por
  // eso regenerarla años despues devuelve la misma factura. Ver la entrada
  // 58 del CONTEXTO.
  //
  // Una factura emitida no se edita ni se borra nunca: se anula (columna
  // "estado"). La numeracion es año + 4 digitos y arranca de nuevo cada 1
  // de enero, y un numero anulado NO se reutiliza: tiene que ser
  // correlativa y sin huecos.
  //
  // "estado" guarda tres valores: pendiente, pagada y anulada. "Vencida"
  // NO se guarda, se calcula (pendiente + fecha_vencimiento pasada), ver
  // estadoVisible() en js/emitidas.js.
  facturas: [],
  facturasLineas: [],
};
