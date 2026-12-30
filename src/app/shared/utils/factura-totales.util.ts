/**
 * Importes de factura, compartidos por el diálogo de facturar y `create-factura`
 * (#325, #240). Funciones puras: sin Angular ni TypeORM.
 *
 * Number() en todo: los `decimal` llegan como STRING desde Postgres y
 * `"90000.00" + "10000.00"` concatena.
 */

const n = (v: any): number => {
  const x = Number(v);
  return isFinite(x) ? x : 0;
};

const r2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * Redondeo a los decimales de la moneda (#418): 0 en guaraníes, 2 en USD/BRL.
 * Un valor raro (negativo, no numérico, más de 2) cae a 0, como el guaraní:
 * las columnas de la factura son decimal(18,2).
 */
const decimalesValidos = (d: any): number => {
  const x = Math.trunc(Number(d));
  return isFinite(x) && x >= 0 && x <= 2 ? x : 0;
};
const redondear = (v: number, decimales: any): number => {
  const f = Math.pow(10, decimalesValidos(decimales));
  return Math.round(v * f) / f;
};

/**
 * Precio unitario facturable de un ítem de venta: lo que se cobró por unidad.
 * Precio de venta + adicionales − descuento propio del ítem, nunca negativo.
 */
export function precioUnitarioFacturable(item: {
  precioVentaUnitario?: any;
  precioUnitario?: any;
  precioAdicionales?: any;
  descuentoUnitario?: any;
}): number {
  const base = n(item?.precioVentaUnitario ?? item?.precioUnitario);
  const valor = base + n(item?.precioAdicionales) - n(item?.descuentoUnitario);
  return Math.max(0, r2(valor));
}

export interface FacturaLineaImporte {
  cantidad?: any;
  precioUnitario?: any;
  ivaTipo?: any;
}

export interface FacturaTotales {
  gravada10: number;
  gravada5: number;
  exenta: number;
  iva10: number;
  iva5: number;
  total: number;
}

/** Total de una línea: cantidad × precio unitario. */
export function totalLineaFactura(it: FacturaLineaImporte): number {
  return r2(n(it?.cantidad) * n(it?.precioUnitario));
}

/**
 * Subtotales por tasa, IVA incluido (Paraguay: 10 % → /11, 5 % → /21) y total
 * menos el descuento global de la factura.
 *
 * Las gravadas quedan en bruto (la suma de cada columna, como se imprime). El
 * IVA sale de la base neta: el descuento global se reparte entre las tasas en
 * proporción a cada una (#415). Sin descuento, el IVA es el mismo de antes.
 *
 * El IVA se redondea a los decimales de la moneda de la factura (#418). Sin
 * moneda (o en guaraníes) son 0: el mismo entero de siempre.
 */
export function calcularTotalesFactura(items: FacturaLineaImporte[], descuento: any = 0, decimales: any = 0): FacturaTotales {
  let gravada10 = 0, gravada5 = 0, exenta = 0;
  for (const it of items || []) {
    const linea = totalLineaFactura(it);
    const iva = Number(it?.ivaTipo);
    if (iva === 10) gravada10 += linea;
    else if (iva === 5) gravada5 += linea;
    else exenta += linea;
  }
  gravada10 = r2(gravada10);
  gravada5 = r2(gravada5);
  exenta = r2(exenta);
  const suma = gravada10 + gravada5 + exenta;
  const desc = suma > 0 ? Math.min(Math.max(n(descuento), 0), suma) : 0;
  const neto10 = desc ? gravada10 - (desc * gravada10) / suma : gravada10;
  const neto5 = desc ? gravada5 - (desc * gravada5) / suma : gravada5;
  return {
    gravada10,
    gravada5,
    exenta,
    iva10: redondear(neto10 / 11, decimales),
    iva5: redondear(neto5 / 21, decimales),
    total: r2(suma - n(descuento)),
  };
}

/**
 * Cuánto pasa la factura de lo cobrado en la venta (#416); 0 si no la pasa.
 * Tolerancia de media unidad del último decimal de la moneda por redondeos
 * (0,5 en guaraníes, 0,005 en USD; #418). Solo sirve para avisar: no hay tope
 * (en el local se factura «CONSUMISION» con monto a mano).
 */
export function excesoSobreVenta(totalFactura: any, totalVenta: any, decimales: any = 0): number {
  const diferencia = r2(n(totalFactura) - n(totalVenta));
  const tolerancia = 0.5 / Math.pow(10, decimalesValidos(decimales));
  return diferencia > tolerancia ? diferencia : 0;
}
