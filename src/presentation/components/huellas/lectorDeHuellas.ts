"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { escritorio } from "@/presentation/escritorio";
import { anotarLector, anotarLectorCada, describir, duracion, vigilarVentanaParaElRegistro } from "./bitacoraDelLector";

/**
 * Conexión con el lector de huellas (U.are.U 4500) desde la ventana del
 * programa. El lector no se maneja directo: lo atiende el servicio de HID
 * ("HID Authentication Device Client"), que corre en la computadora, y sus
 * scripts (public/vendor/digitalpersona) hablan con él. Cada vez que alguien
 * pone el dedo llega una imagen PNG; la comparación se hace en el servidor.
 *
 * UN SOLO LECTOR PARA TODO EL PROGRAMA. Antes cada pantalla (mostrador,
 * registro de huella) creaba su propio lector al abrirse y lo apagaba al
 * salir. Al cambiar de pantalla, el servicio de HID a veces no soltaba la
 * captura a tiempo: el lector quedaba "tomado" por una conexión que ya no
 * existía, encendido pero sin entregar la huella a nadie, hasta cerrar el
 * programa. Ahora el lector se conecta una vez y se queda conectado; las
 * pantallas solo se suscriben para recibir las huellas mientras están
 * abiertas (la última abierta es la que las recibe).
 *
 * EL LECTOR SIEMPRE SE DA POR "EN PRIMER PLANO". El servicio de HID solo
 * entrega huellas a la página que dice tener el foco: los scripts de HID le
 * avisan con document.hasFocus() y los eventos focus/blur de la ventana, y si
 * la página dice "sin foco" el servicio pausa la captura (o la deja "pospuesta"
 * al conectar) sin avisar nada: el lector se ve encendido y la pantalla dice
 * "listo", pero el dedo no llega. En Electron eso pasa de verdad: tras un
 * cuadro de confirmación (window.confirm) la ventana sigue activa pero
 * document.hasFocus() se queda en false y no vuelve a llegar el evento focus
 * (comprobado en Electron 44). Reiniciar no servía porque la conexión nueva
 * volvía a decir "sin foco"; solo se arreglaba al cambiar de ventana o cerrar
 * el programa. Este programa es el único que usa el lector en la computadora,
 * así que siempre se le dice al servicio que la página tiene el foco.
 *
 * CONEXIÓN "LISTA" PERO MUERTA. Si una ventana suelta el lector de golpe
 * (se cierra el programa a la fuerza, se reinicia para actualizarse, se
 * suspende la computadora), el servicio de HID se lo sigue apartando a esa
 * ventana unos segundos: al pedir la captura contesta 0x80070057 ("ocupado").
 * Cuando por fin la suelta, la conexión nueva a veces queda "lista" (HID dijo
 * que sí y avisó que empezó a capturar) pero nunca le entrega el dedo: el
 * lector prende la luz y no pasa nada (comprobado el 24/11/2026: 2 de 3 veces
 * al reabrir la ventana justo después de cerrarla de golpe; salir al login no
 * lo arreglaba porque se seguía usando la misma conexión). Desde aquí no hay
 * forma de saberlo hasta que alguien pone el dedo, y lo único que lo arregla
 * es reconectar. Por eso la conexión se renueva sola, sin que se note:
 *   · unos segundos después de que el lector estuvo ocupado;
 *   · si HID avisa que empezó o dejó de capturar sin que se lo pidiéramos;
 *   · si pasa un minuto sin que llegue ningún dedo (red de seguridad: si algo
 *     la dejó muerta, a lo mucho dura un minuto), lo que también cubre la
 *     vuelta de la suspensión, y al volver a verse la ventana tras ocultarla.
 *
 * EL AGENTE DE HID SE REINICIA SI HACE FALTA (solo en el programa de
 * escritorio, ver electron/agenteHid.cjs). Si el lector sigue "ocupado" más de
 * 20 s (el agente puede tardar más de 5 minutos en soltar una ventana muerta),
 * se cierra y se vuelve a abrir el agente: uno nuevo no recuerda ventanas
 * muertas y suelta el lector en segundos. Y si el agente no contesta (se cerró
 * o se cayó, y nadie lo vuelve a abrir hasta reiniciar la computadora), se abre.
 *
 * TODO SE ANOTA EN EL REGISTRO DEL LECTOR (datos/huellas.log, ver
 * bitacoraDelLector.ts): cada cambio de estado, cada aviso del servicio de
 * HID, cada dedo que llega (y a qué pantalla), cada renovación, reintento y
 * reinicio del agente, y cada 30 minutos un resumen. Las conexiones se numeran
 * (#1, #2…) para seguir cuál recibió qué.
 */

export type EstadoLector =
  /** Conectando con el servicio de HID. */
  | "conectando"
  /** El servicio de HID no responde (no está instalado o no está corriendo). */
  | "sin_programa"
  /** El servicio responde, pero no hay lector conectado. */
  | "sin_lector"
  /** El servicio de HID aún le aparta el lector a una ventana que se cerró de golpe: lo suelta en segundos. */
  | "ocupado"
  /** Esperando un dedo. */
  | "listo";

