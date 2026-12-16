/**
 * Registro del lector de huellas (datos/huellas.log). Es el mismo archivo que
 * usa el servidor (src/infrastructure/huellas/registroDelLector.ts): ahí se ve
 * todo lo del lector junto y en orden, cada línea con quién la anotó
 * («programa:», «servidor:», «ventana[id]:»). Misma rotación: al pasar de
 * 2 MB se guarda como .1 (los anteriores como .2 y .3) y empieza otro.
 * Nunca lanza errores: solo es para diagnosticar.
 */
const fs = require("node:fs");
const path = require("node:path");

const TAMANO_MAXIMO = 2 * 1024 * 1024;
const ARCHIVOS_VIEJOS = 3;
/** Lo más que se acepta de la ventana en una tanda. */
const MAXIMO_LINEAS = 100;

const limpiarLinea = (texto) => String(texto).replace(/[\r\n\t]+/g, " ").slice(0, 600);

/**
 * Pasa huellas.log a .1 (y los anteriores a .2 y .3) si ya está lleno. El
 * servidor rota el mismo archivo: si los dos lo hacían a la vez, cada uno
 * recorría los viejos y se perdía un archivo entero (comprobado: 7 000 de
 * 12 000 líneas). Ahora primero se aparta el archivo con un nombre propio:
 * renombrar es atómico, así que solo uno lo logra; el otro ya no lo encuentra
 * y no rota. Misma lógica en src/infrastructure/huellas/registroDelLector.ts.
 */
function rotar(archivo, tamanoMaximo) {
  if (!fs.existsSync(archivo) || fs.statSync(archivo).size <= tamanoMaximo) return;
  const apartado = `${archivo}.rotando-${process.pid}`;
  try {
    fs.renameSync(archivo, apartado);
  } catch {
    return; // Ya lo está rotando el otro.
  }
  // El otro terminó de rotar justo antes y esto es el archivo nuevo, casi vacío: se regresa sin rotar.
  if (fs.statSync(apartado).size <= tamanoMaximo) {
    fs.appendFileSync(archivo, fs.readFileSync(apartado));
    fs.rmSync(apartado, { force: true });
    return;
  }
  fs.rmSync(`${archivo}.${ARCHIVOS_VIEJOS}`, { force: true });
  for (let i = ARCHIVOS_VIEJOS - 1; i >= 1; i--) {
    if (fs.existsSync(`${archivo}.${i}`)) fs.renameSync(`${archivo}.${i}`, `${archivo}.${i + 1}`);
  }
  fs.renameSync(apartado, `${archivo}.1`);
}

/** `carpeta()` da la carpeta de datos (se pide cada vez: app.getPath solo sirve con el programa listo). */
function crearRegistroDelLector(carpeta, { tamanoMaximo = TAMANO_MAXIMO } = {}) {
  function escribir(lineas) {
    let archivo;
    try {
      const dir = carpeta();
      fs.mkdirSync(dir, { recursive: true });
      archivo = path.join(dir, "huellas.log");
    } catch {
      return; // Solo es para diagnosticar.
    }
    // El servidor escribe en el mismo archivo: si los dos rotan a la vez, uno falla al renombrar.
    // Eso no debe costar la línea: se escribe igual (y se reintenta una vez si Windows lo tiene ocupado).
    try {
      rotar(archivo, tamanoMaximo);
    } catch {
      // Lo rotó el otro al mismo tiempo.
    }
    const texto = lineas.join("");
    for (let intento = 0; intento < 2; intento++) {
      try {
        fs.appendFileSync(archivo, texto);
        return;
      } catch {
        // Ocupado un instante por la rotación del otro: se intenta una vez más.
      }
    }
  }

  function anotar(texto) {
    try {
      escribir([`${new Date().toISOString()} programa: ${limpiarLinea(texto)}\n`]);
    } catch {
      // Solo es para diagnosticar.
    }
  }

  /** Lo que manda la ventana: { ventana: "id", lineas: [{ t: ms, texto }] } (ver bitacoraDelLector.ts). */
  function anotarLineasDeLaVentana(datos) {
    try {
      if (!datos || !Array.isArray(datos.lineas)) return;
      const id = typeof datos.ventana === "string" ? datos.ventana.replace(/[^\w-]/g, "").slice(0, 12) || "?" : "?";
      const ahora = Date.now();
      const lineas = [];
      for (const l of datos.lineas.slice(0, MAXIMO_LINEAS)) {
        if (!l || typeof l.texto !== "string") continue;
        const t = typeof l.t === "number" && Math.abs(ahora - l.t) < 86_400_000 ? l.t : ahora;
        lineas.push(`${new Date(t).toISOString()} ventana[${id}]: ${limpiarLinea(l.texto)}\n`);
      }
      if (lineas.length > 0) escribir(lineas);
    } catch {
      // Solo es para diagnosticar.
    }
  }

  return { anotar, anotarLineasDeLaVentana };
}

module.exports = { crearRegistroDelLector, limpiarLinea };
