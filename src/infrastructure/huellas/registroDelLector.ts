import "server-only";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import path from "node:path";
import { entorno } from "../config/entorno";

/**
 * Registro de lo que pasa con cada huella (huellas.log, junto a la base de
 * datos). Sirve para diagnosticar desde lejos «la lee pero no la reconoce» o
 * «el lector no responde». Lo escriben tres partes del programa, cada una con
 * su prefijo:
 *   · «servidor:» — la comparación de huellas (esta función).
 *   · «programa:» — el programa de escritorio: el agente de HID, la
 *     suspensión, la ventana (electron/main.cjs).
 *   · «ventana[id]:» — la conexión con el lector: cada aviso del servicio de
 *     HID, cada dedo que llega, cada renovación (lectorDeHuellas.ts).
 * Nunca guarda imágenes ni plantillas. Cuando pasa de 2 MB se guarda como
 * huellas.log.1 (y los anteriores como .2 y .3) y empieza otro.
 * La misma rotación está en electron/main.cjs.
 */
const TAMANO_MAXIMO = 2 * 1024 * 1024;
const ARCHIVOS_VIEJOS = 3;

/**
 * El programa rota el mismo archivo (electron/registroLector.cjs): si los dos
 * lo hacían a la vez se perdía un archivo entero. Primero se aparta con un
 * nombre propio (renombrar es atómico: solo uno lo logra) y solo ese rota.
 */
function rotar(archivo: string) {
  if (!existsSync(archivo) || statSync(archivo).size <= TAMANO_MAXIMO) return;
  const apartado = `${archivo}.rotando-${process.pid}`;
  try {
    renameSync(archivo, apartado);
  } catch {
    return; // Ya lo está rotando el otro.
  }
  // El otro terminó de rotar justo antes y esto es el archivo nuevo, casi vacío: se regresa sin rotar.
  if (statSync(apartado).size <= TAMANO_MAXIMO) {
    appendFileSync(archivo, readFileSync(apartado));
    rmSync(apartado, { force: true });
    return;
  }
  rmSync(`${archivo}.${ARCHIVOS_VIEJOS}`, { force: true });
  for (let i = ARCHIVOS_VIEJOS - 1; i >= 1; i--) {
    if (existsSync(`${archivo}.${i}`)) renameSync(`${archivo}.${i}`, `${archivo}.${i + 1}`);
  }
  renameSync(apartado, `${archivo}.1`);
}

/** Una sola línea y no muy larga: lo que venga de la ventana no puede romper ni llenar el archivo. */
export const limpiarLinea = (texto: string) => texto.replace(/[\r\n\t]+/g, " ").slice(0, 600);

/** `origen` es quién lo anota («servidor» o, desde la ventana en un navegador, «ventana[id]»); `hora`, cuándo pasó. */
export function anotarEnRegistroDelLector(texto: string, origen = "servidor", hora = new Date()): void {
  // El registro es solo para diagnosticar: si no se puede escribir, el lector sigue funcionando.
  let archivo: string;
  let linea: string;
  try {
    mkdirSync(entorno.rutaDatos, { recursive: true });
    archivo = path.join(entorno.rutaDatos, "huellas.log");
    linea = `${Number.isFinite(hora.getTime()) ? hora.toISOString() : new Date().toISOString()} ${origen}: ${limpiarLinea(texto)}\n`;
  } catch {
    return;
  }
  // El programa escribe en el mismo archivo: si los dos rotan a la vez, uno falla al renombrar.
  // Eso no debe costar la línea: se escribe igual (y se reintenta una vez si Windows lo tiene ocupado).
  try {
    rotar(archivo);
  } catch {
    // Lo rotó el otro al mismo tiempo.
  }
  for (let intento = 0; intento < 2; intento++) {
    try {
      appendFileSync(archivo, linea);
      return;
    } catch {
      // Ocupado un instante: una vez más.
    }
  }
}

/** De servidor.log (lo que escribe el servidor al arrancar o al caerse) basta lo último. */
const COLA_SERVIDOR = 1024 * 1024;

/**
 * El .zip de «Descargar diagnóstico del lector» (página de Respaldos): todos
 * los huellas.log (el actual, .1, .2, .3 y alguno que se haya quedado a medio
 * rotar), el final de servidor.log y un leeme con la versión y la hora.
 * El cliente lo manda por WhatsApp y se lee aquí sin entrar a su computadora.
 */
export function paqueteDeDiagnostico(): { nombre: string; contenido: Uint8Array } {
  anotarEnRegistroDelLector("se descargó el diagnóstico del lector");
  const ahora = new Date();
  const archivos: Record<string, Uint8Array> = {};
  let nombres: string[] = [];
  try {
    nombres = readdirSync(entorno.rutaDatos).filter((n) => /^huellas\.log(\.[\w-]+)?$/.test(n));
  } catch {
    // Sin carpeta de datos: el leeme lo dice.
  }
  for (const n of nombres) {
    try {
      archivos[n] = readFileSync(path.join(entorno.rutaDatos, n));
    } catch {
      // Ocupado o borrado al rotar: se manda lo demás.
    }
  }
  const servidorLog = path.join(entorno.rutaDatos, "..", "servidor.log");
  try {
    const todo = readFileSync(servidorLog);
    archivos["servidor.log"] = todo.subarray(Math.max(0, todo.length - COLA_SERVIDOR));
  } catch {
    // Al desarrollar no existe.
  }
  const incluidos = Object.keys(archivos).sort();
  archivos["leeme.txt"] = strToU8(
    [
      `Diagnóstico del lector de huellas — Olimpo GYM ${entorno.versionPrograma}`,
      `Generado: ${ahora.toISOString()} (hora local ${ahora.toLocaleString("es-MX", { timeZone: entorno.zonaHoraria })})`,
      `Archivos: ${incluidos.length ? incluidos.map((n) => `${n} (${Math.ceil(archivos[n].length / 1024)} KB)`).join(", ") : "ninguno: todavía no hay registro"}`,
      "Las horas dentro de los .log están en UTC (México centro = UTC−6).",
      "",
    ].join("\r\n"),
  );
  const fecha = ahora.toLocaleDateString("sv-SE", { timeZone: entorno.zonaHoraria });
  return { nombre: `diagnostico-lector-${fecha}.zip`, contenido: zipSync(archivos, { level: 6 }) };
}