interface LectorHid {
  on(evento: string, manejador: (e?: { samples?: unknown; quality?: number } | null) => void): void;
  off(): void;
  enumerateDevices(): Promise<string[]>;
  startAcquisition(formato: number): Promise<void>;
  stopAcquisition(): Promise<void>;
  /** Conexión (websocket) con el servicio de HID. La librería no la cierra sola. */
  channel?: {
    webChannel?: {
      disconnect(): void;
      isConnected(): boolean;
      resetReconnectTimer(): void;
      onConnectionSucceed: (() => void) | null;
      onConnectionFailed: (() => void) | null;
    };
  };
}

/** La conexión interna de los scripts de HID (websdk.client.ui), la que avisa del foco. */
interface ConexionHidInterna {
  prototype: { notifyFocusChanged?: (tieneFoco: boolean) => void; __olimpoSiempreConFoco?: boolean };
}

declare global {
  interface Window {
    dp?: { devices?: { FingerprintReader: new () => LectorHid } };
    WebSdkCore?: {
      channelClientImplementation?: ConexionHidInterna;
      /** Dónde y con qué clave conectarse al servicio; los scripts de HID lo guardan y nunca lo renuevan. */
      configurator?: { m_port?: number; m_srp?: unknown };
    };
  }
}

/** SampleFormat.PngImage de @digitalpersona/devices. */
const FORMATO_PNG = 5;
const SCRIPTS = ["websdk.client.ui.min.js", "core.umd.min.js", "devices.umd.min.js"].map((s) => `/vendor/digitalpersona/${s}`);
/** Si el servicio no contesta en este tiempo, se da por no disponible. */
const ESPERA_MAXIMA_MS = 8000;
/** Cada cuánto se reintenta solo mientras el servicio de HID no contesta. */
const REINTENTO_MS = 5000;
/** Lo más que se espera a que el servicio suelte el lector antes de cerrar la conexión. */
const ESPERA_AL_SOLTAR_MS = 3000;
/** Sin ningún dedo en este tiempo, la conexión se renueva por si quedó muerta (ver arriba). */
const RENOVAR_SIN_ACTIVIDAD_MS = 60_000;
/** Cada cuánto se revisa si toca renovar. */
const REVISION_MS = 15_000;
/** Después de que el lector estuvo ocupado, se renueva ya con HID limpio. */
const RENOVAR_TRAS_OCUPADO_MS = 8000;
/** Avisos de captura que llegan dentro de este tiempo después de pedirla son la respuesta a nuestro pedido. */
const MARGEN_DE_PEDIDO_MS = 2000;
/** Si el lector sigue ocupado este tiempo, se reinicia el agente de HID. */
const REINICIAR_AGENTE_TRAS_OCUPADO_MS = 20_000;
/** Si el agente no contesta este tiempo, se abre (por si se cerró o se cayó). */
const ABRIR_AGENTE_TRAS_SIN_RESPUESTA_MS = 4000;
/** Nunca dos reinicios del agente tan seguidos. */
const ENTRE_REINICIOS_DE_AGENTE_MS = 120_000;
/** Nunca dos renovaciones automáticas tan seguidas. */
const ENTRE_RENOVACIONES_MS = 10_000;
/** Lo que contesta HID ("parámetro inválido") mientras le aparta el lector a otra ventana. */
const ERROR_OCUPADO = "0x80070057";
/** Cada cuánto se anota un resumen de cómo está el lector. */
const RESUMEN_MS = 30 * 60_000;
/** Nunca revisar el USB (tarda ~1 s en Windows) más seguido que esto. */
const ENTRE_REVISIONES_USB_MS = 60_000;

/* ── Estado compartido (uno por ventana) ────────────────────────────── */

let lector: LectorHid | null = null;
let capturando = false;
let conexionEnCurso: Promise<void> | null = null;
let reintento: ReturnType<typeof setTimeout> | null = null;
let estado: EstadoLector = "conectando";
/** Último dedo (o aviso de calidad) que llegó, o la última captura lograda. */
let ultimaActividad = Date.now();
/** Cuándo pedimos por última vez empezar o detener la captura. */
let ultimoPedido = 0;
/** El lector estuvo ocupado desde la última captura lograda. */
let estuvoOcupado = false;
let renovacion: ReturnType<typeof setTimeout> | null = null;
let ultimaRenovacion = 0;
let revisionIniciada = false;
/** Desde cuándo está ocupado o sin respuesta (0 = no lo está). */
let ocupadoDesde = 0;
let sinRespuestaDesde = 0;
let ultimoReinicioDeAgente = 0;
let ultimaAperturaDeAgente = 0;
/** Hasta cuándo el agente de HID se está abriendo de nuevo (no contesta, pero no es que falte instalarlo). */
let agenteArrancandoHasta = 0;
const oyentes = new Set<() => void>();
interface Receptor {
  alLeer: { current: (imagenBase64: string) => void };
  alAvisar: { current: ((texto: string) => void) | undefined };
  /** Qué pantalla es (para el registro). */
  pantalla: string;
}

/* ── Para el registro del lector ── */
/** Número de cada conexión con HID (#1, #2…), para seguir en el registro cuál recibió qué. */
const numeroDe = new WeakMap<LectorHid, number>();
let conexionesCreadas = 0;
const n = (l: LectorHid | null) => (l ? `#${numeroDe.get(l) ?? "?"}` : "#-");
/** Desde cuándo está en el estado actual. */
let estadoDesde = Date.now();
/** Dedos que llegaron desde que se abrió la ventana, y cuándo fue el último. */
let dedosRecibidos = 0;
let ultimoDedo = 0;
let ultimaRevisionUsb = 0;
/** Durante una renovación silenciosa, los pasos normales no se anotan (solo un resumen y lo que falle). */
let silencioso = false;
const detalle = (texto: string) => {
  if (!silencioso) anotarLector(texto);
};
/** Pantallas que quieren huellas; la última abierta es la que las recibe. */
const receptores: Receptor[] = [];
const receptorActual = (): Receptor | undefined => receptores[receptores.length - 1];

