import { describirSemana } from "@/domain/entities/Nomina";
import { tienePermiso } from "@/infrastructure/auth/autenticacion";
import type { Metadata } from "next";
import Link from "next/link";
import { METODOS_PAGO, type MetodoPago, nombreDelMetodo } from "@/domain/entities/Pago";
import { esFechaValida, sumarDias } from "@/domain/shared/fechas";
import { entorno } from "@/infrastructure/config/entorno";
import { casosDeUso } from "@/infrastructure/contenedor";
import { Encabezado } from "@/presentation/components/Encabezado";
import { Icono } from "@/presentation/components/Icono";
import { Indicadores } from "@/presentation/components/Indicadores";
import { compararCon } from "@/presentation/components/Marcador";
import { SaltoDeDia } from "@/presentation/components/SaltoDeDia";
import { diaDeLaSemana, fechaLocal, formatearDinero, formatearFechaLarga, formatearHora, horaLocal } from "@/shared/formato";
import { describirPartida } from "@/domain/entities/Venta";
import { BajarAlCorte } from "./BajarAlCorte";
import { PuntoDeVenta } from "./PuntoDeVenta";

import { FondoDelDia } from "@/presentation/components/caja/FondoDelDia";
export const metadata: Metadata = { title: "Tienda" };
export const dynamic = "force-dynamic";

