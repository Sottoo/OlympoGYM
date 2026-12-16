import { TOQUES_PARA_REGISTRAR } from "@/domain/entities/Huella";
import { obtenerAcceso } from "@/infrastructure/auth/autenticacion";
import { casosDeUso } from "@/infrastructure/contenedor";
import { anotarEnRegistroDelLector } from "@/infrastructure/huellas/registroDelLector";
import { mensajeDeError } from "@/presentation/acciones/estadoFormulario";
import { deBase64, leerCuerpo } from "../cuerpo";

export const dynamic = "force-dynamic";

/**
 * Registro de huella: lee un toque y dice si es del mismo dedo que los
 * anteriores. No guarda nada; la huella se guarda al final, con los 4 toques.
 */
export async function POST(peticion: Request) {
  const acceso = await obtenerAcceso();
  if (acceso.tipo !== "autorizado") {
    anotarEnRegistroDelLector("registro: llegó un toque con la sesión vencida (se pide volver a entrar)");
    return Response.json({ error: "Tu sesión terminó. Vuelve a entrar." }, { status: 401 });
  }
  const cuerpo = await leerCuerpo(peticion);
  if (!cuerpo) {
    anotarEnRegistroDelLector(`registro: llegó un toque dañado o vacío (${peticion.headers.get("content-length") ?? "?"} bytes)`);
    return Response.json({ error: "La imagen del lector llegó dañada. Pon el dedo otra vez." }, { status: 400 });
  }
  const anteriores = Array.isArray(cuerpo.anteriores) ? cuerpo.anteriores.filter((a): a is string => typeof a === "string" && a.length < 16_000) : [];
  if (anteriores.length >= TOQUES_PARA_REGISTRAR) return Response.json({ error: "Ya están todos los toques." }, { status: 400 });
  const inicio = Date.now();
  const numero = `toque ${anteriores.length + 1} de ${TOQUES_PARA_REGISTRAR}`;
  try {
    const { plantilla, coincide } = await (await casosDeUso()).leerToque.ejecutar(cuerpo.imagen, anteriores.map(deBase64));
    anotarEnRegistroDelLector(
      `registro: ${numero} leído en ${Date.now() - inicio} ms (imagen de ${Math.round(cuerpo.imagen.length / 1024)} KB): ${coincide ? "coincide con los anteriores" : "NO coincide con los anteriores"}`,
    );
    return Response.json({ plantilla: Buffer.from(plantilla).toString("base64"), coincide });
  } catch (error) {
    const mensaje = mensajeDeError(error);
    anotarEnRegistroDelLector(`registro: ${numero} falló: ${mensaje} (${Date.now() - inicio} ms)`);
    return Response.json({ error: mensaje }, { status: 422 });
  }
}