/** QualityCode de @digitalpersona/core: 0 = buena, 1 = sin imagen; del 2 en adelante, el dedo se puso mal. */
const PRIMERA_CALIDAD_MALA = 2;
const AVISO_CALIDAD = "No se leyó bien el dedo. Ponlo otra vez, plano y centrado, sin moverlo.";
const AVISO_ERROR = "El lector no pudo leer el dedo. Ponlo otra vez.";

/** `motivo` solo es para el registro: por qué cambió. */
function cambiar(nuevo: EstadoLector, motivo?: string) {
  const pedido = nuevo;
  // Mientras el agente que se acaba de reiniciar abre su puerto no contesta: no es que falte el
  // programa (eso ofrecería instalarlo), sigue liberándose.
  if (nuevo === "sin_programa" && Date.now() < agenteArrancandoHasta) nuevo = "ocupado";
  if (estado !== nuevo) {
    anotarLector(
      `estado: ${estado} → ${nuevo}${pedido !== nuevo ? " (el agente de HID se está abriendo)" : ""}${motivo ? ` — ${motivo}` : ""} (llevaba ${duracion(Date.now() - estadoDesde)}, conexión ${n(lector)})`,
    );
    estadoDesde = Date.now();
    // Sin lector o sin servicio: qué ve Windows por USB (si es el cable o el programa de HID).
    if ((nuevo === "sin_lector" || nuevo === "sin_programa") && Date.now() - ultimaRevisionUsb > ENTRE_REVISIONES_USB_MS) {
      ultimaRevisionUsb = Date.now();
      void escritorio()?.revisarUsbLector?.().catch(() => {});
    }
  }
  // El reintento se programa cada vez que algo falla, aunque ya estuviera en
  // "sin_programa". Antes solo se programaba al CAMBIAR a ese estado: si el
  // servicio tardaba más de 5 s en volver (al despertar la computadora), se
  // reintentaba una vez y ya no más, y se quedaba "no disponible" para siempre.
  if (nuevo === "sin_programa" || nuevo === "ocupado") programarReintento();
  if (estado === nuevo) return;
  ocupadoDesde = nuevo === "ocupado" ? Date.now() : 0;
  sinRespuestaDesde = nuevo === "sin_programa" ? Date.now() : 0;
  estado = nuevo;
  oyentes.forEach((avisar) => avisar());
}

/** Mientras alguna pantalla use el lector y el servicio no conteste, se reintenta solo. */
function programarReintento() {
  if (reintento || receptores.length === 0) return;
  reintento = setTimeout(async () => {
    reintento = null;
    if ((estado !== "sin_programa" && estado !== "ocupado") || receptores.length === 0) return;
    anotarLectorCada("reintento", 60_000, `reintento automático (estado ${estado} desde hace ${duracion(Date.now() - estadoDesde)})`);
    await atenderAgente();
    if ((estado === "sin_programa" || estado === "ocupado") && receptores.length > 0) {
      // Cada 5 s mientras no conteste: los pasos no se anotan (las fallas sí, resumidas).
      silencioso = true;
      void reconectar(false, "reintento automático").finally(() => (silencioso = false));
    }
  }, REINTENTO_MS);
}

/**
 * Si el lector lleva rato ocupado, reinicia el agente de HID; si el agente no
 * contesta, lo abre. Solo en el programa de escritorio y con pausas largas
 * entre intentos. Al terminar, el reintento normal vuelve a conectar (y la
 * conexión olvida el puerto viejo, porque el agente nuevo abre otro).
 */
async function atenderAgente() {
  const puente = escritorio()?.reiniciarAgenteLector;
  if (!puente) return;
  const ahora = Date.now();
  try {
    if (estado === "ocupado" && ocupadoDesde && ahora - ocupadoDesde > REINICIAR_AGENTE_TRAS_OCUPADO_MS && ahora - ultimoReinicioDeAgente > ENTRE_REINICIOS_DE_AGENTE_MS) {
      ultimoReinicioDeAgente = ahora;
      anotarLector(`el lector lleva ${duracion(ahora - ocupadoDesde)} ocupado: se reinicia el agente de HID`);
      // Se marca ANTES de cerrarlo: al cerrarse, la conexión avisa del fallo enseguida.
      agenteArrancandoHasta = Date.now() + 45_000;
      const r = await puente({ forzar: true });
      agenteArrancandoHasta = r.ok ? Date.now() + 15_000 : 0;
      anotarLector(`reinicio del agente por ocupado: ${r.ok ? r.accion : `falló: ${r.error}`} en ${duracion(Date.now() - ahora)}`);
    } else if (estado === "sin_programa" && sinRespuestaDesde && ahora - sinRespuestaDesde > ABRIR_AGENTE_TRAS_SIN_RESPUESTA_MS && ahora - ultimaAperturaDeAgente > ENTRE_REINICIOS_DE_AGENTE_MS / 2) {
      ultimaAperturaDeAgente = ahora;
      anotarLector(`el servicio de HID lleva ${duracion(ahora - sinRespuestaDesde)} sin contestar: se abre el agente si no está corriendo`);
      const r = await puente({ forzar: false });
      anotarLector(`abrir el agente: ${r.ok ? r.accion : `falló: ${r.error}`} en ${duracion(Date.now() - ahora)}`);
      if (r.ok && r.accion === "abierto") {
        agenteArrancandoHasta = Date.now() + 15_000;
        cambiar("ocupado", "se acaba de abrir el agente de HID");
      }
    }
  } catch (error) {
    // Si no se pudo, se sigue reintentando como siempre.
    anotarLector(`no se pudo atender al agente de HID: ${describir(error)}`);
  }
}

