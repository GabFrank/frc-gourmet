# PLAN #415 + #416 — IVA con descuento global prorrateado y aviso de factura mayor que la venta

Base: rama del PR #410 (#325/#240). Se mergea después del #410.
Decisiones de Gabriel (27/12/2026): prorratear el descuento global en el IVA (cambio aparte) y, si la factura supera la venta, **solo avisar, sin bloquear**.

## #415 — IVA con descuento global
Hoy `calcularTotalesFactura` (compartida por el diálogo y `create-factura`) calcula `iva10 = gravada10/11` e `iva5 = gravada5/21` sobre el bruto de las líneas y resta el descuento global solo del total. Con descuento, el IVA declarado es mayor al real.

Cambio (solo en `src/app/shared/utils/factura-totales.util.ts`):
- `gravada10`, `gravada5` y `exenta` siguen siendo la suma de las columnas de las líneas (bruto), para que la impresión cuadre con las columnas de la hoja.
- El descuento (acotado a [0, suma]) se reparte proporcional a cada base: `d10 = desc·g10/suma`, `d5 = desc·g5/suma`, el resto a exenta.
- `iva10 = round((g10 − d10)/11)`, `iva5 = round((g5 − d5)/21)`. Sin descuento, el resultado es idéntico al de hoy.
- `total` sin cambios (bruto − descuento).
- Diálogo y servidor ya usan la misma función: no hay que tocar otra cosa. El servidor ya rechaza descuento < 0 o > suma.

## #416 — Aviso si la factura supera la venta (sin bloquear)
- `facturar-dialog`: con venta de origen (`data.venta` y `data.total` del cobro), banner de advertencia visible encima de los totales si `total > totalVenta + 0,5`: «La factura (X) supera lo cobrado en la venta (Y) por Z». Si `data.venta.estado === 'CANCELADA'`, banner «La venta está cancelada». No deshabilita el botón: se emite igual.
- Servidor (`create-factura`): no rechaza. Si la factura tiene venta y su total supera `ventas.total` (o la venta está CANCELADA), `console.warn` con venta, factura (número), totales, diferencia y usuario. Va fuera de la transacción (en Postgres un error no aborta la factura). Como `ventas.total` no se llena al cobrar, lo cobrado se arma con los ítems activos (precio + adicionales − descuento) más el envío; el ajuste F9 no se guarda en la venta, así que con recargo F9 el log puede salir de más. En el diálogo se usa lo cobrado real del PdV: `totalPrincipal − ajusteGlobalNeto()` (`totalCobrado`).
- Helper puro `excesoSobreVenta(totalFactura, totalVenta)` en el util para testear.

## Pruebas
- Nuevo `scripts/test-factura-iva-aviso.ts` (`test:factura-iva-aviso`): sin descuento = mismo IVA de antes; descuento con solo 10 %; mezcla 10/5/exenta; descuento = suma (IVA 0); `excesoSobreVenta` igual/menor/mayor.
- `create-factura` en SQLite: factura con descuento global guarda el IVA prorrateado; factura mayor que la venta se emite (no rechaza).
- `test:factura-items-venta` sigue verde (sin descuento no cambia nada).
- `npm run check`, test:all (línea base), CI 4/4.
- Prueba real cobrando y facturando en copia de Don Franco: venta con descuento global F9 → IVA de la factura = IVA del neto; factura CONSUMISION por más que la venta → aviso visible y se emite. Capturas.

## Auditoría del plan (27/12, 1 agente): APROBADO CON OBSERVACIONES — aplicadas
- `ventas.total` no se llena al cobrar → el servidor arma lo cobrado con ítems activos + envío; sin eso el log saldría en toda factura.
- `data.total` del cobro no incluye el ajuste F9 → el diálogo recibe `totalCobrado = totalPrincipal − ajusteGlobalNeto()`.
- El registro va fuera de la transacción (Postgres).
- Tests agregados en `test:factura-items-venta`: [N] IVA prorrateado guardado (10 % y 5 %), [O] factura mayor que la venta se emite y queda en el log; igual a la venta no avisa. Expectativas de [A] y [H] ajustadas al IVA del neto.

## Auditoría del diff (27/12, 1 agente): APROBADO CON OBSERVACIONES — ninguna bloquea
- Sin descuento el IVA es el de antes; sin líneas no divide por cero; strings de Postgres OK; `where: { venta: { id } }` válido en TypeORM 0.3.21.
- El aviso del diálogo no da falsos positivos con envío, descuento ni recargo F9 y no deshabilita Emitir. El log del servidor va después del commit y no rompe la emisión.
- Fuera de alcance → issue aparte: el IVA se redondea a entero también en monedas con decimales (preexistente); la tolerancia de 0,5 es fija por moneda.
- Recargo F9: el log del servidor sale de más (documentado, solo registro).
