"use client";

import { useEffect } from "react";

/**
 * Quien llega con un enlace a «#titulo-corte» (desde Hoy o Mantenimiento) ve el
 * corte. Next intenta bajar mientras todavía se ve la pantalla de carga, cuando
 * el corte aún no existe; por eso se baja aquí, ya con la página montada.
 */
export function BajarAlCorte() {
  useEffect(() => {
    if (window.location.hash === "#titulo-corte") document.getElementById("titulo-corte")?.scrollIntoView();
  }, []);
  return null;
}
