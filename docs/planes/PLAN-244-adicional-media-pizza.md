# PLAN #244 — Precio del adicional en media pizza, según el adicional

## Decisión del propietario (14/12/2026 09:17)
«Según el adicional (se marca en cada uno)». Cada adicional lleva una marca:
- **Proporcional** (por defecto): en una fracción se cobra precio × proporción (mitad → 50 %). Ej.: jalapeño.
- **Entero**: en una fracción se cobra el precio completo. Ej.: borde relleno.

Mismo cálculo en PdV de escritorio, PdV móvil, tienda online y tótem (el tótem usa la tienda).

## Estado actual (develop 5ddebfb2)
Los cuatro canales ya cobran **proporcional** para los adicionales de un sabor:
- Escritorio: `seleccionar-variacion-dialog` y `pdv.addVariacionItem` → `precioAdicionalTotal × proporcion`.
- Móvil: `variacion-precio.util.calcularTotalesVariacion` → `adicTotal × proporcion`.
- Tienda (cliente): `pizza-detalle.page` → `precio / n`; (servidor) `tienda-personalizacion-sabor.utils` → `precio × proporcion`; al pasar a venta, `ventas.handler` separa `adicSabores` con la misma regla.
Los adicionales de la pizza entera (no de un sabor) siempre van enteros: no cambian.
Con un solo sabor la proporción es 1: no cambia nada.

## Cambio
1. **Datos**: `adicional.cobro_entero_en_fraccion boolean NOT NULL DEFAULT false` (entidad `cobroEnteroEnFraccion`). Migración aditiva e idempotente PG + SQLite (`1795900000000-AdicionalCobroEnteroFraccion`). Default false = comportamiento actual: ningún precio cambia hasta que alguien marque un adicional.
2. **Regla única** (función pura, replicada en cada proyecto porque no comparten código): `precioAdicionalEnSabor(precio, proporcion, entero) = entero ? precio : precio × proporcion`.
3. **Escritorio**: `PersonalizarProductoDialogResult` suma `precioAdicionalEntero` (parte de `precioAdicionalTotal` que viene de adicionales marcados). Diálogo de variación y `addVariacionItem`: `(total − entero) × proporcion + entero`. `persistirPersonalizacionConSabor` no cambia (guarda el precio del adicional, como hoy).
4. **Móvil**: el resultado de personalizar suma `precioAdicionalEntero`; `SaborCalculo.adicEntero`; `calcularTotalesVariacion` aplica la regla.
5. **Tienda/tótem**: el menú (`getPersonalizacionReceta`) y el snapshot del sabor llevan `entero` por adicional; `resolvePersonalizacionSabores` total con la regla; `pizza-detalle.page` (`precioEnSabor`, `precioPersonalizacion`) con la regla; `ventas.handler` (pedido → venta) usa `a.entero` del snapshot (pedidos viejos sin `entero` → proporcional, como se cobraron).
6. **Admin**: casilla «Cobrar entero en media pizza» en crear/editar adicional (y la columna en la lista con un ícono). El handler de guardar adicional acepta el campo.

## Fuera de alcance
- Precio base de la pizza (estrategia MAYOR_PRECIO/PROMEDIO): no cambia.
- Ítems ya cargados y pedidos viejos: no se recalculan (sin arreglos retroactivos).
- Costo: sigue ponderado por proporción.

## Pruebas
- Unitarias: regla pura en escritorio/móvil/tienda (entero, proporcional, mezcla, 1 sabor, 3 sabores); `resolvePersonalizacionSabores` con adicional marcado; `ventas.handler` pedido→venta con `entero` y sin él (pedido viejo).
- Migración: up/down/up en SQLite y en la copia PG de Don Franco, sin tocar filas existentes.
- **Prueba real (toca cobro)**: en la copia de Don Franco, marcar un adicional como entero, cargar pizza 1/2+1/2 con ese adicional y con uno proporcional en el PdV, cobrar y facturar; verificar que el total de la venta, el cobro y la factura cuadren con la regla. Capturas al propietario.
- `npm run build`, `npm run check`, `test:all` (sin fallas nuevas sobre la línea base) y CI 4/4.

## Riesgos
- Que un canal quede con la regla vieja → mismo caso de prueba en los cuatro y test por canal.
- Redondeo: se mantiene el actual de cada canal (la tienda redondea el total; el servidor manda).
