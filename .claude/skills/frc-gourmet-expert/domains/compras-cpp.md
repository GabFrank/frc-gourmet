# Dominio: Compras y Cuentas por Pagar

Workflow de compras a proveedores con pago unificado vía CPP (refactor 2026-05-05).

> **Cliente mobile (PWA):** desde 2026-07-30 hay **paridad práctica** en el mobile: lista con
> filtros + estado de pago, detalle, finalizar/anular, alta simplificada, CRUD de proveedores,
> pago mixto de cuota (+ anular) y dashboard. Todo por `/api/rpc` (sin backend nuevo). **Diferido:**
> compra compleja multi-ítem y OCR/IA. Detalle → [../architecture/mobile-pwa.md](../architecture/mobile-pwa.md)
> ("Cobertura Compras mobile"). Manual de pruebas: `docs/testing/TESTING-CHECKLIST-COMPRAS-PWA.md`.

> **Vinculado:** existe un módulo de **Importación de facturas con OCR + IA** que crea Compras borrador (estado ABIERTO) a partir de fotos/PDFs vía GPT-4o vision, con sistema de aliases que aprende. Una vez creado el borrador desde OCR, el flujo de **finalización** (stock, costo, CPP) es el mismo que se describe acá. Documentación dedicada → [importacion-facturas-ocr.md](importacion-facturas-ocr.md).

## Estados de la compra

```
ABIERTO (borrador editable)
  ↓ finalizar
FINALIZADO (impacta stock + costo + caja)
  ↓ anular (con motivo)
CANCELADO
```

`ACTIVO` existe en el enum pero está deprecated.

## Entidades

### Proveedor

```typescript
{
  nombre, razon_social?, ruc?, telefono?, direccion?
  activo
  persona?: Persona      // vinculación opcional con entidad Persona
  compras: Compra[]
  proveedorProductos: ProveedorProducto[]
}
```

### ProveedorProducto (histórico de precios)

```typescript
{
  proveedor_id, producto_id (nullable para legacy data)
  ultimoCostoUnitario: decimal(14,2) nullable  // EN UNIDAD BASE del producto, NO en presentación
  ultimaCompraFecha: date nullable
  compra_id nullable                            // referencia a la última compra que actualizó
  activo
}
```

**Sin constraint UNIQUE** — la unicidad de (proveedor, producto) se valida en handler (`upsertProveedorProducto`) por compatibilidad con datos legacy (`producto_id` puede ser NULL).

**costo en UNIDAD BASE**: aunque se compre en cajas (presentación), el costo histórico se guarda dividido por `presentacion.cantidad`. Permite comparaciones entre compras con distintas presentaciones.

### Compra

```typescript
{
  estado: CompraEstado          // ABIERTO | ACTIVO (deprecated) | FINALIZADO | CANCELADO
  isRecepcionMercaderia         // flag para diferenciar OC de recepción (sin flujo aún)
  numeroNota?, tipoBoleta       // LEGAL | COMUN | OTRO | SIN_COMPROBANTE
  fechaCompra: date             // de la boleta del proveedor
  credito: boolean              // true → genera N cuotas, false → 1 cuota
  plazoDias?: int               // legacy, ahora cuotas mensuales
  total: decimal(14,2)          // suma subtotales detalles
  motivoAnulacion?: text
  proveedor: Proveedor
  moneda: Moneda                // una sola moneda por compra
  formaPagoCompra: FormaPagoCompra  // EFECTIVO | BANCO (enum acotado, NO la tabla FormasPago)
  cuentaBancaria?: CuentaBancaria   // requerido si BANCO + pagar inmediatamente
  compraCategoria?: CompraCategoria
  cuentaPorPagar?: CuentaPorPagar   // FK a CPP generada al finalizar
  detalles: CompraDetalle[]
  // Deprecated:
  pago?: Pago                   // legacy, ya no se setea
  formaPago?: FormasPago        // legacy, reemplazado por formaPagoCompra enum
}
```

### CompraDetalle

```typescript
{
  compra_id
  producto_id nullable       // permite null en legacy data
  presentacion_id nullable
  cantidad: decimal(10,3)    // unidades en la presentación (ej: 10 cajas)
  costoUnitarioPresentacion: decimal(14,2)  // costo por presentación (ej: $/caja)
  subtotal: decimal(14,2)    // cantidad × costoUnitario
  cantidadUnidadBase: decimal(10,3)  // cantidad × presentacionFactor (unidades en UB)
  activo
}
```