function conLimite<T>(promesa: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolver, rechazar) => {
    const t = setTimeout(() => rechazar(new Error("sin respuesta del servicio de HID")), ms);
    promesa.then(
      (v) => (clearTimeout(t), resolver(v)),
      (e) => (clearTimeout(t), rechazar(e)),
    );
  });
}

/** Carga los scripts de HID una sola vez, en orden (cada uno usa al anterior). */
let cargaDeScripts: Promise<void> | null = null;
function cargarScripts(): Promise<void> {
  cargaDeScripts ??= (async () => {
    for (const src of SCRIPTS) {
      if (document.querySelector(`script[src="${src}"]`)) continue;
      await new Promise<void>((resolver, rechazar) => {
        const s = document.createElement("script");
        s.src = src;
        s.async = false;
        s.onload = () => resolver();
        s.onerror = () => rechazar(new Error(`No se pudo cargar ${src}`));
        document.head.appendChild(s);
      });
    }
    anotarLector("scripts de HID cargados");
  })().catch((error) => {
    cargaDeScripts = null;
    anotarLectorCada("scripts", 60_000, `no se pudieron cargar los scripts de HID: ${describir(error)}`);
    throw error;
  });
  return cargaDeScripts;
}

/**
 * Hace que cada conexión con el servicio de HID diga siempre "con foco" (ver
 * arriba). Se cambia el método de los scripts de HID que manda ese aviso, así
 * aplica al conectar y en cada focus/blur de la ventana. Devuelve false si los
 * scripts no traen ese método (otra versión): entonces se queda como estaba.
 */
function siempreConFoco(): boolean {
  const prototipo = window.WebSdkCore?.channelClientImplementation?.prototype;
  const original = prototipo?.notifyFocusChanged;
  if (!prototipo || typeof original !== "function") return false;
  if (prototipo.__olimpoSiempreConFoco) return true;
  prototipo.notifyFocusChanged = function (this: unknown, tieneFoco: boolean) {
    // Para el registro: cuándo HID habría pausado la captura por creer que la página no tiene el foco.
    if (!tieneFoco) anotarLectorCada("foco", 60_000, "los scripts de HID iban a avisar «sin foco» (pausaría la captura); se avisó «con foco»");
    original.call(this, true);
  };
  prototipo.__olimpoSiempreConFoco = true;
  return true;
}

/** La imagen de la muestra, en base64 normal (HID la manda en base64url, a veces dentro de un objeto). */
function imagenDeMuestra(samples: unknown): string | null {
  const primera = Array.isArray(samples) ? samples[0] : samples;
  const datos = typeof primera === "string" ? primera : (primera as { Data?: unknown; data?: unknown } | undefined)?.Data ?? (primera as { data?: unknown } | undefined)?.data;
  if (typeof datos !== "string" || !datos) return null;
  const b64 = datos.replace(/-/g, "+").replace(/_/g, "/");
  return b64 + "=".repeat((4 - (b64.length % 4)) % 4);
}

