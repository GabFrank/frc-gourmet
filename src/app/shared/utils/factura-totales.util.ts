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
 */
export function calcularTotalesFactura(items: FacturaLineaImporte[], descuento: any = 0): FacturaTotales {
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
    iva10: Math.round(neto10 / 11),
    iva5: Math.round(neto5 / 21),
    total: r2(suma - n(descuento)),
  };
}

/**
 * Cuánto pasa la factura de lo cobrado en la venta (#416); 0 si no la pasa.
 * Medio guaraní de tolerancia por redondeos. Solo sirve para avisar: no hay
 * tope (en el local se factura «CONSUMISION» con monto a mano).
 */
export function excesoSobreVenta(totalFactura: any, totalVenta: any): number {
  const diferencia = r2(n(totalFactura) - n(totalVenta));
  return diferencia > 0.5 ? diferencia : 0;
}
