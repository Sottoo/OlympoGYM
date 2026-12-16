/**
 * Encuentra solas las fallas del lector en huellas.log, para el fallas.txt del
 * diagnóstico: en el gimnasio nadie anota a qué hora falló. Busca lo que
 * recepción ve como «la huella no funciona»:
 *   · clic en «Reiniciar» (el lector no respondía);
 *   · un socio con huella registrada que entró con credencial o por nombre;
 *   · varios «no se reconoció» seguidos;
 *   · el lector sin conectar, sin servicio u ocupado un rato con el mostrador abierto;
 *   · dedos que llegaron y se perdieron, lecturas dañadas, el agente de HID caído,
 *     la ventana congelada y registros de huella que no se guardaron.
 * Cada falla sale con su hora local y la hora UTC para buscarla en huellas.log.
 * Solo lee texto: no depende de nada más del programa.
 */

/** Marca que deja el servidor cuando algo parece una falla vista por recepción. */
export const MARCA_POSIBLE_FALLA = "⚠ POSIBLE FALLA:";

/** Un estado malo que dura menos que esto no se nota en recepción (p. ej. al reiniciar el agente). */
const ESTADO_MALO_MINIMO_MS = 30_000;
/** «No se reconoció» seguidos dentro de esta ventana de tiempo cuentan como una sola falla. */
const NO_RECONOCIDA_SEGUIDAS_MS = 60_000;
/** Para no hacer un archivo enorme si algo se repite sin parar. */
const MAXIMO_FALLAS = 1000;

const ESTADOS_MALOS: Record<string, string> = {
  sin_lector: "el programa no veía el lector (¿cable USB?)",
  sin_programa: "el servicio de HID no contestaba",
  ocupado: "el lector estaba ocupado por otra ventana",
};

interface Falla {
  t: number;
  texto: string;
  tipo: string;
}

interface Linea {
  t: number;
  iso: string;
  texto: string;
  ventana: string | null;
}

function leerLinea(cruda: string): Linea | null {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) (.*)$/.exec(cruda);
  if (!m) return null;
  const t = Date.parse(m[1]);
  if (!Number.isFinite(t)) return null;
  const ventana = /^ventana\[([\w?-]*)\]:/.exec(m[2])?.[1] ?? null;
  return { t, iso: m[1], texto: m[2], ventana };
}

const duracion = (ms: number) => (ms < 120_000 ? `${Math.round(ms / 1000)} s` : ms < 7_200_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);

