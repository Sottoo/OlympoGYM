import { ErrorDeDominio } from "../shared/ErrorDeDominio";
import { pluralizar } from "../shared/texto";
import { LIMITES, limpiarEspacios, PATRON_CODIGO, revisarDinero, revisarEntero } from "../shared/reglas";

export type CategoriaProducto = "suplementos" | "bebidas" | "snacks" | "accesorios" | "ropa" | "otros";

export const CATEGORIAS_PRODUCTO: Record<CategoriaProducto, string> = {
  suplementos: "Suplementos",
  bebidas: "Bebidas",
  snacks: "Snacks",
  accesorios: "Accesorios",
  ropa: "Ropa",
  otros: "Otros",
};

/**
 * Cómo se vende y se cuenta un producto:
 *  · pieza: botellas, barras, shakers… (existencia en piezas).
 *  · gramo: por scoop (o servicio), como la proteína o la creatina. Se vende por
 *    porción y la mercancía entra por botes; en pantalla solo se habla de
 *    scoops y botes. Los gramos son la medida interna de la existencia: lo que
 *    importa es cuántas porciones salen de un bote (envaseGramos ÷ porcionGramos).
 */
export type UnidadProducto = "pieza" | "gramo";

export interface Producto {
  id: string;
  nombre: string;
  categoria: CategoriaProducto;
  /** Código de barras o clave interna (opcional). */
  codigo: string | null;
  precioVenta: number;
  /** Lo que le cuesta al gimnasio cada pieza; a granel, cada envase (bote). Opcional, para el margen. */
  costo: number | null;
  /** Solo cambia con movimientos de inventario; nunca se edita directamente. Piezas o gramos. */
  stock: number;
  /** Con esta cantidad o menos, el producto se marca como "stock bajo". Piezas o gramos. */
  stockMinimo: number;
  unidad: UnidadProducto;
  /** A granel: cuántos gramos lleva una porción y cómo se le dice ("scoop", "servicio"). El precio es por porción. */
  porcionGramos: number | null;
  porcionNombre: string | null;
  /** A granel: cuántos gramos trae cada envase que llega del proveedor (un bote de 2 lb ≈ 907 g). */
  envaseGramos: number | null;
  /** Ruta de la foto en el almacén de archivos (null = sin foto: se ve su dibujo bordado). */
  foto: string | null;
  activo: boolean;
  creadoEn: string;
}

export type DatosProducto = Pick<
  Producto,
  "nombre" | "categoria" | "codigo" | "precioVenta" | "costo" | "stockMinimo" | "unidad" | "porcionGramos" | "porcionNombre" | "envaseGramos"
>;

export type EstadoStock = "agotado" | "bajo" | "suficiente";

export function validarProducto(datos: DatosProducto): DatosProducto {
  const nombre = limpiarEspacios(datos.nombre);
  const codigo = datos.codigo?.trim().toUpperCase() || null;
  if (nombre.length < 2) throw new ErrorDeDominio("Escribe el nombre del producto.", "nombre");
  if (nombre.length > LIMITES.nombreProducto) throw new ErrorDeDominio(`El nombre puede tener hasta ${LIMITES.nombreProducto} caracteres.`, "nombre");
  if (!/[\p{L}]/u.test(nombre)) throw new ErrorDeDominio("El nombre del producto debe llevar letras.", "nombre");
  if (!Object.hasOwn(CATEGORIAS_PRODUCTO, datos.categoria)) throw new ErrorDeDominio("Elige una categoría.", "categoria");
  if (codigo && !PATRON_CODIGO.test(codigo)) throw new ErrorDeDominio("El código solo lleva letras sin acento, números y guion (máximo 30).", "codigo");
  const errorPrecio = revisarDinero(datos.precioVenta, { minExclusivo: true, que: "El precio de venta" });
  if (errorPrecio) throw new ErrorDeDominio(errorPrecio, "precioVenta");
  if (datos.costo !== null) {
    const errorCosto = revisarDinero(datos.costo, { que: "El costo" });
    if (errorCosto) throw new ErrorDeDominio(errorCosto, "costo");
  }
  const errorMinimo = revisarEntero(datos.stockMinimo, { min: 0, max: 1_000_000, que: "El stock mínimo" });
  if (errorMinimo) throw new ErrorDeDominio(errorMinimo, "stockMinimo");
  const centavos = (x: number) => Math.round(x * 100) / 100;
  const base = { ...datos, nombre, codigo, precioVenta: centavos(datos.precioVenta), costo: datos.costo === null ? null : centavos(datos.costo) };

  if (datos.unidad !== "gramo") return { ...base, unidad: "pieza", porcionGramos: null, porcionNombre: null, envaseGramos: null };

  const errorPorcion = revisarEntero(Number(datos.porcionGramos), { min: 1, max: 1000, que: "La porción" });
  if (errorPorcion) throw new ErrorDeDominio(errorPorcion, "porcionGramos");
  const porcionNombre = limpiarEspacios(datos.porcionNombre ?? "").toLowerCase() || "porción";
  if (porcionNombre.length > 20 || !/^[\p{L} ]+$/u.test(porcionNombre)) {
    throw new ErrorDeDominio("El nombre de la porción lleva solo letras (por ejemplo, scoop o servicio).", "porcionNombre");
  }
  if (datos.envaseGramos !== null) {
    const errorEnvase = revisarEntero(datos.envaseGramos, { min: 1, max: 50_000, que: "Lo que rinde el bote" });
    if (errorEnvase) throw new ErrorDeDominio(errorEnvase, "porcionesPorBote");
  }
  if (base.costo !== null && datos.envaseGramos === null) {
    throw new ErrorDeDominio(`Para usar el costo, indica cuántos ${pluralizar(porcionNombre)} salen de un bote.`, "porcionesPorBote");
  }
  return { ...base, unidad: "gramo", porcionGramos: Number(datos.porcionGramos), porcionNombre, envaseGramos: datos.envaseGramos };
}

