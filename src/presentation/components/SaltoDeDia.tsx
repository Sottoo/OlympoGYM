"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { BotonFecha } from "./formulario/CampoFecha";

interface Props {
  dia: string;
  hoy: string;
  /** Pantalla a la que lleva y el parámetro donde va la fecha: "/ventas" y "fecha" → /ventas?fecha=… */
  ruta: string;
  parametro: string;
  /** Se queda en el mismo punto de la pantalla, sin subir al inicio. */
  conservarPosicion?: boolean;
}

/** Abre el calendario y lleva a la misma pantalla en el día elegido. */
export function SaltoDeDia({ dia, hoy, ruta, parametro, conservarPosicion = false }: Props) {
  const router = useRouter();
  const [cargando, iniciar] = useTransition();
  return (
    <div className={`ml-auto ${cargando ? "opacity-60" : ""}`}>
      <BotonFecha
        valor={dia}
        max={hoy}
        texto={cargando ? "Abriendo…" : "Ir a otro día"}
        alElegir={(f) => iniciar(() => router.push(f === hoy ? ruta : `${ruta}?${parametro}=${f}`, { scroll: !conservarPosicion }))}
      />
    </div>
  );
}
