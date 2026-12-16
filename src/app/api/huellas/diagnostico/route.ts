import { tienePermiso } from "@/infrastructure/auth/autenticacion";
import { paqueteDeDiagnostico } from "@/infrastructure/huellas/registroDelLector";

export const dynamic = "force-dynamic";

/** «Descargar diagnóstico del lector»: los registros del lector en un .zip. El programa pregunta dónde guardarlo. */
export async function GET() {
  if (!(await tienePermiso("respaldos.gestionar"))) return new Response("Tu perfil no permite descargar el diagnóstico.", { status: 403 });
  const { nombre, contenido } = paqueteDeDiagnostico();
  return new Response(new Blob([contenido as BlobPart], { type: "application/zip" }), {
    headers: { "Content-Disposition": `attachment; filename="${nombre}"`, "Cache-Control": "no-store" },
  });
}
