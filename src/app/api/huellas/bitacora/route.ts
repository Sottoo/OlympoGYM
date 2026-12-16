import { obtenerAcceso } from "@/infrastructure/auth/autenticacion";
import { anotarEnRegistroDelLector } from "@/infrastructure/huellas/registroDelLector";

export const dynamic = "force-dynamic";

/** Lo más que se acepta de una vez (la ventana manda en tandas pequeñas). */
const MAXIMO_LINEAS = 100;

/**
 * Registro del lector desde la ventana cuando NO es el programa de escritorio
 * (al desarrollar, en un navegador). En el programa de escritorio la ventana
 * lo manda directo a Windows (olimpo:anotar-lector en electron/main.cjs), así
 * se anota aunque el servidor no conteste. Ver lectorDeHuellas.ts.
 */
export async function POST(peticion: Request) {
  const acceso = await obtenerAcceso();
  if (acceso.tipo !== "autorizado") return new Response(null, { status: 401 });
  try {
    const datos = (await peticion.json()) as { ventana?: unknown; lineas?: unknown };
    const ventana = typeof datos.ventana === "string" ? datos.ventana.replace(/[^\w-]/g, "").slice(0, 12) : "?";
    const lineas = Array.isArray(datos.lineas) ? datos.lineas.slice(0, MAXIMO_LINEAS) : [];
    for (const l of lineas as { t?: unknown; texto?: unknown }[]) {
      if (typeof l?.texto !== "string") continue;
      const t = typeof l.t === "number" && Math.abs(Date.now() - l.t) < 86_400_000 ? l.t : Date.now();
      anotarEnRegistroDelLector(l.texto, `ventana[${ventana}]`, new Date(t));
    }
  } catch {
    // Solo es para diagnosticar.
  }
  return new Response(null, { status: 204 });
}
