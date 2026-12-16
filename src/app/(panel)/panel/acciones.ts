"use server";

import { revalidatePath } from "next/cache";
import type { MetodoPago } from "@/domain/entities/Pago";
import { obtenerAcceso } from "@/infrastructure/auth/autenticacion";
import { casosDeUso } from "@/infrastructure/contenedor";
import { anotarEnRegistroDelLector, MARCA_POSIBLE_FALLA } from "@/infrastructure/huellas/registroDelLector";
import { mensajeDeError } from "@/presentation/acciones/estadoFormulario";

export type Resultado<T> = { ok: true; valor: T } | { ok: false; error: string };

async function intentar<T>(accion: () => Promise<T>): Promise<Resultado<T>> {
  try {
    return { ok: true, valor: await accion() };
  } catch (error) {
    return { ok: false, error: mensajeDeError(error) };
  }
}

export async function accionRegistrarEntrada(socioId: string): Promise<Resultado<{ id: string; registradaEn: string }>> {
  const resultado = await intentar(async () => {
    const { id, registradaEn } = await (await casosDeUso()).registrarEntrada.ejecutar(socioId);
    return { id, registradaEn };
  });
  if (resultado.ok) revalidatePath("/", "layout");
  return resultado;
}

/** Cobra la visita del día a quien no tiene membresía y registra su entrada. */
export async function accionCobrarVisita(
  socioId: string,
  metodoPago: MetodoPago,
): Promise<Resultado<{ id: string; registradaEn: string; cobrado: number; visitaId: string }>> {
  const resultado = await intentar(async () => {
    const { asistencia, visita, suscripcionId } = await (await casosDeUso()).cobrarVisita.ejecutar(socioId, metodoPago);
    return { id: asistencia.id, registradaEn: asistencia.registradaEn, cobrado: visita.precio, visitaId: suscripcionId };
  });
  if (resultado.ok) revalidatePath("/", "layout");
  return resultado;
}

/** Si se cobró visita, `visitaId` la anula junto con su pago. */
export async function accionDeshacerEntrada(asistenciaId: string, visitaId?: string): Promise<Resultado<null>> {
  const resultado = await intentar(async () => {
    await (await casosDeUso()).deshacerEntrada.ejecutar(asistenciaId, visitaId);
    return null;
  });
  if (resultado.ok) revalidatePath("/", "layout");
  return resultado;
}

/** Anota (o corrige) con cuánto cambio empezó la caja hoy. */
export async function accionGuardarFondoDeCaja(monto: number): Promise<Resultado<{ monto: number }>> {
  const resultado = await intentar(async () => {
    const fondo = await (await casosDeUso()).guardarFondoDeCaja.ejecutar(monto);
    return { monto: fondo.monto };
  });
  if (resultado.ok) {
    revalidatePath("/panel");
    revalidatePath("/ventas");
  }
  return resultado;
}

/** Cómo se abrió la ficha en el mostrador. */
export type OrigenDeFicha = "huella" | "credencial" | "busqueda";

/**
 * Registro del lector: un socio que TIENE huella registrada entró por su
 * credencial o buscándolo por nombre. Casi siempre es que el lector no lo leyó
 * o no lo reconoció (y recepción lo resolvió a mano sin decir nada): así el
 * diagnóstico encuentra las fallas sin que nadie anote la hora. Nunca guarda
 * el nombre ni el id del socio. Nunca falla (solo es para diagnosticar).
 */
export async function accionAnotarEntradaSinHuella(socioId: string, origen: OrigenDeFicha, lector: string): Promise<void> {
  try {
    if ((await obtenerAcceso()).tipo !== "autorizado" || typeof socioId !== "string") return;
    const huellas = await (await casosDeUso()).listarHuellasDeSocio.ejecutar(socioId);
    if (huellas.length === 0) return;
    const como = origen === "credencial" ? "con su credencial" : "buscándolo por nombre o en la lista";
    anotarEnRegistroDelLector(
      `${MARCA_POSIBLE_FALLA} un socio con ${huellas.length} huella(s) registrada(s) entró ${como}, no con el dedo (lector: ${String(lector).slice(0, 200)})`,
    );
  } catch {
    // Solo es para diagnosticar.
  }
}
