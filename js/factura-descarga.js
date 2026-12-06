// Cómo se baja una factura: los dos caminos que conviven a propósito.
//
// 1) TEXTO (el de siempre). Lo hace el navegador: se abre la vista previa y
//    se manda a imprimir, y Chrome ofrece "Guardar como PDF". Sale con
//    letras de verdad — se busca una palabra adentro, se copia un importe,
//    un lector automático la lee — y pesa poco. Lo que NO se puede es
//    elegir el archivo: el navegador pide una sola cosa por vez y nunca le
//    devuelve el PDF a la página. Por eso varias facturas por este camino
//    salen todas en UN archivo, una por página.
//
// 2) FOTO (el nuevo). Acá la página se saca una foto de la factura
//    (html2canvas) y arma el PDF ella misma, así que puede hacer VARIOS
//    archivos de una y meterlos en un ZIP, cada uno con su nombre. El
//    precio es que la factura deja de tener letras: es una imagen. No se
//    busca, no se copia, un lector automático no la lee y, muy ampliada,
//    se ve con grano. Pesa alrededor del doble.
//
// Cuál usar lo elige Nadia cada vez que baja varias (ver bajarSeleccionadas
// en js/emitidas.js). Una sola factura va siempre por el camino 1, que es
// el mejor: ahí no hace falta partir nada en archivos.
//
// El nombre del archivo es siempre "AAAAMMDD - Numero - Cliente", con la
// fecha de emisión. En el camino 2 se lo ponemos nosotros; en el camino 1 se lo
// sugerimos al navegador poniéndolo como título de la página mientras dura
// la impresión (Chrome usa el título como nombre propuesto) y después se
// deja el título como estaba.

// ============================================================
// NOMBRE DEL ARCHIVO
// ============================================================

// Windows no deja estos caracteres en un nombre de archivo, y adentro de un
// ZIP la barra además crearía carpetas sin querer.
function limpiarNombre(texto) {
  return String(texto || "")
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// "2026-12-04" -> "20261204". Si la fecha viniera rara se devuelve tal cual
// limpia, antes que inventar una.
function fechaCompacta(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  return m ? m[1] + m[2] + m[3] : limpiarNombre(iso);
}

export function nombreArchivo(fechaISO, numero, nombreDelCliente) {
  // Las partes que falten simplemente no aparecen, en vez de dejar un
  // " - " colgando o un archivo que se llame solo "undefined".
  const partes = [fechaCompacta(fechaISO), limpiarNombre(numero), limpiarNombre(nombreDelCliente)];
  const nombre = partes.filter(p => p).join(" - ");
  return nombre || "Factura";
}

// ============================================================
// CAMINO 1: IMPRIMIR CON UN NOMBRE SUGERIDO
// ============================================================

export function imprimirConNombre(nombre) {
  const titulo = document.title;
  if (nombre) document.title = nombre;
  // El título se devuelve cuando termina la impresión. "afterprint" avisa
  // tanto si se guardó como si se canceló; igual queda un plazo por las
  // dudas de que algún navegador no lo dispare y la pestaña se quede con el
  // nombre de la factura para siempre.
  const devolver = () => {
    document.title = titulo;
    window.removeEventListener("afterprint", devolver);
  };
  window.addEventListener("afterprint", devolver);
  setTimeout(devolver, 60000);
  window.print();
}

// ============================================================
// CAMINO 2: FOTO -> PDF -> ZIP
// ============================================================

// Ancho en el que se dibuja la factura para sacarle la foto: el mismo que
// le queda al imprimir en A4 con los márgenes del CSS (210mm de hoja menos
// 15mm de cada lado = 180mm). Así la foto sale con el mismo reparto de
// columnas que el PDF de texto y no hay dos diseños distintos.
const MM = 72 / 25.4;             // milímetros a puntos (la unidad del PDF)
const A4_ANCHO = 210 * MM;
const A4_ALTO = 297 * MM;
const MARGEN_X = 15 * MM;
const MARGEN_Y = 18 * MM;
const ANCHO_DIBUJO_PX = Math.round((210 - 30) * (96 / 25.4));   // 680 px

// "Calidad normal" (elegida por Nadia): el doble de puntos que la pantalla.
// Son unos 190 puntos por pulgada, más que suficiente para leer e imprimir;
// el triple se ve igual en pantalla y pesa el doble.
const ESCALA = 2;
const CALIDAD_JPEG = 0.85;

function bytesDeTexto(texto) {
  const salida = new Uint8Array(texto.length);
  for (let i = 0; i < texto.length; i++) salida[i] = texto.charCodeAt(i) & 0xff;
  return salida;
}

function bytesDeBase64(base64) {
  const binario = atob(base64);
  const salida = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) salida[i] = binario.charCodeAt(i);
  return salida;
}