/** Crea el lector si no existe y deja la captura encendida. Nunca hay dos conexiones a la vez. */
function conectar(): Promise<void> {
  conexionEnCurso ??= (async () => {
    try {
      await cargarScripts();
      if (!siempreConFoco()) {
        console.warn("Lector de huellas: no se pudo fijar el foco; la captura puede pausarse al cambiar de ventana.");
        anotarLectorCada("sin-foco-fijo", 600_000, "AVISO: no se pudo fijar «siempre con foco» (otra versión de los scripts de HID); la captura puede pausarse");
      }
      const Lector = window.dp?.devices?.FingerprintReader;
      if (!Lector) return cambiar("sin_programa", "los scripts de HID no traen FingerprintReader");
      if (!lector) {
        const nuevo = new Lector();
        lector = nuevo;
        numeroDe.set(nuevo, ++conexionesCreadas);
        const yo = n(nuevo);
        detalle(`conexión ${yo} creada con el servicio de HID`);
        /** Un aviso que llegó a una conexión que ya se reemplazó: se ignora, pero se anota. */
        const vieja = (evento: string) => {
          if (lector === nuevo) return false;
          anotarLector(`${yo} (ya reemplazada por ${n(lector)}) recibió ${evento}: se ignora`);
          return true;
        };
        nuevo.on("DeviceConnected", (e) => {
          if (vieja("DeviceConnected")) return;
          anotarLector(`${yo}: HID avisa que se CONECTÓ el lector (${describir(e)})`);
          void iniciarCaptura();
        });
        nuevo.on("DeviceDisconnected", (e) => {
          if (vieja("DeviceDisconnected")) return;
          anotarLector(`${yo}: HID avisa que se DESCONECTÓ el lector (${describir(e)})`);
          capturando = false;
          cambiar("sin_lector", "HID avisó que se desconectó");
        });
        nuevo.on("CommunicationFailed", (e) => {
          if (vieja("CommunicationFailed")) return;
          anotarLector(`${yo}: se perdió la comunicación con el servicio de HID (${describir(e)})`);
          capturando = false;
          cambiar("sin_programa", "falló la comunicación con HID");
        });
        nuevo.on("SamplesAcquired", (e) => {
          if (vieja("un DEDO (se pierde)")) return;
          const sinDedo = ultimoDedo ? ` tras ${duracion(Date.now() - ultimoDedo)} sin dedo` : " (el primero de esta ventana)";
          ultimaActividad = Date.now();
          ultimoDedo = Date.now();
          dedosRecibidos++;
          const imagen = imagenDeMuestra(e?.samples);
          const receptor = receptorActual();
          if (!imagen) anotarLector(`${yo}: llegó un dedo pero SIN imagen usable (${describir(Array.isArray(e?.samples) ? e?.samples[0] : e?.samples)})`);
          else if (!receptor) anotarLector(`${yo}: llegó un dedo (${Math.round((imagen.length * 3) / 4 / 1024)} KB)${sinDedo}, pero ninguna pantalla lo espera: se pierde`);
          else anotarLector(`${yo}: llegó un dedo (${Math.round((imagen.length * 3) / 4 / 1024)} KB)${sinDedo} → ${receptor.pantalla}`);
          if (imagen && receptor) receptor.alLeer.current(imagen);
        });
        // Si el lector sí vio el dedo pero no lo pudo usar, se dice (antes no pasaba nada y parecía descompuesto).
        nuevo.on("QualityReported", (e) => {
          if (vieja("QualityReported")) return;
          ultimaActividad = Date.now();
          const mala = typeof e?.quality === "number" && e?.quality >= PRIMERA_CALIDAD_MALA;
          anotarLector(`${yo}: calidad del dedo ${e?.quality ?? "?"} (${e?.quality === 0 ? "buena" : e?.quality === 1 ? "sin imagen" : mala ? "mala: se pide ponerlo otra vez" : "desconocida"})`);
          if (!mala) return;
          receptorActual()?.alAvisar.current?.(AVISO_CALIDAD);
        });
        nuevo.on("ErrorOccurred", (e) => {
          if (vieja("ErrorOccurred")) return;
          anotarLector(`${yo}: el lector reportó un ERROR al leer (${describir(e)})`);
          receptorActual()?.alAvisar.current?.(AVISO_ERROR);
        });
        // HID empezó o dejó de capturar sin que se lo pidiéramos: le movió el lector a otra conexión
        // (o se lo regresó a una ventana muerta). Se renueva la nuestra para quedarnos con él.
        const avisoDeCaptura = (cual: string) => () => {
          if (vieja(cual)) return;
          const pedido = Date.now() - ultimoPedido <= MARGEN_DE_PEDIDO_MS;
          if (pedido) return detalle(`${yo}: HID confirma ${cual} (lo pedimos)`);
          anotarLector(`${yo}: HID avisa ${cual} SIN que se lo pidiéramos: se renovará la conexión`);
          programarRenovacion(3000, `HID avisó ${cual} sin pedirlo`);
        };
        nuevo.on("AcquisitionStarted", avisoDeCaptura("que empezó a capturar"));
        nuevo.on("AcquisitionStopped", avisoDeCaptura("que dejó de capturar"));
      }
      iniciarRevision();
      await iniciarCaptura();
    } catch (error) {
      cambiar("sin_programa", `no se pudo conectar: ${describir(error)}`);
    } finally {
      conexionEnCurso = null;
    }
  })();
  return conexionEnCurso;
}

/** Evita pedir la captura dos veces a la vez (al conectar y al avisar el servicio que llegó el lector). */
let capturaEnCurso: { de: LectorHid; promesa: Promise<void> } | null = null;

function iniciarCaptura(): Promise<void> {
  const actual = lector;
  if (!actual) return Promise.resolve();
  if (capturaEnCurso?.de === actual) return capturaEnCurso.promesa;
  const promesa = pedirCaptura(actual).finally(() => {
    if (capturaEnCurso?.promesa === promesa) capturaEnCurso = null;
  });
  capturaEnCurso = { de: actual, promesa };
  return promesa;
}

async function pedirCaptura(actual: LectorHid) {
  if (capturando) return;
  const yo = n(actual);
  const inicio = Date.now();
  let paso = "buscar lectores";
  try {
    const lectores = await conLimite(actual.enumerateDevices(), ESPERA_MAXIMA_MS);
    if (lector !== actual) return detalle(`${yo}: se reemplazó mientras buscaba lectores`);
    detalle(`${yo}: HID ve ${lectores.length} lector(es) en ${duracion(Date.now() - inicio)}`);
    if (lectores.length === 0) return cambiar("sin_lector", "HID no ve ningún lector");
    ultimoPedido = Date.now();
    paso = "empezar a capturar";
    await conLimite(actual.startAcquisition(FORMATO_PNG), ESPERA_MAXIMA_MS);
    if (lector !== actual) return detalle(`${yo}: se reemplazó mientras empezaba a capturar`);
    capturando = true;
    ultimaActividad = Date.now();
    detalle(`${yo}: captura encendida en ${duracion(Date.now() - inicio)}`);
    cambiar("listo", `captura encendida en ${yo}`);
    // Venía de estar ocupado por una ventana muerta: esta conexión pudo quedar muerta.
    if (estuvoOcupado) {
      estuvoOcupado = false;
      programarRenovacion(RENOVAR_TRAS_OCUPADO_MS, "venía de estar ocupado");
    }
  } catch (error) {
    if (lector !== actual) return detalle(`${yo}: falló al ${paso} pero ya se había reemplazado (${describir(error)})`);
    const ocupado = error instanceof Error && error.message === ERROR_OCUPADO;
    // El «ocupado» se repite cada 5 s mientras dura: se anota resumido (el cambio de estado sí se anota siempre).
    if (ocupado) anotarLectorCada("ocupado", 30_000, `${yo}: HID contestó OCUPADO (${ERROR_OCUPADO}) al ${paso}: le aparta el lector a otra ventana`);
    else anotarLectorCada(`falla-${paso}`, 30_000, `${yo}: falló al ${paso} tras ${duracion(Date.now() - inicio)}: ${describir(error)}`);
    if (ocupado) {
      estuvoOcupado = true;
      cambiar("ocupado", `HID contestó ocupado al ${paso}`);
    } else cambiar("sin_programa", `falló al ${paso}: ${describir(error)}`);
  }
}