/** Reglas simples: si la línea contiene el texto, es esa falla. */
const REGLAS: { busca: RegExp; tipo: string; texto: (l: Linea) => string }[] = [
  { busca: /▶ CLIC en «Reiniciar»/, tipo: "Clic en «Reiniciar»", texto: () => "Recepción dio clic en «Reiniciar»: el lector no respondía." },
  {
    busca: new RegExp(MARCA_POSIBLE_FALLA.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    tipo: "Socio con huella entró sin el dedo",
    texto: (l) => `Socio con huella entró sin el dedo:${l.texto.split(MARCA_POSIBLE_FALLA)[1] ?? ""}`,
  },
  { busca: /ninguna pantalla lo espera: se pierde|DEDO \(se pierde\)/, tipo: "Dedo perdido", texto: () => "El lector leyó un dedo pero se perdió (ninguna pantalla lo recibió)." },
  { busca: /SIN imagen usable|ERROR al leer|imagen dañada/, tipo: "Lectura dañada", texto: (l) => `El lector leyó mal el dedo (${l.texto.includes("imagen dañada") ? "imagen dañada" : l.texto.includes("ERROR") ? "error del lector" : "sin imagen"}).` },
  { busca: /HID avisa que se DESCONECTÓ/, tipo: "Lector desconectado", texto: () => "HID avisó que el lector se desconectó." },
  { busca: /DEJÓ de correr/, tipo: "Agente de HID caído", texto: () => "El agente de HID dejó de correr (se cerró o se cayó)." },
  { busca: /la ventana se cayó|dejó de responder \(congelada\)/, tipo: "Ventana caída o congelada", texto: (l) => (l.texto.includes("se cayó") ? "La ventana del programa se cayó." : "La ventana del programa se congeló.") },
  { busca: /no se pudo cargar el motor de huellas/, tipo: "Motor de huellas", texto: () => "No se pudo cargar el motor de huellas (dpfj.dll)." },
  { busca: /registro: no se guardó la huella/, tipo: "Registro de huella", texto: (l) => `No se guardó una huella al registrarla: ${l.texto.split("):").slice(1).join("):").trim()}` },
];

/** Arma el texto de fallas.txt a partir de las líneas de todos los huellas.log (en cualquier orden). */
export function resumenDeFallas(textos: string[], zonaHoraria: string): string {
  const lineas = textos
    .flatMap((t) => t.split(/\r?\n/))
    .map(leerLinea)
    .filter((l): l is Linea => l !== null);
  // Estable: a igual hora conserva el orden en que llegaron.
  lineas.sort((a, b) => a.t - b.t);

  const fallas: Falla[] = [];
  const agregar = (f: Falla) => {
    if (fallas.length < MAXIMO_FALLAS) fallas.push(f);
  };
  let reconocidas = 0;
  let noReconocidas = 0;
  /** Racha de «no se reconoció» seguidos: cuándo empezó, cuántos y cuándo fue el último. */
  let racha: { desde: number; n: number; ultimo: number } | null = null;
  const cerrarRacha = () => {
    if (racha && racha.n >= 2) agregar({ t: racha.desde, tipo: "No la reconoció varias veces", texto: `No reconoció la huella ${racha.n} veces seguidas en ${duracion(racha.ultimo - racha.desde)}.` });
    racha = null;
  };
  /** Estado malo abierto por ventana: desde cuándo, cuál y por qué. */
  const malos = new Map<string, { desde: number; estado: string; motivo: string }>();
  const cerrarMalo = (ventana: string, hasta: number, comoTermino: string) => {
    const m = malos.get(ventana);
    if (!m) return;
    malos.delete(ventana);
    if (hasta - m.desde >= ESTADO_MALO_MINIMO_MS) {
      agregar({ t: m.desde, tipo: "Lector sin funcionar un rato", texto: `Durante ${duracion(hasta - m.desde)} ${ESTADOS_MALOS[m.estado]}${m.motivo ? ` (${m.motivo})` : ""}; ${comoTermino}.` });
    }
  };

  for (const l of lineas) {
    // Identificación en el mostrador (las escribe el servidor).
    if (/mostrador: reconocida/.test(l.texto)) {
      reconocidas++;
      cerrarRacha();
    } else if (/mostrador: No se reconoció la huella/.test(l.texto)) {
      noReconocidas++;
      if (racha && l.t - racha.ultimo <= NO_RECONOCIDA_SEGUIDAS_MS) {
        racha.n++;
        racha.ultimo = l.t;
      } else {
        cerrarRacha();
        racha = { desde: l.t, n: 1, ultimo: l.t };
      }
    }
    // Estados de la conexión (los escribe cada ventana).
    const cambio = /estado: (\w+) → (\w+)(?: \([^)]*\))?(?: — ([^(]*))?/.exec(l.texto);
    if (cambio && l.ventana) {
      const [, , nuevo, motivo] = cambio;
      if (ESTADOS_MALOS[nuevo]) {
        if (!malos.has(l.ventana)) malos.set(l.ventana, { desde: l.t, estado: nuevo, motivo: (motivo ?? "").trim() });
      } else if (nuevo === "listo") cerrarMalo(l.ventana, l.t, "después volvió a funcionar");
    }
    // Ninguna pantalla lo usa o la ventana se fue: ya no cuenta como lector fallando.
    if (l.ventana && /deja de recibir huellas \(quedan 0\)|── la ventana se recarga o se cierra/.test(l.texto)) {
      cerrarMalo(l.ventana, l.t, "hasta que se dejó de usar el lector en esa pantalla");
    }
    if (/══ se abrió el programa/.test(l.texto)) for (const v of [...malos.keys()]) cerrarMalo(v, l.t, "hasta que se cerró el programa");
    for (const regla of REGLAS) {
      if (regla.busca.test(l.texto)) {
        agregar({ t: l.t, tipo: regla.tipo, texto: regla.texto(l) });
        break;
      }
    }
  }
  cerrarRacha();
  const ultima = lineas[lineas.length - 1]?.t ?? Date.now();
  for (const v of [...malos.keys()]) cerrarMalo(v, ultima, "y así seguía al final del registro");
  fallas.sort((a, b) => a.t - b.t);

  const dia = new Intl.DateTimeFormat("es-MX", { timeZone: zonaHoraria, weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const hora = new Intl.DateTimeFormat("es-MX", { timeZone: zonaHoraria, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const utc = (t: number) => new Date(t).toISOString().slice(11, 19);

  const salida: string[] = ["POSIBLES FALLAS DEL LECTOR DE HUELLAS (detectadas solas por el programa)", ""];
  if (lineas.length === 0) return [...salida, "Todavía no hay nada en el registro del lector.", ""].join("\r\n");
  const desde = dia.format(lineas[0].t);
  salida.push(desde === dia.format(ultima) ? `Registro del ${desde}.` : `Registro del ${desde} al ${dia.format(ultima)}.`);
  salida.push(`En el mostrador: ${reconocidas} huellas reconocidas y ${noReconocidas} no reconocidas.`);
  if (fallas.length === 0) {
    salida.push("", "No se encontró ninguna falla.", "");
    return salida.join("\r\n");
  }
  const porTipo = new Map<string, number>();
  for (const f of fallas) porTipo.set(f.tipo, (porTipo.get(f.tipo) ?? 0) + 1);
  salida.push("", `${fallas.length}${fallas.length >= MAXIMO_FALLAS ? " (o más)" : ""} posibles fallas:`);
  for (const [tipo, n] of [...porTipo].sort((a, b) => b[1] - a[1])) salida.push(`  · ${tipo}: ${n}`);
  salida.push("", "Hora local; entre [ ] la hora UTC para buscarla en huellas.log.");
  let diaActual = "";
  for (const f of fallas) {
    const d = dia.format(f.t);
    if (d !== diaActual) {
      diaActual = d;
      salida.push("", `── ${d} ──`);
    }
    salida.push(`${hora.format(f.t)} [${utc(f.t)}]  ${f.texto}`);
  }
  salida.push("");
  return salida.join("\r\n");
}