function unir(pedazos) {
  let total = 0;
  pedazos.forEach(p => { total += p.length; });
  const salida = new Uint8Array(total);
  let pos = 0;
  pedazos.forEach(p => { salida.set(p, pos); pos += p.length; });
  return salida;
}

function num(n) {
  return (Math.round(n * 100) / 100).toString();
}

// Arma un PDF de una página (o de las que hagan falta) con la foto adentro.
//
// No se usa ninguna librería para esto: un PDF con una imagen JPEG es un
// archivo de texto con la foto pegada tal cual en el medio (el JPEG viaja
// sin tocar, "DCTDecode"), más una tablita al final que dice en qué byte
// empieza cada parte. Eso último es lo único delicado y por eso se va
// anotando la posición a medida que se escribe, en vez de calcularla
// después.
//
// Si la factura es más larga que una hoja, la foto se reparte en varias
// páginas: la MISMA imagen se dibuja corrida hacia arriba en cada una, así
// que el archivo no pesa más por tener más páginas.
export function pdfDeFoto(jpeg, anchoPx, altoPx) {
  const anchoDibujo = A4_ANCHO - 2 * MARGEN_X;
  const altoDibujo = anchoDibujo * altoPx / anchoPx;
  const altoUtil = A4_ALTO - 2 * MARGEN_Y;
  const paginas = Math.max(1, Math.ceil(altoDibujo / altoUtil - 0.001));

  // Numeración de los objetos: 1 catálogo, 2 lista de páginas, 3 la foto, y
  // después una página y su contenido por cada hoja.
  const idPagina = i => 4 + i * 2;
  const idContenido = i => 5 + i * 2;
  const total = 3 + paginas * 2;

  const pedazos = [];
  const posiciones = new Array(total + 1).fill(0);
  let pos = 0;
  const escribir = bytes => { pedazos.push(bytes); pos += bytes.length; };
  const texto = t => escribir(bytesDeTexto(t));
  const abrirObjeto = id => { posiciones[id] = pos; texto(id + " 0 obj\n"); };

  texto("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n");

  abrirObjeto(1);
  texto("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  abrirObjeto(2);
  const hijos = [];
  for (let i = 0; i < paginas; i++) hijos.push(idPagina(i) + " 0 R");
  texto("<< /Type /Pages /Kids [" + hijos.join(" ") + "] /Count " + paginas + " >>\nendobj\n");

  abrirObjeto(3);
  texto(
    "<< /Type /XObject /Subtype /Image /Width " + anchoPx + " /Height " + altoPx +
    " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + jpeg.length + " >>\nstream\n"
  );
  escribir(jpeg);
  texto("\nendstream\nendobj\n");

  for (let i = 0; i < paginas; i++) {
    abrirObjeto(idPagina(i));
    texto(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + num(A4_ANCHO) + " " + num(A4_ALTO) + "]" +
      " /Resources << /XObject << /Foto 3 0 R >> >> /Contents " + idContenido(i) + " 0 R >>\nendobj\n"
    );

    // La imagen se ancla por abajo, así que para que en la primera hoja se
    // vea el PRINCIPIO de la factura hay que empujarla hacia arriba todo lo
    // que mide, y en cada hoja siguiente bajarla una hoja útil.
    const y = (A4_ALTO - MARGEN_Y) - altoDibujo + i * altoUtil;
    const orden = "q " + num(anchoDibujo) + " 0 0 " + num(altoDibujo) + " " + num(MARGEN_X) + " " + num(y) + " cm /Foto Do Q\n";
    abrirObjeto(idContenido(i));
    texto("<< /Length " + orden.length + " >>\nstream\n" + orden + "endstream\nendobj\n");
  }

  const inicioTabla = pos;
  let tabla = "xref\n0 " + (total + 1) + "\n0000000000 65535 f \n";
  for (let id = 1; id <= total; id++) {
    tabla += String(posiciones[id]).padStart(10, "0") + " 00000 n \n";
  }
  tabla += "trailer\n<< /Size " + (total + 1) + " /Root 1 0 R >>\nstartxref\n" + inicioTabla + "\n%%EOF\n";
  texto(tabla);

  return unir(pedazos);
}

// Dibuja la factura fuera de la pantalla y le saca la foto. Fuera de la
// pantalla y no escondida: algo con display:none no se puede fotografiar
// porque el navegador ni siquiera calcula cómo se vería.
async function fotoDeFactura(html) {
  if (!window.html2canvas) {
    throw new Error("No se pudo cargar la herramienta que saca la foto de la factura. Probá recargando la página.");
  }
  const caja = document.createElement("div");
  caja.style.cssText =
    "position:fixed; left:-10000px; top:0; width:" + ANCHO_DIBUJO_PX + "px; " +
    "background:#fff; padding:0; margin:0; z-index:-1;";
  caja.innerHTML = html;
  document.body.appendChild(caja);
  try {
    const papel = caja.firstElementChild || caja;
    const lienzo = await window.html2canvas(papel, {
      scale: ESCALA,
      backgroundColor: "#ffffff",
      logging: false,
      useCORS: true,
      windowWidth: ANCHO_DIBUJO_PX,
    });
    const base64 = lienzo.toDataURL("image/jpeg", CALIDAD_JPEG).split(",")[1];
    return { jpeg: bytesDeBase64(base64), ancho: lienzo.width, alto: lienzo.height };
  } finally {
    caja.remove();
  }
}

export async function pdfDeFactura(html) {
  const foto = await fotoDeFactura(html);
  return pdfDeFoto(foto.jpeg, foto.ancho, foto.alto);
}

// Dos facturas del mismo día al mismo cliente se llamarían igual y adentro
// del ZIP una pisaría a la otra sin avisar. La segunda pasa a ser "(2)".
function sinRepetir(usados, nombre) {
  let candidato = nombre;
  let n = 2;
  while (usados.has(candidato.toLowerCase())) candidato = nombre + " (" + n++ + ")";
  usados.add(candidato.toLowerCase());
  return candidato;
}

export function bajarArchivo(blob, nombre) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// facturas: [{ nombre, html }]. "avisarAvance" se llama con (hechas, total)
// para poder mostrar por dónde va, porque fotografiar veinte facturas tarda
// unos segundos y si no parece que la app se colgó.
export async function bajarZipDeFacturas(facturas, nombreZip, avisarAvance) {
  if (!window.JSZip) {
    throw new Error("No se pudo cargar la herramienta que arma el ZIP. Probá recargando la página.");
  }
  const zip = new window.JSZip();
  const usados = new Set();
  for (let i = 0; i < facturas.length; i++) {
    if (avisarAvance) avisarAvance(i, facturas.length);
    const pdf = await pdfDeFactura(facturas[i].html);
    zip.file(sinRepetir(usados, facturas[i].nombre) + ".pdf", pdf);
  }
  if (avisarAvance) avisarAvance(facturas.length, facturas.length);
  const blob = await zip.generateAsync({ type: "blob" });
  bajarArchivo(blob, nombreZip);
}
