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
 * menos el descuento global de la factura. Misma fórmula que usaba el diálogo.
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
  return {
    gravada10,
    gravada5,
    exenta,
    iva10: Math.round(gravada10 / 11),
    iva5: Math.round(gravada5 / 21),
    total: r2(gravada10 + gravada5 + exenta - n(descuento)),
  };
}