export const esGranel = (p: Pick<Producto, "unidad">) => p.unidad === "gramo";

/** Precio de una unidad de existencia: la pieza, o el gramo a granel. */
export function precioPorUnidad(p: Pick<Producto, "unidad" | "precioVenta" | "porcionGramos">): number {
  return esGranel(p) && p.porcionGramos ? p.precioVenta / p.porcionGramos : p.precioVenta;
}

/** Costo de una unidad de existencia (pieza o gramo). Null si no hay costo capturado. */
export function costoPorUnidad(p: Pick<Producto, "unidad" | "costo" | "envaseGramos">): number | null {
  if (p.costo === null) return null;
  if (!esGranel(p)) return p.costo;
  return p.envaseGramos ? p.costo / p.envaseGramos : null;
}

/**
 * Importe de vender `cantidad` (piezas o gramos), redondeado a centavos. Se
 * calcula en centavos enteros (precio de la porción × gramos ÷ gramos de la
 * porción) para que la pantalla de cobro y la venta guardada den lo mismo.
 */
export function importeDe(p: Pick<Producto, "unidad" | "precioVenta" | "porcionGramos">, cantidad: number): number {
  const centavos = Math.round(p.precioVenta * 100) * cantidad;
  return Math.round(esGranel(p) && p.porcionGramos ? centavos / p.porcionGramos : centavos) / 100;
}

const miles = (n: number) => Math.round(n).toLocaleString("es-MX");
const enPlural = (palabra: string, n: number) => pluralizar(palabra, n);

type DeGranel = Pick<Producto, "porcionGramos" | "porcionNombre" | "envaseGramos">;

/** Lo que pesa una porción cuando no se sabe. Solo es la medida interna: no se muestra. */
export const PORCION_INTERNA = 30;

const enBotes = (n: number) => `${miles(n)} ${n === 1 ? "bote" : "botes"}`;

/** "15 scoops". Si quedó una fracción (ventas de antes por gramos), "≈ 1.5 scoops". */
export function enPorciones(p: Pick<DeGranel, "porcionGramos" | "porcionNombre">, gramos: number): string {
  const n = Math.round((gramos / (p.porcionGramos || 1)) * 10) / 10;
  const exacta = gramos % (p.porcionGramos || 1) === 0;
  return `${exacta ? "" : "≈ "}${n.toLocaleString("es-MX")} ${enPlural(p.porcionNombre ?? "porción", n)}`;
}

/** Cuántas porciones enteras salen de un bote (null si no se sabe). */
export function porcionesPorBote(p: Pick<DeGranel, "porcionGramos" | "envaseGramos">): number | null {
  return p.envaseGramos && p.porcionGramos ? Math.floor(p.envaseGramos / p.porcionGramos) : null;
}

/** "12 piezas" o "15 scoops". */
export function describirCantidad(p: Pick<Producto, "unidad" | "porcionGramos" | "porcionNombre">, cantidad: number): string {
  return esGranel(p) ? enPorciones(p, cantidad) : `${miles(cantidad)} ${cantidad === 1 ? "pieza" : "piezas"}`;
}

/**
 * La existencia como se cuenta en el anaquel: "2 botes + 15 scoops" (o "15 scoops"
 * si no llega a un bote) y, aparte, el total en porciones.
 */
export function existenciaGranel(p: DeGranel, gramos: number): { principal: string; detalle: string } {
  const porcion = p.porcionGramos || 1;
  const contar = (g: number) => enPorciones(p, Math.floor(g / porcion) * porcion);
  const botes = p.envaseGramos ? Math.floor(gramos / p.envaseGramos) : 0;
  const total = contar(gramos);
  if (botes === 0) return { principal: total, detalle: p.envaseGramos && gramos > 0 ? "Menos de un bote" : "" };
  const sueltos = Math.floor((gramos - botes * p.envaseGramos!) / porcion);
  return {
    principal: sueltos > 0 ? `${enBotes(botes)} + ${contar(sueltos * porcion)}` : enBotes(botes),
    detalle: `${total} en total`,
  };
}

/** Un movimiento en la medida más natural: "2 botes" o "1 scoop". */
export function cantidadCorta(p: Pick<Producto, "unidad" | "porcionGramos" | "porcionNombre" | "envaseGramos">, cantidad: number): string {
  const n = Math.abs(cantidad);
  if (!esGranel(p)) return miles(n);
  if (p.envaseGramos && n > 0 && n % p.envaseGramos === 0) return enBotes(n / p.envaseGramos);
  return enPorciones(p, n);
}

export function estadoDeStock(producto: Pick<Producto, "stock" | "stockMinimo">): EstadoStock {
  if (producto.stock <= 0) return "agotado";
  if (producto.stock <= producto.stockMinimo) return "bajo";
  return "suficiente";
}

/** Margen de ganancia como fracción del precio (0.3 = 30 %). Null si no hay costo. */
export function margenDe(producto: Pick<Producto, "precioVenta" | "costo" | "unidad" | "porcionGramos" | "envaseGramos">): number | null {
  const costo = costoPorUnidad(producto);
  const precio = precioPorUnidad(producto);
  if (costo === null || precio <= 0) return null;
  return (precio - costo) / precio;
}
