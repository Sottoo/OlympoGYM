"use client";

import { escritorio } from "@/presentation/escritorio";

/**
 * Registro del lector de huellas desde la ventana: todo lo que pasa con la
 * conexión al servicio de HID, cada dedo que llega y qué hizo cada pantalla
 * con él. Termina en datos/huellas.log junto con lo que anotan el programa y
 * el servidor, cada línea marcada «ventana[id]» (el id cambia cada vez que la
 * ventana carga: así se ve cuándo se recargó).
 *
 * En el programa de escritorio se manda directo a Windows (no depende del
 * servidor); en un navegador, al servidor (/api/huellas/bitacora). Se junta en
 * tandas cada medio segundo para no escribir el archivo por cada línea. Nunca
 * guarda imágenes ni plantillas.
 */

const ID_VENTANA = Math.random().toString(36).slice(2, 6);
const ESPERA_ENVIO_MS = 500;
/** Si por algo no se puede mandar, no se junta más de esto (se cuentan las que se tiraron). */
const MAXIMO_EN_ESPERA = 300;
/** Lo más que aceptan de una vez electron/registroLector.cjs y /api/huellas/bitacora (MAXIMO_LINEAS). */
const LINEAS_POR_TANDA = 100;

let pendientes: { t: number; texto: string }[] = [];
let tiradas = 0;
let envio: ReturnType<typeof setTimeout> | null = null;
let vigilando = false;

/** Nunca lanza: se llama justo antes de entregar un dedo, y un error aquí lo perdería. */
export function anotarLector(texto: string): void {
  try {
    if (typeof window === "undefined") return;
    if (pendientes.length >= MAXIMO_EN_ESPERA) {
      tiradas++;
      return;
    }
    pendientes.push({ t: Date.now(), texto: String(texto) });
    envio ??= setTimeout(enviar, ESPERA_ENVIO_MS);
  } catch {
    // Solo es para diagnosticar.
  }
}

/** Igual que anotarLector, pero a lo mucho una vez cada `ms` por `clave`; dice cuántas se juntaron. */
const ultimas = new Map<string, { t: number; omitidas: number }>();
export function anotarLectorCada(clave: string, ms: number, texto: string): void {
  try {
    const u = ultimas.get(clave);
    const ahora = Date.now();
    if (u && ahora - u.t < ms) {
      u.omitidas++;
      return;
    }
    anotarLector(u?.omitidas ? `${texto} (y ${u.omitidas} veces más desde la anterior)` : texto);
    ultimas.set(clave, { t: ahora, omitidas: 0 });
  } catch {
    // Solo es para diagnosticar.
  }
}

function enviar() {
  envio = null;
  if (pendientes.length === 0) return;
  const lineas = pendientes;
  pendientes = [];
  if (tiradas > 0) {
    lineas.push({ t: Date.now(), texto: `(se perdieron ${tiradas} líneas del registro por no poder enviarlas)` });
    tiradas = 0;
  }
  // En tandas de las que el programa (y el servidor) aceptan de una vez: si no, tiraría el resto sin avisar.
  for (let i = 0; i < lineas.length; i += LINEAS_POR_TANDA) mandar({ ventana: ID_VENTANA, lineas: lineas.slice(i, i + LINEAS_POR_TANDA) });
}

function mandar(datos: { ventana: string; lineas: { t: number; texto: string }[] }) {
  // Nunca debe tumbar la ventana: el puente o fetch pueden fallar al momento (no solo al contestar).
  try {
    const puente = escritorio()?.anotarLector;
    if (puente) {
      void Promise.resolve(puente(datos)).catch(() => {});
      return;
    }
    void fetch("/api/huellas/bitacora", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(datos),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Solo es para diagnosticar.
  }
}

/** Segundos o minutos legibles para el registro. */
export function duracion(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 120_000) return `${Math.round(ms / 1000)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** Un aviso o error del servicio de HID en una línea corta (sin la imagen). */
export function describir(valor: unknown): string {
  try {
    if (valor === undefined) return "sin detalle";
    if (valor instanceof Error) return `${valor.name}: ${valor.message}`;
    const texto = JSON.stringify(valor, (clave, v) => (clave === "samples" ? "[imagen]" : typeof v === "string" && v.length > 120 ? `${v.slice(0, 120)}…` : v));
    return texto === undefined ? String(valor) : texto.slice(0, 300);
  } catch {
    try {
      return String(valor).slice(0, 300);
    } catch {
      return "(no se pudo describir)";
    }
  }
}

/**
 * Lo que pasa con la ventana y que afecta al lector: al cargar (versión,
 * pantalla), foco, si se oculta, si se va a recargar o cerrar, y errores sin
 * atender del código del lector. Una sola vez por ventana.
 */
export function vigilarVentanaParaElRegistro(): void {
  if (vigilando || typeof window === "undefined") return;
  vigilando = true;
  try {
    vigilarVentana();
  } catch {
    // Solo es para diagnosticar: nunca debe impedir que la pantalla use el lector.
  }
}

function vigilarVentana() {
  anotarLector(
    `── ventana cargada en ${location.pathname} (escritorio: ${escritorio() ? "sí" : "no, navegador"}, visible: ${document.visibilityState}, con foco: ${document.hasFocus() ? "sí" : "no"})`,
  );
  window.addEventListener("focus", () => anotarLector("la página recibió el foco"));
  window.addEventListener("blur", () => anotarLector("la página perdió el foco"));
  document.addEventListener("visibilitychange", () => anotarLector(`la página ahora está ${document.visibilityState === "visible" ? "visible" : "oculta"}`));
  window.addEventListener("pagehide", () => {
    anotarLector("── la ventana se recarga o se cierra");
    if (envio) clearTimeout(envio);
    enviar();
  });
  window.addEventListener("online", () => anotarLector("Windows dice que hay red"));
  window.addEventListener("offline", () => anotarLector("Windows dice que NO hay red"));
  // Errores sin atender que vengan de los scripts de HID o del lector (no de todo el programa).
  window.addEventListener("error", (e) => {
    const origen = `${e.filename ?? ""} ${e.message ?? ""}`;
    if (/digitalpersona|websdk|lector|huella|WebSdk|FingerprintReader/i.test(origen)) anotarLector(`error sin atender: ${e.message} (${e.filename?.split("/").pop()}:${e.lineno})`);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const texto = describir(e.reason);
    if (/websdk|0x8|HID|acquisition|channel|FingerprintReader|reader/i.test(texto)) anotarLector(`promesa rechazada sin atender: ${texto}`);
  });
}
