# Plan #418 — IVA redondeado a los decimales de la moneda

**Problema.** `calcularTotalesFactura` redondea el IVA a entero (`Math.round(base / 11)`). En guaraníes está bien; en una factura en USD/BRL el IVA queda mal (1,36 → 1). La tolerancia del aviso `excesoSobreVenta` (#416) es 0,5 fija.

**Cambio (chico, sin migración).**
1. `factura-totales.util.ts`: parámetro opcional `decimales` (default 0) en `calcularTotalesFactura` y `excesoSobreVenta`. IVA redondeado a `moneda.decimales`; tolerancia = media unidad del último decimal. Decimales inválidos (no numérico, negativo, > 4) caen a 0.
2. `create-factura`: busca `moneda.decimales` de la moneda de la cabecera (si no hay moneda o no existe, 0). El aviso usa `creada.moneda.decimales`.
3. El diálogo de facturar no manda moneda: sigue con 0, igual que el servidor para esas facturas.

**Riesgo.** Para guaraníes y facturas sin moneda (todo lo que emite Don Franco hoy) el resultado es idéntico: el default 0 reproduce `Math.round`. Las columnas `iva10`/`iva5` ya son `decimal(18,2)`.

**Pruebas.** `test:factura-iva-aviso` (casos USD 10 %, 5 % con descuento, PYG, decimales inválidos, tolerancia), `test:factura-items-venta` [P] en SQLite y Postgres (USD 1,36; PYG y sin moneda enteros), tsc, test:all, prueba real cobrar + facturar en copia de Don Franco (la factura en guaraníes tiene que salir igual que antes), CI 4/4.

**Auditoría del diff (1 agente): APROBADO con observaciones, aplicadas.** Comentario de #416 vuelto a su función; tope de decimales en 2 (columnas decimal(18,2)). Queda anotado: si el diálogo de facturar llega a mandar `moneda`, `recalc()` tiene que pasar sus decimales a `calcularTotalesFactura` y `excesoSobreVenta` para que la vista previa coincida con lo guardado. Flotante en ,xx5 exacto (p. ej. 1,005 → 1,00): solo puede salir del reparto del descuento global y es 0,01 de IVA; no se corrige.