/**
 * Detiene la captura, ESPERA a que el servicio de HID suelte el lector (o se
 * rinde a los 3 s) y cierra la conexión. Solo después se conecta otro.
 */
async function soltar(viejo: LectorHid) {
  viejo.off();
  const canal = viejo.channel?.webChannel;
  if (!canal) return;
  // Si la conexión se había caído, los scripts de HID la reintentan solos cada
  // 5 s. Que la vieja no se reabra nunca: si llega a conectar se cierra, y si
  // falla no se vuelve a intentar (si no, quedaría una segunda conexión suelta).
  canal.onConnectionSucceed = () => canal.disconnect();
  canal.onConnectionFailed = () => canal.resetReconnectTimer();
  // Solo se detiene la captura si sigue conectada: pedirlo sin conexión la volvería a abrir.
  ultimoPedido = Date.now();
  const inicio = Date.now();
  const conectada = canal.isConnected();
  let resultado = "ya estaba desconectada";
  if (conectada) {
    resultado = await conLimite(viejo.stopAcquisition(), ESPERA_AL_SOLTAR_MS).then(
      () => "HID soltó el lector",
      (error) => `HID no confirmó que lo soltara (${describir(error)})`,
    );
  }
  try {
    canal.disconnect();
  } catch {
    // Ya estaba cerrada.
  }
  const texto = `${n(viejo)} cerrada: ${resultado} en ${duracion(Date.now() - inicio)}`;
  if (resultado.startsWith("HID no")) anotarLector(texto);
  else detalle(texto);
}

/**
 * Olvida el puerto y la clave del servicio de HID para que la próxima conexión
 * los vuelva a pedir. Cuando el servicio se reinicia (al despertar la
 * computadora, si se cerró, etc.) abre otro puerto con otra clave, pero los
 * scripts de HID guardan los primeros (en memoria y en sessionStorage) y nunca
 * los renuevan: el programa se quedaba en "no disponible" hasta cerrarlo.
 * Comprobado reiniciando el servicio: el puerto pasó de 50603 a 57145.
 */
function olvidarConexionHid() {
  try {
    sessionStorage.removeItem("websdk");
  } catch {
    // Sin sessionStorage no hay nada guardado ahí.
  }
  const configuracion = window.WebSdkCore?.configurator;
  if (configuracion) {
    if (configuracion.m_port) detalle(`se olvida el puerto ${configuracion.m_port} del servicio de HID (se pedirá de nuevo)`);
    configuracion.m_port = undefined;
    configuracion.m_srp = undefined;
  }
}

let reconexionEnCurso: Promise<void> | null = null;

/**
 * Suelta el lector actual (esperando a que el servicio lo libere) y conecta uno
 * nuevo. Una sola reconexión a la vez: antes, varios clics seguidos en
 * "Reiniciar" soltaban el lector que el clic anterior aún estaba conectando y
 * la pantalla se quedaba en "Conectando…" para siempre. Los clics extra
 * mientras ya se reconecta no hacen nada más.
 */
function reconectar(mostrarConectando = true, motivo = "reintento"): Promise<void> {
  if (mostrarConectando) cambiar("conectando", motivo);
  if (reconexionEnCurso) detalle(`reconectar (${motivo}): ya se estaba reconectando, se espera esa`);
  reconexionEnCurso ??= (async () => {
    try {
      detalle(`reconectar (${motivo}): se suelta ${n(lector)} y se conecta de nuevo`);
      // Nunca se suelta un lector a media conexión.
      if (conexionEnCurso) await conexionEnCurso;
      const viejo = lector;
      lector = null;
      capturando = false;
      if (viejo) await soltar(viejo);
      olvidarConexionHid();
      await conectar();
    } finally {
      reconexionEnCurso = null;
    }
  })();
  return reconexionEnCurso;
}

let reinicioCompletoEnCurso: Promise<void> | null = null;

/**
 * Lo que hace «¿No responde? Reiniciar» (y «Reintentar»): suelta la conexión,
 * REINICIA el agente de HID (solo en el programa de escritorio) y vuelve a
 * conectar. Solo reconectar no bastaba: si el agente quedó dañado (ventanas que
 * se cerraron de golpe) entregaba una sola huella por cada «Reiniciar»
 * (comprobado el 24/11/2026). Uno recién abierto lee siempre. Tarda unos segundos.
 */