**Sin IVA separado**: `costoUnitarioPresentacion` es el valor que el usuario ingresa (con o sin IVA según política de entrada). No hay columnas de impuesto.

### Clasificación de ítems de compra (PR #362, nov 2026)

Plan: `docs/planes/PLAN-clasificacion-items-compras.md` (página del propietario «plan-clasificacion-compras-gourmet»).
- **`CompraItemClase`** (`compra_item_clase`: nombre, destino, controlaStockPorDefecto, orden, activo); la semilla trae 7 clases. `destino` es el tipo `CompraItemDestino` = `CMV` | `GASTO_OPERATIVO` | `REVENTA` (constante `COMPRA_ITEM_DESTINOS`).
- `clase_id` en `producto`, `subfamilia` y `compras_detalles`. **Clase efectiva**: la de la línea → la del producto → la de la subfamilia; se fija al crear la línea (`claseParaLineaNueva`, `electron/utils/compra-clase.utils.ts`).
- `CompraDetalle` suma además `aliasId`, `textoOriginal` (500), `precioCostoId` y `precioCostoPrevioId` (snapshot para revertir costo, #363). `OcrAliasProducto` suma `marca`, `contenido`, `codigoProveedor`, `activo`.
- **Canales** (`compra-clases.handler.ts`): `get-compra-item-clases` (sin permiso, lectura abierta a propósito), `create-/update-compra-item-clase` y `upsert-alias-producto` (`COMPRAS_GESTIONAR`), `get-alias-productos-proveedor` (`COMPRAS_VER`), `get-reporte-compras-por-clase` (`COMPRAS_DASHBOARD_VER`).
- **Filtros por clase en el listado (#306):** `get-compras-paginado` acepta `claseId` (número o `'SIN_CLASE'`), `destino` (`CMV`/`GASTO_OPERATIVO`/`REVENTA`), `monedaId` y `estados` (lista o «FINALIZADO,ACTIVO»). Clase y destino filtran con `EXISTS` sobre líneas **activas** de `compras_detalles` (la misma línea cumple ambos; no duplica filas ni el `count`); las simplificadas no salen. Valores inválidos → error. Helpers puros: `filtroClaseCompra` / `filtroEstadosCompra` en `electron/utils/compra-clase.utils.ts`. En la UI: combos «Destino» y «Clase de ítem» en Compras; en el dashboard, clic en una fila de «Compras por clase» (salvo «Sin detalle») abre un tab de Compras con `setData({ filtroClase: { claseId, monedaId, estados: ['FINALIZADO','ACTIVO'], desde, hasta, etiqueta } })`, los mismos criterios del reporte; se valida con `validarFiltroClaseInicial` (`list-compras.filtros.ts`). `get-compras-paginado` no llama a `ensurePermission` (lo cuida la ruta). Tests: `npm run test:clasificacion-compras`.
- **Reporte por clase:** subtotal prorrateado de compras FINALIZADO/ACTIVO, borradores aparte, filas «Sin clasificar» y «Sin detalle». No incluye gastos de caja. Bloque nuevo en el dashboard de compras.
- **UI:** Compras → Configuración → «Clases de ítem» (`COMPRAS_VER`); columna Clase por línea en el detalle de la compra. Migración `1794356000000-ClasificacionItemsCompra`. Test: `test:clasificacion-compras`.

### CompraCategoria

Jerárquica (padre self-ref): "Mercadería", "Servicios", "Gastos Operativos". Permite filtrar listado y reportar.

### Forma de pago: dos conceptos diferentes

| Concepto | Tipo | Donde |
|---|---|---|
| `FormaPagoCompra` (enum) | EFECTIVO, BANCO | En `compras/forma-pago-compra.enum.ts`. Acotado para compras. |
| `FormasPago` (entidad) | Tabla con N filas (Efectivo, Tarjeta, PIX, etc.) | Catálogo general usado en ventas, caja mayor. |

`Compra.formaPagoCompra` (enum) reemplaza al legacy FK `Compra.formaPago` (que era `FormasPago`).

## Cuentas por Pagar (CPP)

`financiero/cuenta-por-pagar.entity.ts`:

```typescript
CuentaPorPagar {
  descripcion: string                // "COMPRA #X — Proveedor"
  tipo: CuentaPorPagarTipo           // COMPRA | PRESTAMO | PRESTAMO_FUNCIONARIO | OTRO
  proveedor?: Proveedor
  funcionario?: Funcionario           // si PRESTAMO_FUNCIONARIO
  montoTotal: decimal(14,2)
  montoPagado: decimal(14,2)
  moneda: Moneda
  fechaInicio: date                   // = fechaCompra para contado, fecha elegida para crédito
  cantidadCuotas: int                 // 1 (contado) o N (crédito)
  estado: CuentaPorPagarEstado        // ACTIVO | PAGADO | CANCELADO
  observacion?: text                  // "NOTA {numeroNota}"
  compra_id?: int                     // columna plana, sin FK constraint ORM
  cuotas: CuentaPorPagarCuota[]
}

CuentaPorPagarCuota {
  numero: int                         // 1, 2, ..., N
  fechaVencimiento: date
  monto: decimal(14,2)                // monto original
  montoPagado: decimal(14,2)
  estado: CuotaEstado                 // PENDIENTE | PARCIAL | PAGADA | VENCIDA | CANCELADA
  fechaPago?: datetime
  observacion?
  cuentaPorPagar: CuentaPorPagar (M:1)
}
```

## Refactor 2026-05-05: pago unificado

**Antes** del refactor:
- Contado: `EGRESO_COMPRA` directo en Caja Mayor. Sin CPP.
- Crédito: CPP + N cuotas. Pago vía dialog específico.

**Después** del refactor:
- **TODA compra finalizada genera CPP**:
  - Contado: 1 cuota con `fechaVencimiento = fechaCompra`.
  - Crédito: N cuotas mensuales (lógica existente).
- El pago vive como operación **posterior**, accesible desde Caja Mayor → Egreso → "Pagar compras".
- Si user marca `pagarAhora=true` (contado), `finalizar-compra` retorna `cuotaIdParaPagar` para abrir el dialog de pago inmediatamente.

**Datos legacy no migrados**: compras 1-6 pre-refactor con contado siguen sin CPP — aparecen como "ya pagadas" en lista. Enum `EGRESO_COMPRA` se mantiene en `caja-mayor-enums.ts` por compatibilidad.

## Flujo: finalizar-compra

`compras.handler.ts:527-663`. Transacción atómica:

```
1. Validar: estado=ABIERTO, tiene detalles, tiene proveedor
2. Para cada detalle:
   a. costoUB = costoUnitarioPresentacion / presentacionFactor (Presentacion.cantidad)
   b. Costo promedio ponderado vía helper `aplicarCostoPromedioPonderado(qr, ...)` (se calcula ANTES de persistir el StockMovimiento, sino el denominador queda inflado):
      - si stockAnterior <= 0 o sin costo previo: nuevoCosto = costoUB
      - sino: (stockAnterior × costoAnterior + cantidadAgregada × costoUB) / (stockAnterior + cantidadAgregada)
      - Desactiva PrecioCosto previo (activo=false)
      - Inserta nuevo PrecioCosto fuente=COMPRA, activo=true
   c. Si producto.controlaStock:
      - StockMovimiento (tipo=COMPRA, cantidad=cantidadUnidadBase, fecha=fechaCompra, referencia=compraId)
   d. upsertProveedorProducto (ultimoCostoUnitario en UB, ultimaCompraFecha)
3. Generar CuentaPorPagar:
   - tipo=COMPRA, montoTotal=total, fechaInicio
   - cantidadCuotas = credito ? N : 1
   - estado=ACTIVO, compra_id=this.id
4. Generar cuotas:
   - Contado: 1 cuota (vencimiento = fechaCompra, monto = total)
   - Crédito: N cuotas (vencimiento = fechaInicio + i meses, monto = total/N, última absorbe diferencia)
5. Compra.estado = FINALIZADO
6. Si pagarAhora=true (sólo contado): retornar cuotaIdParaPagar
```

## Flujo: anular-compra

`compras.handler.ts:666-783`:

**Si estaba ABIERTO**: solo `Compra.estado = CANCELADO`. Sin reversiones.

**Si estaba FINALIZADO**:
1. **Validar**: `cuentas_por_pagar_cuotas WHERE cpp.compra_id = ? AND monto_pagado > 0` debe estar vacío. Si hay cuotas pagadas → error "anula primero los pagos".
2. **CPP**: estado → CANCELADO. Cuotas PENDIENTE → CANCELADA.
3. **Caja Mayor**: buscar `CajaMayorMovimiento.compraId = this.id` y crear contra-movimiento ANULACION restituyendo saldo.
4. **Stock**: por cada detalle con `controlaStock=true`, crear `StockMovimiento.AJUSTE_NEGATIVO` para revertir el ingreso.
5. **El costo se revierte** (#189, PR #363, nov 2026): **EXACTO** si fue la última compra que movió el costo (reactiva el `PrecioCosto` previo guardado en `compras_detalles.precio_costo_previo_id`); **RECALCULADO** si hubo compras posteriores o la línea no tiene snapshot (rehace el promedio ponderado con las compras vigentes); **SIN_CAMBIO** con aviso si el costo activo es manual o de receta. Devuelve `{success, costos:[{productoId, modo, costoAnterior, costoNuevo, aviso?}]}` (tipo `ModoReversionCosto`). En Postgres, `bloquearProductosParaCosto` (FOR NO KEY UPDATE) al finalizar y al anular. Helpers en `electron/utils/costo-compra.utils.ts`; migración `1794700000000-CompraDetalleSnapshotCosto`. Las compras anuladas antes del fix no se tocaron. Test: `test:costo-anular-compra`.

## Flujo: pagar compras (desde 2026-08, wizard único)

> **`pagar-compras-dialog` fue eliminado.** El pago de cuotas de compra pasó al
> wizard único de Caja Mayor (`pagar-obligaciones-dialog`, concepto `COMPRA`),
> junto con gastos, vales y salarios. Detalle del subsistema →
> [financiero-caja-mayor.md](financiero-caja-mayor.md) § Pago consolidado.

Lo que cambia para compras:

- **La compra simplificada ya no paga**: no hay "Pagar ahora" ni "Pago mixto" en
  el alta. Deja su cuota pendiente y se salda desde Caja Mayor → Pagar compras.
- El **"pagar ahora"** al finalizar una compra compleja abre el wizard genérico
  con la cuota preseleccionada.
- El wizard permite **varias cuotas del mismo proveedor** en un solo egreso, con
  varias monedas y formas de pago, y pago **parcial** por cuota (compras es el
  único concepto que lo admite).
- Estado de la cuota/CPP: lo aplica `aplicarEstadoPagoCuota` /
  `revertirEstadoPagoCuota`, los mismos helpers de siempre — el pago consolidado
  no reimplementa la lógica de deuda.

El canal `pagar-cuotas-compras-lote` **sigue vivo** (lo consume la PWA mobile con
su propia pantalla), igual que `pagar-cpp-cuota` y `pagar-cpp-cuota-mixto`.

### Handler: pagar-cuotas-compras-lote

`cuentas-por-pagar.handler.ts:643-698`. Itera cuotas y llama `aplicarPagoCpoCuota()` (línea 88-193) **en una sola transacción**.

`aplicarPagoCpoCuota()`:
- Valida cuota existe, no PAGADA/CANCELADA, monto > 0, monto ≤ saldo + 0.005 (tolerancia decimal).
- Cuota.montoPagado += monto. Recalcula estado:
  - Si monto == saldo: estado = PAGADA, fechaPago = now.
  - Si parcial: estado = PARCIAL.
- CPP.montoPagado += monto. Si todas cuotas PAGADA: cpp.estado = PAGADO.
- Si fuente=CAJA_MAYOR:
  - Crear `CajaMayorMovimiento` con `cuentaPorPagarCuotaId` y tipo según `cpp.tipo`: `EGRESO_CUOTA_COMPRA` (COMPRA/OTRO), `EGRESO_CUOTA_PRESTAMO` (PRESTAMO), o `INGRESO_COBRO_CUOTA_PRESTAMO_FUNCIONARIO` (PRESTAMO_FUNCIONARIO).
  - Descuenta saldo vía `descontarSaldoCajaMayor` (o `sumarSaldoCajaMayor` si PRESTAMO_FUNCIONARIO, que es ingreso).
- Si fuente=CUENTA_BANCARIA: resta `cuentaBancaria.saldo` (suma si PRESTAMO_FUNCIONARIO).

## Pago mixto de cuota (multi-forma / multi-moneda)

Permite pagar UNA cuota de CPP (compra) con **varias formas de pago y/o monedas** en una sola operación, imitando el detalle del Gasto. Alcance: fuente **Caja Mayor** (cada línea con su moneda + forma; para pagar por banco se usa el flujo single-forma existente).

**Aditivo — no toca `cuentas_por_pagar(_cuotas)`.** `cuota.monto`/`montoPagado` siguen en la moneda del CPP; cada línea se **convierte** a esa moneda y la SUMA reduce la cuota. Los pagos single-forma existentes no cambian (ruta separada).

- **Entidad nueva** `PagoCuotaCppDetalle` (`entities/financiero/pago-cuota-cpp-detalle.entity.ts`, tabla `pago_cuota_cpp_detalles`): una fila por línea — `cuentaPorPagarCuotaId`, `moneda`, `formaPago?`, `fuente`, `montoOrigen` (moneda de la línea), `cotizacion`, `montoCpp` (convertido), `cajaMayorMovimientoId?`, `cuentaBancariaId?`. Guarda cotización + monto convertido para que una anulación sea determinística (reversal-ready). Migración `1785320463398-AddPagoCuotaCppDetalle.ts` (driver-aware, `IF NOT EXISTS`).
- **Helper** `aplicarPagoMixtoCuota(qr, { cuotaId, lineas, observacion? }, user, ds)` (`cuentas-por-pagar.handler.ts`): valida y convierte cada línea a la moneda del CPP (cotización manual o `getCotizacionCompraLocal` de `electron/utils/moneda.utils.ts`; error si falta), crea un `CajaMayorMovimiento EGRESO_CUOTA_COMPRA` (o débito bancario) por línea + un `PagoCuotaCppDetalle`, y llama **una sola vez** a `aplicarEstadoPagoCuota` con la suma convertida. No sobre-paga (valida ≤ saldo).
- **Handler IPC** `pagar-cpp-cuota-mixto` (permiso `COMPRAS_GESTIONAR`). Expuesto como `repo.pagarCppCuotaMixto(payload)` (`payload = { cuotaId, lineas:[{ monedaId, formaPagoId, monto, cotizacion?, fuente, cajaMayorId }], observacion? }`).
- **UI** `pago-mixto-cuota-dialog/` (`financiero/caja-mayor/pago-mixto-cuota-dialog/`): tabla de líneas (moneda + forma + monto) con conversión en vivo a la moneda de la deuda y total vs saldo; reusa `CurrencyInputDirective` y `confirmarSaldosNegativos`. Se accede desde:
  1. **Diálogo "Pagar compras" (lote)** — menú ⋮ por fila → "Pago mixto". Cubre también el **"pagar ahora"** al finalizar una compra compleja (ese flujo abre este diálogo).
  2. **Detalle de CPP** (`cuenta-por-pagar-detalle`) — menú de la cuota → "Pago mixto" (solo si `cpp.tipo === 'COMPRA'`).
  3. **Compra simplificada** (`crear-compra-simplificada-dialog`) — checkbox "Pago mixto": crea la compra sin pagar y abre el diálogo para su cuota (mismo patrón que el "pagar ahora" del complejo).
  4. **Cajón del PdV** (`pagar-compra-caja-dialog`, modos Crear y Pagar) — checkbox "Pago mixto": N líneas efectivo (moneda + forma + monto) que se asientan como `EgresoCaja` (NO pasan por Caja Mayor) + un `PagoCuotaCppDetalle` con `fuente='PDV_CAJA'` y `egresoCajaId`. Los canales `crear-compra-simplificada-caja` / `pagar-compra-cuota-caja` aceptan `lineas` (backward-compat: sin `lineas` = pago single). Helper `aplicarPagoMixtoCajaCuota` en `pdv-egresos.handler.ts`; conversión con `getCotizacionCompraLocal`. Migración `1785335253817-AddEgresoCajaToPagoCuotaDetalle.ts` (columna `egreso_caja_id`). **Anulación:** `anular-egreso-caja` revierte por línea — si el egreso tiene un `PagoCuotaCppDetalle`, descuenta su `montoCpp` (moneda del CPP) y borra el detalle; si no, el `egreso.monto` (single, como siempre).

### Anulación del pago mixto

`anular-pago-mixto-cuota` (permiso `COMPRAS_GESTIONAR`, `repo.anularPagoMixtoCuota({ cuotaId, motivo? })`): por cada `PagoCuotaCppDetalle` de la cuota revierte el movimiento (contra-movimiento `ANULACION` en Caja Mayor con `sumarSaldoCajaMayor`, o `AJUSTE_POSITIVO` en banco), descuenta del `montoPagado` (cuota + CPP) la suma convertida (`revertirEstadoPagoCuota`) y elimina los detalles (el ledger de Caja Mayor queda de auditoría). `get-cuotas-con-pago-mixto(cppId)` devuelve las cuotas con pago mixto para mostrar la acción. UI: menú de la cuota en `cuenta-por-pagar-detalle` → "Anular pago mixto" (disponible aunque la cuota esté PAGADA). Esto además **cubre el gap preexistente** de que `anular-caja-mayor-movimiento` bloqueaba (redirige a "Cuentas por Pagar") los movimientos con `cuentaPorPagarCuotaId` — al menos para los pagos mixtos.

**Cobertura total:** diálogo "Pagar compras" (lote) · "pagar ahora" de compra compleja · pago individual de cuota (detalle CPP) · compra simplificada · **cajón del PdV** · anulación (Caja Mayor/banco vía `anular-pago-mixto-cuota`; cajón vía `anular-egreso-caja`).

**Pendiente:** una anulación general de pagos **single-forma** vía Caja Mayor/banco (los single-forma no crean `PagoCuotaCppDetalle`, así que su reversa sigue sin handler dedicado — solo los mixtos y el cajón se pueden anular hoy).

## Filtros default en lista

**Lista CPP general** (`get-cuentas-por-pagar`): acepta `excluirContadoCompras: boolean` (default `false` → lista todo).
- Con `true`: `LEFT JOIN compras ... WHERE (cpp.compra_id IS NULL OR compra.credito = true OR cpp.estado = 'ACTIVO')` — oculta **solo** las compras al contado YA pagadas/canceladas (tickets diarios liquidados). Las contado **pendientes** (estado ACTIVO) son deuda real y siguen apareciendo, igual que las a crédito y las CPP sin compra (préstamos, etc.).
- Otros filtros del handler: `estado`, `tipo`, `proveedorId`, `funcionarioId`, `soloPrestamosFuncionario`, `excluirPrestamosFuncionario`, paginación (`page`/`pageSize`).

**Lista compras**: `creditoOptions` con default "Solo contado" (false). Toggle "Todos" o "Solo crédito".

`list-compras` agrega columna `estadoPago` (PAGADO/PARCIAL/PENDIENTE) calculada en handler:
- Sin CPP (legacy contado): PAGADO si FINALIZADO.
- Con CPP: contar cuotas pagadas vs total.

## Panel productos proveedor (UI)

`src/app/pages/compras/create-edit-compra/panel-productos-proveedor/`.

Cuando user elige proveedor en la cabecera de la compra, este panel a la derecha muestra histórico de productos comprados a ese proveedor:
- Tabla paginada con: nombre, ultimoCosto en UB, último-presentacion-nombre.
- Búsqueda debounced por nombre.
- Click → emite `productoFocus` → carga panel histórico (últimas compras del producto).
- Doble-click o "Seleccionar" → emite `productoSelected` → agrega a tabla de detalles con costo sugerido.

## Validaciones clave

- Cantidad ≥ 0.001 (3 decimales).
- Costo unitario ≥ 0 (puede ser 0 para donaciones).
- Producto requerido en cada detalle.
- Presentación opcional (si null, factor=1, cantidadUB = cantidad).
- Proveedor + Moneda requeridos en cabecera.
- En `finalizar-compra`: estado=ABIERTO, tiene detalles, todo válido.
- En `anular-compra`: estado != CANCELADO, si FINALIZADO sin cuotas pagadas.

## Cards CPP/CPC en sidebar de Caja Mayor

`caja-mayor-detalle.component` con sidebar derecha de cards compactos:
- Por cada moneda: card CPP con `{esteMes, mesQueViene, total, vencidas}`.
- Card CPC análogo (sobre `CuentaPorCobrarCuota` con `monto_cobrado`).
- Click en card abre lista CPP/CPC en tab.

Configurable vía `caja-mayor-configuracion`:
- `mostrarCuentasPorPagar` (boolean, default false)
- `mostrarCuentasPorCobrar` (boolean, default false)
- M:N con `FormasPago` y `CuentaBancaria` (qué cards mostrar)

→ Detalles caja mayor: [financiero-caja-mayor.md](financiero-caja-mayor.md).

## Pendientes

- Recepción de mercadería (flag `isRecepcionMercaderia` existe sin flujo).
- Devoluciones a proveedor (parciales).
- Importación CSV/Excel.
- Reportes con exports.
- Alertas stock mínimo al finalizar.
- Tipo de cambio histórico (snapshot).
- Sugerencia de compras desde POS (productos con stock bajo).
- Multi-receta proveedor (primario / alternativo).
- Comparador de precios entre proveedores.
- Workflow de aprobación (compras > X requieren autorización).

→ [workflows/todos-pendientes.md](../workflows/todos-pendientes.md) sección Compras.