export default async function PaginaVentas({ searchParams }: { searchParams: Promise<{ fecha?: string }> }) {
  const { fecha } = await searchParams;
  const casos = await casosDeUso();
  const [{ productos }, { productos: inactivos }, popularidad, corteHoy, veOtrosDias, gestionaInventario] = await Promise.all([
    casos.listarProductos.ejecutar({ filtro: "activos" }),
    casos.listarProductos.ejecutar({ filtro: "inactivos" }),
    casos.obtenerPopularidad.ejecutar(),
    casos.obtenerCorteDelDia.ejecutar(),
    tienePermiso("dinero.historial"),
    tienePermiso("inventario.gestionar"),
  ]);
  const hoy = corteHoy.fecha;
  // Recepción solo ve el corte de su día; los días anteriores son de la administración.
  const dia = veOtrosDias && fecha && esFechaValida(fecha) && fecha <= hoy ? fecha : hoy;
  const [corte, salidas, fondo, corrigeCobros, veMantenimiento, corteSemanaPasada, nomina, veNomina] = await Promise.all([
    dia === hoy ? corteHoy : casos.obtenerCorteDelDia.ejecutar(dia),
    casos.obtenerSalidasDelDia.ejecutar(dia),
    casos.obtenerFondoDeCaja.ejecutar(dia),
    tienePermiso("cobros.corregir"),
    tienePermiso("mantenimiento.gestionar"),
    // Para comparar: el mismo día de la semana pasada (solo quien ve el dinero de otros días).
    veOtrosDias ? casos.obtenerCorteDelDia.ejecutar(sumarDias(dia, -7)) : null,
    casos.obtenerNominaDelDia.ejecutar(dia),
    tienePermiso("nomina.gestionar"),
  ]);
  const esHoy = dia === hoy;
  // Hoy el día va a medias: se compara con lo que se llevaba la semana pasada a esta misma hora
  // (como en Asistencias). Lo capturado otro día (cobros atrasados) no tiene hora real y no cuenta.
  const horaActual = horaLocal(entorno.zonaHoraria);
  const antesDeEstaHora = (creadoEn: string) =>
    fechaLocal(creadoEn, entorno.zonaHoraria) === corteSemanaPasada?.fecha && horaLocal(entorno.zonaHoraria, new Date(creadoEn)) <= horaActual;
  const totalSemanaPasada = !corteSemanaPasada
    ? 0
    : esHoy
      ? Math.round(
          (corteSemanaPasada.ventas.filter((v) => antesDeEstaHora(v.creadoEn)).reduce((t, v) => t + v.total, 0) +
            corteSemanaPasada.cobros.filter((c) => antesDeEstaHora(c.creadoEn)).reduce((t, c) => t + c.monto, 0)) *
            100,
        ) / 100
      : corteSemanaPasada.total;
  const efectivoCobrado = corte.porMetodo.efectivo.tienda + corte.porMetodo.efectivo.membresias;
  // En el cajón: el fondo con que empezó + lo cobrado en efectivo − lo que salió en pagos (mantenimiento y nómina).
  const salioDeCaja = salidas.efectivo + nomina.efectivo;
  const enCaja = Math.round(((fondo.monto ?? 0) + efectivoCobrado - salioDeCaja) * 100) / 100;

  const vendibles = productos
    .map(({ producto: p }) => ({
      id: p.id,
      nombre: p.nombre,
      codigo: p.codigo,
      categoria: p.categoria,
      foto: p.foto,
      precio: p.precioVenta,
      stock: p.stock,
      unidad: p.unidad,
      porcionGramos: p.porcionGramos,
      porcionNombre: p.porcionNombre,
      frecuente: popularidad.get(p.id)?.frecuente ?? false,
      puntaje: popularidad.get(p.id)?.puntaje ?? 0,
    }))
    // Lo que hay en existencia primero, y dentro, lo que más se vende (sobre todo a esta hora).
    .sort((a, b) => Number(b.stock > 0) - Number(a.stock > 0) || b.puntaje - a.puntaje || a.nombre.localeCompare(b.nombre, "es"));

  return (
    <div className="pagina">
      <Encabezado guia="tienda" icono="ventas" titulo="Tienda" descripcion="Cobra productos y revisa el corte de caja del día." />

      {vendibles.length === 0 ? (
        <p className="superficie px-5 py-8 text-center text-gris">
          No hay productos a la venta.{" "}
          {gestionaInventario && inactivos.length > 0 ? (
            <>
              Los que tienes están desactivados:{" "}
              <Link href="/inventario?filtro=inactivos" className="enlace text-tinta">reactívalos en Inventario</Link>.
            </>
          ) : gestionaInventario ? (
            <>
              <Link href="/inventario/nuevo" className="enlace text-tinta">Da de alta el primero</Link>.
            </>
          ) : (
            "Los da de alta la administración en Inventario."
          )}
        </p>
      ) : (
        <PuntoDeVenta
          productos={vendibles}
          puedeDarDeAlta={gestionaInventario}
          desactivados={inactivos.flatMap(({ producto: p }) => (p.codigo ? [{ id: p.id, nombre: p.nombre, codigo: p.codigo }] : []))}
        />
      )}

      {/* Alto mínimo: un día con pocos cobros no acorta la página ni mueve el corte de lugar al cambiar de día. */}
      <section aria-labelledby="titulo-corte" className="grid min-h-[calc(100vh-3rem)] content-start gap-4 border-t-[1.5px] border-dashed border-linea pt-7">
        <BajarAlCorte />
        <div className="cabecera-seccion">
          <div>
            <h2 id="titulo-corte" className="subtitulo scroll-mt-8">Corte del día</h2>
            <p className="first-letter:uppercase">
              {esHoy ? "Hoy, " : ""}
              {diaDeLaSemana(dia)} {formatearFechaLarga(dia)}
            </p>
          </div>
          {veOtrosDias && (
          // scroll={false}: el corte está hasta abajo y al cambiar de día no debe subir a la venta.
          // Las flechas van al final para que no se muevan de lugar cuando aparece «Hoy».
          <nav aria-label="Cambiar de día" className="flex flex-wrap items-center gap-1.5">
            {!esHoy && <Link href="/ventas" scroll={false} className="boton-secundario boton-chico">Hoy</Link>}
            <SaltoDeDia dia={dia} hoy={hoy} ruta="/ventas" parametro="fecha" conservarPosicion />
            <Link href={`/ventas?fecha=${sumarDias(dia, -1)}`} scroll={false} className="boton-secundario boton-chico" aria-label="Día anterior">
              <Icono nombre="atras" className="size-4" />
            </Link>
            {esHoy ? (
              <button type="button" disabled className="boton-secundario boton-chico" aria-label="Día siguiente">
                <Icono nombre="adelante" className="size-4" />
              </button>
            ) : (
              <Link href={`/ventas?fecha=${sumarDias(dia, 1)}`} scroll={false} className="boton-secundario boton-chico" aria-label="Día siguiente">
                <Icono nombre="adelante" className="size-4" />
              </Link>
            )}
          </nav>
          )}
        </div>

        <Indicadores
          datos={[
            {
              etiqueta: "Total del día", icono: "ventas" as const,
              valor: formatearDinero(corte.total),
              detalle: `Tienda ${formatearDinero(corte.totalTienda)} · Membresías ${formatearDinero(corte.totalMembresias)}`,
              destacada: true,
              comparacion:
                totalSemanaPasada > 0
                  ? compararCon(corte.total, totalSemanaPasada, {
                      porcentaje: true,
                      contra: `vs. el ${diaDeLaSemana(dia)} pasado${esHoy ? " a esta hora" : ""} (${formatearDinero(totalSemanaPasada)})`,
                    })
                  : undefined,
            },
            ...(Object.keys(METODOS_PAGO) as MetodoPago[]).map((m) => {
              const { tienda, membresias } = corte.porMetodo[m];
              // Las membresías ya vienen con las devoluciones de ese medio restadas: se dice cuánto se devolvió.
              const devuelto = corte.devoluciones.filter((d) => d.metodo === m).reduce((t, d) => t + d.monto, 0);
              const neto = tienda + membresias;
              return {
                etiqueta: METODOS_PAGO[m],
                icono: m === "efectivo" ? ("caja" as const) : ("credencial" as const),
                valor: neto < 0 ? `−${formatearDinero(-neto)}` : formatearDinero(neto),
                avance: corte.total > 0 && neto > 0 ? { valor: neto, total: corte.total, tono: "tinta" as const } : undefined,
                detalle:
                  neto === 0 && devuelto === 0
                    ? "Sin cobros todavía"
                    : `Tienda ${formatearDinero(tienda)} · Membresías ${formatearDinero(membresias + devuelto)}${devuelto > 0 ? ` · Devoluciones −${formatearDinero(devuelto)}` : ""}`,
              };
            }),
            ...(fondo.monto !== null || salidas.pagos.length > 0 || nomina.pagos.length > 0
              ? [
                  {
                    etiqueta: "Efectivo en caja", icono: "check" as const,
                    valor: enCaja < 0 ? `−${formatearDinero(-enCaja)}` : formatearDinero(enCaja),
                    alerta: enCaja < 0,
                    detalle: [
                      fondo.monto !== null ? `Fondo ${formatearDinero(fondo.monto)}` : "Sin fondo anotado",
                      `entró ${formatearDinero(efectivoCobrado)}`,
                      salioDeCaja > 0 ? `salió ${formatearDinero(salioDeCaja)} en pagos` : "",
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  },
                ]
              : []),
          ]}
        />
        <p className="ayuda -mt-1">
          Incluye lo cobrado en la tienda y las membresías y visitas cobradas ese día, para cuadrar la caja.
          {" «Efectivo en caja» es lo que debe haber en el cajón: el fondo con que empezó, más el efectivo cobrado"}
          {corte.devoluciones.some((d) => d.metodo === "efectivo") ? ", menos las devoluciones en efectivo" : ""}
          {salidas.efectivo > 0 && nomina.efectivo > 0
            ? ", menos los pagos de mantenimiento y de nómina que salieron de la caja."
            : salidas.efectivo > 0
              ? ", menos los pagos de mantenimiento que salieron de la caja."
              : nomina.efectivo > 0
                ? ", menos los pagos de nómina que salieron de la caja."
                : "."}
        </p>
        {esHoy && <FondoDelDia key={fondo.monto ?? "sin-fondo"} monto={fondo.monto} sugerido={fondo.sugerido} puedeCorregir={corrigeCobros} />}
        {!esHoy && fondo.monto === null && <p className="ayuda -mt-1">Ese día no se anotó el fondo de caja.</p>}

        <h3 className="rotulo pt-2">
          Tienda · {corte.ventas.length} {corte.ventas.length === 1 ? "venta" : "ventas"} · {corte.piezas} {corte.piezas === 1 ? "artículo" : "artículos"}
        </h3>
        {corte.ventas.length === 0 ? (
          <p className="text-gris">No hubo ventas este día.</p>
        ) : (
          <div className="superficie overflow-x-auto">
            <table className="tabla">
              <thead>
                <tr>
                  <th>Hora</th>
                  <th>Productos</th>
                  <th>Pago</th>
                  <th className="numero">Total</th>
                </tr>
              </thead>
              <tbody>
                {corte.ventas.map((v) => (
                  <tr key={v.id}>
                    <td className="whitespace-nowrap tabular-nums text-tinta-suave">{formatearHora(v.creadoEn, entorno.zonaHoraria)}</td>
                    <td>
                      {v.partidas.map((p) => (
                        <span key={p.productoId} className="block text-[0.93rem]">
                          {describirPartida(p)}
                        </span>
                      ))}
                      {v.nota && <span className="block text-sm text-gris">{v.nota}</span>}
                    </td>
                    <td className="whitespace-nowrap text-tinta-suave">{nombreDelMetodo(v.metodo)}</td>
                    <td className="numero font-semibold">{formatearDinero(v.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <h3 className="rotulo pt-2">
          Membresías y visitas · {corte.cobros.length} {corte.cobros.length === 1 ? "cobro" : "cobros"}
        </h3>
        {corte.cobros.length === 0 ? (
          <p className="text-gris">No se cobraron membresías ni visitas este día.</p>
        ) : (
          <div className="superficie overflow-x-auto">
            <table className="tabla">
              <thead>
                <tr>
                  <th>Hora</th>
                  <th>Socio</th>
                  <th>Plan</th>
                  <th>Pago</th>
                  <th className="numero">Monto</th>
                </tr>
              </thead>
              <tbody>
                {corte.cobros.map((c) => (
                  <tr key={c.id}>
                    <td className="whitespace-nowrap tabular-nums text-tinta-suave">{formatearHora(c.creadoEn, entorno.zonaHoraria)}</td>
                    <td>
                      <Link href={`/socios/${c.socioId}`} className="enlace">{c.socioNombre}</Link>
                      {c.nota && <span className="block text-sm text-gris">{c.nota}</span>}
                    </td>
                    <td className="text-tinta-suave">{c.planNombre ?? "—"}</td>
                    <td className="whitespace-nowrap text-tinta-suave">{nombreDelMetodo(c.metodo)}</td>
                    <td className="numero font-semibold">{formatearDinero(c.monto)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Devoluciones: dinero de membresías que se regresó ESTE día (sale de la caja de este día). */}
        {corte.devoluciones.length > 0 && (
          <>
            <h3 className="rotulo pt-2">
              Devoluciones · {corte.devoluciones.length} · −{formatearDinero(corte.totalDevoluciones)}
            </h3>
            <div className="superficie overflow-x-auto">
              <table className="tabla">
                <thead>
                  <tr>
                    <th>Hora</th>
                    <th>Socio</th>
                    <th>Pago</th>
                    <th className="numero">Monto</th>
                  </tr>
                </thead>
                <tbody>
                  {corte.devoluciones.map((d) => (
                    <tr key={d.id}>
                      <td className="whitespace-nowrap tabular-nums text-tinta-suave">{formatearHora(d.creadoEn, entorno.zonaHoraria)}</td>
                      <td>
                        <Link href={`/socios/${d.socioId}`} className="enlace">{d.socioNombre}</Link>
                        <span className="block text-sm text-gris">
                          {d.planNombre ? `${d.planNombre} · ` : ""}
                          {d.motivo}
                        </span>
                      </td>
                      <td className="whitespace-nowrap text-tinta-suave">{nombreDelMetodo(d.metodo)}</td>
                      <td className="numero font-semibold text-rojo">−{formatearDinero(d.monto)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Nómina pagada este día. Quien no lleva la nómina ve el pago sin el nombre (sueldos). */}
        {nomina.pagos.length > 0 && (
          <>
            <h3 className="rotulo pt-2">
              Salidas · Nómina · {nomina.pagos.length} {nomina.pagos.length === 1 ? "pago" : "pagos"}
            </h3>
            <div className="superficie overflow-x-auto">
              <table className="tabla">
                <thead>
                  <tr>
                    <th>Hora</th>
                    <th>Concepto</th>
                    <th>Pago</th>
                    <th className="numero">Monto</th>
                  </tr>
                </thead>
                <tbody>
                  {nomina.pagos.map((p) => (
                    <tr key={p.id}>
                      <td className="whitespace-nowrap tabular-nums text-tinta-suave">{formatearHora(p.creadoEn, entorno.zonaHoraria)}</td>
                      <td>
                        {veNomina ? (
                          <Link href="/nomina" className="enlace">{p.empleadoNombre}</Link>
                        ) : (
                          <span>Pago de nómina</span>
                        )}
                        <span className="block text-sm text-gris">Semana {describirSemana(p.semana)}</span>
                      </td>
                      <td className="whitespace-nowrap text-tinta-suave">{nombreDelMetodo(p.metodo)}</td>
                      <td className="numero font-semibold text-rojo">−{formatearDinero(p.monto)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {salidas.pagos.length > 0 && (
          <>
            <h3 className="rotulo pt-2">
              Salidas · {salidas.pagos.length} {salidas.pagos.length === 1 ? "pago de mantenimiento" : "pagos de mantenimiento"}
            </h3>
            <div className="superficie overflow-x-auto">
              <table className="tabla">
                <thead>
                  <tr>
                    <th>Hora</th>
                    <th>Concepto</th>
                    <th>Pago</th>
                    <th className="numero">Monto</th>
                  </tr>
                </thead>
                <tbody>
                  {salidas.pagos.map((p) => (
                    <tr key={p.id}>
                      <td className="whitespace-nowrap tabular-nums text-tinta-suave">
                        {/* Si se anotó otro día (un pago atrasado), la hora no es la del pago. */}
                        {fechaLocal(p.creadoEn, entorno.zonaHoraria) === dia ? formatearHora(p.creadoEn, entorno.zonaHoraria) : "—"}
                      </td>
                      <td>
                        {veMantenimiento ? (
                          <Link href={`/mantenimiento/registro/${p.mantenimientoId}`} className="enlace">{p.equipoNombre}</Link>
                        ) : (
                          <span>{p.equipoNombre}</span>
                        )}
                        <span className="block text-sm text-gris">
                          {p.descripcion}
                          {p.proveedor && ` · ${p.proveedor}`}
                        </span>
                      </td>
                      <td className="whitespace-nowrap text-tinta-suave">{nombreDelMetodo(p.metodo)}</td>
                      <td className="numero font-semibold text-rojo">−{formatearDinero(p.monto)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