function reiniciarCompleto(): Promise<void> {
  if (reinicioCompletoEnCurso) anotarLector("clic en «Reiniciar»/«Reintentar» mientras ya se reiniciaba: se espera ese");
  reinicioCompletoEnCurso ??= (async () => {
    const inicio = Date.now();
    anotarLector(
      `▶ CLIC en «Reiniciar»/«Reintentar» (estado ${estado} desde hace ${duracion(inicio - estadoDesde)}, conexión ${n(lector)}, último dedo ${ultimoDedo ? `hace ${duracion(inicio - ultimoDedo)}` : "ninguno en esta ventana"})`,
    );
    try {
      cambiar("conectando", "clic en Reiniciar");
      const puente = escritorio()?.reiniciarAgenteLector;
      if (puente) {
        if (conexionEnCurso) await conexionEnCurso;
        if (reconexionEnCurso) await reconexionEnCurso;
        // Se suelta antes de cerrar el agente: que no quede una conexión colgando.
        const viejo = lector;
        lector = null;
        capturando = false;
        if (viejo) await soltar(viejo);
        agenteArrancandoHasta = Date.now() + 45_000;
        const r = await puente({ forzar: true }).catch((error) => {
          anotarLector(`Reiniciar: no se pudo pedir el reinicio del agente (${describir(error)})`);
          return null;
        });
        agenteArrancandoHasta = r?.ok ? Date.now() + 15_000 : 0;
        ultimoReinicioDeAgente = Date.now();
        if (r) anotarLector(`Reiniciar: agente de HID ${r.ok ? r.accion : `falló: ${r.error}`}`);
      }
      await reconectar(true, "clic en Reiniciar");
      anotarLector(`Reiniciar terminó en ${duracion(Date.now() - inicio)}: estado ${estado}, conexión ${n(lector)}`);
    } finally {
      reinicioCompletoEnCurso = null;
    }
  })();
  return reinicioCompletoEnCurso;
}

/**
 * Renueva la conexión en silencio (la pantalla sigue diciendo "listo"). Tarda
 * menos de un cuarto de segundo; un dedo que llegue justo en ese instante se
 * pierde y se vuelve a poner, pero una conexión muerta ya no se queda así.
 */
function renovar(motivo: string) {
  if (receptores.length === 0 || reconexionEnCurso || conexionEnCurso) {
    detalle(`renovación (${motivo}) omitida: ${receptores.length === 0 ? "ninguna pantalla usa el lector" : "ya se estaba conectando"}`);
    return;
  }
  ultimaRenovacion = Date.now();
  ultimaActividad = Date.now();
  // Se anota en una sola línea al terminar (pasa cada minuto sin dedos); lo que falle sí se anota aparte.
  const inicio = Date.now();
  const antes = n(lector);
  silencioso = true;
  void reconectar(false, motivo).finally(() => {
    silencioso = false;
    anotarLector(`renovación (${motivo}): ${antes} → ${n(lector)} en ${duracion(Date.now() - inicio)}, estado ${estado}`);
  });
}

/** Renueva dentro de `ms` (una sola vez aunque se pida varias, y nunca dos muy seguidas). */
function programarRenovacion(ms: number, motivo: string) {
  if (renovacion) return detalle(`renovación (${motivo}) ya estaba programada`);
  const espera = Math.max(ms, ultimaRenovacion + ENTRE_RENOVACIONES_MS - Date.now());
  renovacion = setTimeout(() => {
    renovacion = null;
    if (estado === "listo") renovar(motivo);
    else detalle(`renovación (${motivo}) cancelada: el estado es ${estado}`);
  }, espera);
}

/**
 * Red de seguridad: si pasa un minuto sin ningún dedo, se renueva la conexión.
 * Al volver de la suspensión los relojes siguen con la última actividad vieja,
 * así que también se renueva entonces. Con la ventana oculta no se toca (nadie
 * la está usando); al volver a verse, se renueva.
 */
function iniciarRevision() {
  if (revisionIniciada) return;
  revisionIniciada = true;
  let oculta = false;
  let ultimaRevision = Date.now();
  setInterval(() => {
    // Si el intervalo tardó mucho más de lo normal, la computadora estuvo suspendida (o la ventana congelada).
    const pasaron = Date.now() - ultimaRevision;
    ultimaRevision = Date.now();
    if (pasaron > REVISION_MS * 4) anotarLector(`la revisión del lector no corrió en ${duracion(pasaron)} (suspensión o ventana congelada)`);
    if (document.visibilityState !== "visible") return;
    if (estado === "listo" && Date.now() - ultimaActividad > RENOVAR_SIN_ACTIVIDAD_MS) renovar(`sin dedo en ${duracion(Date.now() - ultimaActividad)}`);
  }, REVISION_MS);
  // Resumen cada media hora: así se ve que la ventana seguía viva y en qué estado.
  setInterval(() => {
    anotarLector(
      `resumen: estado ${estado} desde hace ${duracion(Date.now() - estadoDesde)}, conexión ${n(lector)} (${conexionesCreadas} creadas), ${dedosRecibidos} dedos recibidos, último ${ultimoDedo ? `hace ${duracion(Date.now() - ultimoDedo)}` : "ninguno"}, pantallas: ${receptores.map((r) => r.pantalla).join(", ") || "ninguna"}, página ${document.visibilityState}${document.hasFocus() ? " con foco" : " sin foco"}`,
    );
  }, RESUMEN_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") oculta = true;
    else if (oculta) {
      oculta = false;
      if (estado === "listo") programarRenovacion(500, "la ventana volvió a verse");
    }
  });
}

let escuchandoAlPrograma = false;
let soltandoPorElPrograma: Promise<void> | null = null;

/**
 * El programa de escritorio reinicia el agente de HID al despertar de la
 * suspensión (ver vigilarSuspension en main.cjs). Antes de cerrarlo, aquí se
 * suelta la conexión y la pantalla dice "Conectando…"; cuando el agente nuevo
 * ya abrió, se vuelve a conectar.
 */
function escucharAlPrograma() {
  const puente = escritorio()?.alReiniciarseAgenteLector;
  if (escuchandoAlPrograma || !puente) return;
  escuchandoAlPrograma = true;
  puente((fase) => {
    anotarLector(`el programa avisa que reinicia el agente de HID: ${fase === "inicio" ? "va a empezar (se suelta la conexión)" : "terminó (se vuelve a conectar)"}`);
    if (fase === "inicio") {
      agenteArrancandoHasta = Date.now() + 45_000;
      ultimoReinicioDeAgente = Date.now();
      cambiar("conectando", "el programa reinicia el agente de HID");
      soltandoPorElPrograma = (async () => {
        if (conexionEnCurso) await conexionEnCurso.catch(() => {});
        if (reconexionEnCurso) await reconexionEnCurso.catch(() => {});
        const viejo = lector;
        lector = null;
        capturando = false;
        if (viejo) await soltar(viejo);
        olvidarConexionHid();
      })().finally(() => (soltandoPorElPrograma = null));
      return;
    }
    agenteArrancandoHasta = Date.now() + 15_000;
    ultimoReinicioDeAgente = Date.now();
    void (async () => {
      if (soltandoPorElPrograma) await soltandoPorElPrograma;
      // Sin pantalla del lector abierta no se conecta: la próxima que se abra conecta sola.
      if (receptores.length > 0) await reconectar(true, "el agente de HID se reinició");
      else anotarLector("el agente se reinició sin pantalla del lector abierta: se conectará al abrir una");
    })();
  });
}

/** Para el registro: cómo estaba el lector en este momento (p. ej. cuando alguien entra sin huella). Nunca lanza. */
export function estadoDelLectorParaElRegistro(): string {
  try {
    const ahora = Date.now();
    return `${estado} desde hace ${duracion(ahora - estadoDesde)}, último dedo ${ultimoDedo ? `hace ${duracion(ahora - ultimoDedo)}` : "ninguno en esta ventana"}`;
  } catch {
    return "?";
  }
}

/** «mostrador» o «registro de huella» (los ids de socio no van al registro). */
function pantallaActual(): string {
  const ruta = location.pathname;
  if (ruta.startsWith("/panel")) return "mostrador";
  if (ruta.startsWith("/socios/")) return "registro de huella";
  return ruta.replace(/\/[0-9a-f-]{8,}/gi, "/…");
}

function suscribir(avisar: () => void) {
  oyentes.add(avisar);
  return () => oyentes.delete(avisar);
}

/* ── Para las pantallas ─────────────────────────────────────────────── */

/**
 * Recibe las huellas mientras `activo` sea true y la pantalla esté abierta
 * (si hay varias, la última abierta). Devuelve en qué estado está el lector y
 * cómo reiniciarlo (por ejemplo, si dejó de responder o se acaba de instalar
 * el programa de HID). `alAvisar` recibe un texto cuando el lector vio el
 * dedo pero no lo pudo leer bien.
 */
export function useLectorDeHuellas(
  alLeer: (imagenBase64: string) => void,
  activo = true,
  alAvisar?: (texto: string) => void,
): { estado: EstadoLector; reconectar: () => void } {
  const alLeerActual = useRef(alLeer);
  alLeerActual.current = alLeer;
  const alAvisarActual = useRef(alAvisar);
  alAvisarActual.current = alAvisar;
  const estadoActual = useSyncExternalStore(suscribir, () => estado, () => "conectando" as EstadoLector);

  useEffect(() => {
    if (!activo) return;
    vigilarVentanaParaElRegistro();
    escucharAlPrograma();
    const receptor: Receptor = { alLeer: alLeerActual, alAvisar: alAvisarActual, pantalla: pantallaActual() };
    receptores.push(receptor);
    anotarLector(`pantalla ${receptor.pantalla} empieza a recibir huellas (estado ${estado}, conexión ${n(lector)}, ${receptores.length} pantalla(s) esperando)`);
    // Solo se conecta si aún no hay lector (o si se cayó); si ya está listo, no se toca.
    void conectar();
    if (estado === "sin_programa") programarReintento();
    return () => {
      const i = receptores.indexOf(receptor);
      if (i >= 0) receptores.splice(i, 1);
      anotarLector(`pantalla ${receptor.pantalla} deja de recibir huellas (quedan ${receptores.length})`);
    };
  }, [activo]);

  return { estado: activo ? estadoActual : "conectando", reconectar: () => void reiniciarCompleto() };
}

/** Texto corto para mostrar junto al lector. */
export const TEXTO_ESTADO_LECTOR: Record<EstadoLector, string> = {
  conectando: "Conectando con el lector…",
  sin_programa: "Lector de huellas no disponible",
  sin_lector: "Conecta el lector de huellas",
  ocupado: "El lector se está liberando…",
  listo: "Lector de huellas listo",
};
