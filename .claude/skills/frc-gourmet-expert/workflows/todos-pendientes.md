# TODOs pendientes del proyecto

Snapshot **2026-05-06**, **auditado 2026-06-08**, **revisado 2026-06-28**, **reauditado integral 2026-07-26** (240 commits desde 2026-06-28) contra el código, **actualizado 2026-12-01** con los PRs de oct–nov. Verificar `git log` y memorias antes de afirmar que algo sigue pendiente.

> 📌 **El orden de ataque está en `## Plan de implementación priorizado (P0→P5)` al final.** Lo de arriba es el catálogo detallado.

## Revisado 2026-12-01 — completado en oct–nov 2026

- [x] Multas y premios (DR) + Funciones y tareas (FT) — PR #313 y #318. → [domains/rrhh-disciplina.md](../domains/rrhh-disciplina.md), [domains/rrhh-funciones-tareas.md](../domains/rrhh-funciones-tareas.md).
- [x] Acreditaciones POS por medio de pago y conciliación — PR #321.
- [x] Fichas de cantina — PR #327.
- [x] Clasificación de ítems de compra (CMV / gasto operativo / reventa) — PR #362.
- [x] Revertir costo promedio al anular compra — PR #363.
- [x] Saldos atómicos y saldos no editables (bancos, clientes, caja mayor) — PR #349, #352, #361, #364.
- [x] Usuario efectivo en handlers, `/api/rpc` fail-closed, rutas públicas como «Sistema / Online» — PR #356, #358, #365.
- [x] Liquidación: descuento de consumos a crédito vencidos y cierre de lo descontado a mano — `8da4a316`.
- [x] Operaciones de datos con simulación: `cancelar-cpc-lote` (#367), `fusionar-clientes` (#368).
- [x] Diseñador de tickets térmicos (13 documentos) — PR #374.

**Abiertos en GitHub al 2026-12-01 (no mergeados):** #370 tienda online (espera piloto cobrando y facturando en la copia de Don Franco), #372 pago con dinelco (falta credencial de producción), #373 tarjeta guardada dinelco (falta prueba en entorno real). Implementaciones pausadas por el propietario desde el 18/11/2026 salvo pedido puntual.

## Reauditado 2026-07-26 — TODOs que YA se completaron

Confirmado contra código en la reauditoría integral. Estos ya NO son pendientes:

- [x] **KDS (Kitchen Display Screen)** — completo: componente compartido desktop (tab) + PWA `/kds` (TV), SSE en web + poll de respaldo, modo TV, bump bar/numpad, detalle por ítem, ABM de pantallas con semáforo/umbrales. Los estados avanzados de `ComandaItem` (EN_PREPARACION/LISTO/ENTREGADO) ahora tienen UI. → [domains/cocina-impresion.md](../domains/cocina-impresion.md).
- [x] **Impresión real de tickets/comandas** — `TicketSpec`/`printTicketSpec` estructurado, auto-impresión al cobrar (`PdvConfig.autoImprimirTicketVenta`), enrutado por sector (M2M `producto_sectores` → `sectores_impresoras`), comanda de cocina mejorada (pizza en grande, remociones destacadas), **ticket de cierre de caja** con auto-impresión. Reimprimir comanda (`forceReprint`) y reimprimir ticket/pagaré (menú de Últimas Ventas).
- [x] **Impresora del sistema + descubrimiento de red** — `connectionType='system'` (RAW por spooler, `@thiagoelg/node-printer` opcional), `list-system-printers`, `scan-network-printers` (mDNS+TCP), `test-printer-connection`. Selector de **columnas** (32/40/42/48) en vez de mm.
- [x] **Combos UI** — component `producto-combo` como tab del editor de producto + handlers CRUD `createCombo`/`comboProducto`. (No hay página top-level pero el ABM es funcional.)
- [x] **UI de Observaciones** — component `producto-observaciones` (tab) hace CRUD del catálogo `Observacion` + vínculo `ProductoObservacion`.
- [x] **Stock UI** — component `producto-stock` (tab) lista movimientos y crea manuales (AJUSTE_POSITIVO/NEGATIVO/DESCARTE/TRANSFERENCIA) vía `create-stock-movimiento`.
- [x] **Imagen en Presentación + Sabor** — `app-file-upload` + `imageUrl` en `sabor-dialog` y `producto-presentaciones-precios` (con fallback al producto).
- [x] **Retiros de Efectivo desde PdV** — tarjeta "Retiro de Caja" en el cajón + integrados en el esperado del cierre.
- [x] **Gastos desde PdV** — entidad `GastoCaja` + `gastos-caja.handler.ts` + `gasto-caja-dialog`.
- [x] **Vales y Compras desde el PdV** — entidad `EgresoCaja` + `pdv-egresos.handler.ts` (permisos `PDV_PAGAR_VALE`/`PDV_PAGAR_COMPRA`/`PDV_ANULAR_EGRESO`).
- [x] **Variaciones en el PdV/PWA (2026-08-18)** — precio `0` en las listas corregido (rango `desde – hasta` vía `variacion-precio.utils.ts`), autoselección del sabor único, y **config por producto** del máximo de sabores combinables y de la estrategia de precio (`Producto.maxVariacionesSimultaneas` / `estrategiaPrecioVariacion`, `null` = global del PdV). Tests: `test:variacion-precios`, `test:variacion-config`. → [domains/recetas-sabores-variaciones.md](../domains/recetas-sabores-variaciones.md).
- [x] **Refactor sabores: cada variación su propia receta** — `create-sabor`/`generarVariacionesParaProducto` crean una `Receta` por variación (ya no compartida). Módulo Gestión de Sabores + `reparar-recetas-compartidas`.
- [x] **Batch de seguridad/correctness 2026-07-15** — ~20 bugs C/M/A cerrados (ver [reference/known-bugs.md](../reference/known-bugs.md)). Incluye permisos en handlers de precio/stock (C-03) y 23 handlers RRHH (M-05).
- [x] **Transferencia bancaria (banco→banco) + UI config Caja Mayor 2026-07-27** — nuevo tipo `TipoOperacionFinanciera.TRANSFERENCIA_BANCARIA` (transferencia interna entre dos cuentas bancarias, posible multi-moneda con cotización; no toca Caja Mayor). Migración `DropCheckTipoOperacionFinanciera` (suelta el CHECK de SQLite). **UI Caja Mayor:** el diálogo de configuración quitó la sección "Formas de pago" (inútil, solo hay EFECTIVO) y agregó **drag & drop** para ordenar las cuentas bancarias (persistido en `CajaMayorConfiguracion.cuentasBancariasOrden`, reflejado en el sidebar desktop + mobile). Tests: `test:transferencia-bancaria`, `test:config-caja-mayor`, `test:operacion-financiera`. → [domains/financiero-caja-mayor.md](../domains/financiero-caja-mayor.md).
- [x] **Permisos de Facturación** — `FACTURACION_VER`/`_EMITIR`/`_ANULAR`/`_TIMBRADO_GESTIONAR`/`_PLANTILLA_GESTIONAR`/`_CONFIGURAR` seedeados en `permissions.handler.ts:109-114` y gateados en `menu-tree.ts` (hojas `facturas`, `timbrados`, `plantillas-factura`, `facturacion-config`).
- [x] **Permisos OCR** — `COMPRAS_IMPORTAR_FACTURA` y `SISTEMA_CONFIGURAR_IA` gateados en `menu-tree.ts:203,520` (hojas `factura-imports`, `ia-config`).

### Pendientes CONFIRMADOS (siguen abiertos tras la reauditoría)

- [ ] **UI de Liquidación Final** — el backend netea deudas pero **no existe pantalla** (`pages/rrhh/liquidaciones-final/` no existe); falta también `anular-liquidacion-final`.
- [ ] **Multimoneda DENTRO del cálculo de liquidación** — `LiquidacionItem`/`LiquidacionFinalItem` sin columna moneda; solo se arregló la capa de resumen. Bug de plata → prioridad.
- [ ] **Promociones UI** — solo entidades; cero componentes/handlers/motor en PdV.
- [ ] **Producción UI genérica** — solo existe `produccion-buffet-dialog` (BUFFET_POR_PESO); falta la pantalla de producción de elaborados.
- [ ] **Ensamblado Pizza UI** (`EnsambladoPizza`/`SaborPizza`/`TamanhoPizza`) — legacy sin UI; evaluar deprecar a favor de `RecetaPresentacion`.
- [ ] **Cancelar Caja** — botón "CANCELAR CAJA" sigue `disabled` ("Próximamente"); `CajaEstado.CANCELADO` existe sin flujo.

## ✅ Feature implementado (rama `claude/pedidos-mesa-qr`, sin mergear): Pedidos en Mesa por QR (MESA_QR autoservicio)

**Registrado 2026-07-26, implementado F1–F5 + F3b la misma sesión.** Extiende el módulo `pedidos-online` (sección/canal, **NO** módulo separado). El cliente se sienta, escanea un QR estático de la mesa, se identifica liviano y pide desde el celular; el pago es **obligatoriamente en la caja física** (sin pasarela online). Diseño y decisiones acordadas con el usuario:

**Modelo de seguridad (3 capas):**
1. **QR estático por mesa** con **token opaco** (UUID aleatorio en `PdvMesa.qrToken`, nunca el número pelado). Lámina imprimible por mesa.
2. **Habilitación del cajero**: la mesa solo acepta pedidos si el cajero la marcó habilitada (`PdvMesa.autoservicioActivo`). Corta el ataque de escanear una foto del QR desde afuera.
3. **WiFi/LAN obligatorio**: el alpha está **expuesto a internet** (`app.frc-gourmet.com`), así que hay que validar **explícitamente** el IP de origen del request contra el rango LAN configurado — solo para el canal `QR_MESA`. Flag `TiendaOnlineConfig.requiereLanMesa` + rango configurable.

**Identificación del cliente:** **nombre obligatorio**, teléfono/OTP **opcional** (modo invitado — requiere permitir `crear-pedido-online` con `customerId` null para el canal `QR_MESA`; el modelo ya soporta `nombreCliente` snapshot + `cuentaCliente` nullable).

**Aprobación:** **automático a cocina** (los ítems caen en la venta abierta de la mesa → el hook `crearComandaItemsSiCorresponde` dispara KDS/impresión solo). **Monitoreo en PdV**: color distinto en el mapa de mesas para indicar "autoatención en curso".

**Estado del terreno** (auditado): el modelo de datos está listo (`PdvMesa`, `Venta.mesa`, `Comanda`, KDS por sector, enums `MESA_QR`/`QR_MESA`, columna `PedidoOnline.mesaId`). **Falta casi todo el cableado.** ⚠️ La **materialización pedido→Venta NO existe para ningún tipo** (ni pickup/delivery) — hay que construirla, es el corazón del feature.

**Plan por fases** (implementado 2026-07 en la rama `claude/pedidos-mesa-qr`, sin mergear aún):
- [x] **F1a — Datos + config:** `PdvMesa.qrToken` + `autoservicioActivo`; `TiendaOnlineConfig.permiteMesa`/`requiereLanMesa`/`rangoLanMesa`. Migración `1785082533104-AddMesaQrAutoservicio`.
- [x] **F1b — QR de mesa + lámina:** `mesa-qr.handler.ts` (`generar-qr-mesa`/`get-qr-mesas`/`set-autoservicio-mesa`) + componente "QR de Mesas" imprimible.
- [x] **F2 — Puente pedido→Venta:** `materializarPedidoOnlineEnVenta` (exportada en `ventas.handler.ts`). Transaccional, hooks KDS post-commit, idempotente. Sirve también a pickup/delivery a futuro.
- [x] **F3 — Backend MESA_QR:** rama en `crear-pedido-online` (invitado, mesa por token, gate + `permiteMesa`), auto-materialización, `mesaId` en la bandeja, `optionalAuth`.
- [x] **F3b — Validación de red LAN:** `ip-lan.util.ts` + `trustProxy` (env `TRUST_PROXY`) + chequeo de IP contra `rangoLanMesa`.
- [x] **F4 — Storefront modo mesa:** `MesaService` + banner + checkout modo mesa (invitado, sin dirección/pago).
- [x] **F5 — PdV monitoreo:** color "autoatención" + toggle de habilitación en `mesa-selection-dialog`.
- [x] **F2b:** mapear observaciones/nota libre del pedido a `VentaItemObservacion` — predefinidas por lookup de texto contra el catálogo `Observacion`; nota libre + no matcheadas vía sentinel `'NOTA DEL CLIENTE'` + `observacionLibre`. (Modificaciones de ingredientes no se capturan online.)
- [x] **Config UI:** toggles `permiteMesa`/`requiereLanMesa` + campo `rangoLanMesa` en *Config Tienda Online* (el WiFi-check se apaga en dev).

Detalles → [../domains/pedidos-online.md](../domains/pedidos-online.md) sección "Canal MESA_QR". Referencia de diseño: sistemas tipo Toast/Lightspeed/Odoo (QR estático + sesión, sin login, direct-to-kitchen).

## Recientemente completado (auditado 2026-06-08)

- [x] **Imagen en Presentación + Sabor** — `app-file-upload` implementado en `producto-presentaciones-precios` y `sabor-dialog`. (Estaba listado como pendiente: era drift.)
- [x] **Handler producto↔sector** (`producto-sectores.handler.ts`: get/set) — backend listo; solo falta la UI de asignación en `gestionar-producto`.
- [x] **Validación de permisos en backend** — sweep `ensurePermission` en ~178 handlers (memoria `project_todo_sweep_handlers_auth`).
- [x] **Caja Mayor Fases 2-4** (Bancos+POS, Compras+CPP/CPC, Cheques+Op.Financieras+Entradas Varias) — la nota vieja "4 fases pendientes" era drift; solo Fase 5 (arqueos+reportes) queda parcial.

## Recientemente completado (2026-05)

- [x] **Sistema unificado de imágenes y adjuntos (release 1)** — branch `feat/files-imagenes-adjuntos`. Cimientos shared (`<app-file-upload>`, `<app-document-viewer>` con PDF inline via `pdfjs-dist`, helper `image-resize.utils.ts` con thumbnails 96/400px usando `@napi-rs/canvas`, helper IPC genérico `files.handler.ts`, util frontend `image-url.util.ts`). Custom protocol `app://` simplificado a un solo handler genérico. Entity polimórfica `Adjunto` declarada (no usada todavía). Aplicado: `Producto.imageUrl` (info-general + thumbnail en `list-productos`), `FuncionarioDocumento` con visor inline. Detalles → [domains/archivos-y-adjuntos.md](../domains/archivos-y-adjuntos.md).
- [x] **Dashboards: padrón unificado + chips rango + bugs (2026-05-07)** — fix B1 SQL `pc.presentacion_id` (productos), fix B2 chart Ventas en 0 Gs (sumar desde `venta_items`), helper compartido `electron/utils/dashboard-rangos.util.ts` con `today/week/month/last-month/3months/6months`, chips de rango + stat chips sincronizados en Ventas/Home/Compras/Caja Mayor. Caja Mayor dashboard ahora lista cajas activas con click → detalle directo (`cajaMayorIdShortcut`). Branch `fix/dashboards-bugs-rangos`.
- [x] **Importación de facturas con OCR + IA** — GPT-4o vision + matching por aliases + revisor en tab + reprocesar/descartar. Detalles → [domains/importacion-facturas-ocr.md](../domains/importacion-facturas-ocr.md).
- [x] **`Producto.iva`** (default 10, valores 0/5/10) y **`Producto.registroCompleto`** (boolean para chip "Parcial"). `Producto.subfamilia` ahora nullable.
- [x] **Backup/Restore + Reset BD + Seed admin** (commit `607a880`).

## Acciones inmediatas

- [ ] **Onboarding task "Agregar una impresora"** — Agregar entry al catálogo `electron/handlers/onboarding-tasks.config.ts` para que la pantalla inicial guíe a configurar al menos una impresora:
  ```ts
  {
    key: 'IMPRESORAS',
    titulo: 'Agregar una impresora',
    descripcion: 'Para imprimir comandas de cocina, tickets de venta y pre-cuentas. Soporta network, USB o LPR (compartida desde otra PC Windows).',
    icono: 'print',
    actionTabKey: 'IMPRESORAS',  // verificar que el TabsService tenga ese key, o usar dialog directo
    detect: async (ds) => ({ count: await ds.getRepository(Printer).count({ where: { activo: true } }) }),
  }
  ```
  Idealmente complementado con segunda tarea opcional "Configurar sectores de impresión" (M2M `sectores_impresoras`) y tercera "Asignar sector a productos" (M2M `producto_sectores`), pero esas dependen de la primera. Ver patrón en `MAQUINAS_POS` / `CUENTAS_BANCARIAS` del mismo archivo.
- [ ] **Wizard guiado de configuración LPR (Impresora compartida Windows)** — En `printer-settings.component`, cuando el usuario elige `connectionType=lpr`, abrir un dialog modal con instrucciones paso a paso para configurar la PC Windows servidor:
  1. Activar feature "Servidor LPD" en *Características de Windows*.
  2. Instalar impresora con driver **Generic / Text Only**.
  3. Compartir con un *Share name* sin espacios.
  4. Firewall: regla entrante TCP 515 en perfiles privada y pública.
  5. ⚠️ **Agregar ACE `ANONYMOUS LOGON`** con permiso "Imprimir" en *Seguridad* de la impresora. **Sin esto LPDSVC rechaza con código 1 cualquier conexión remota** aunque acepte loopback local (perdimos 30 min de debug por esto, ver [[feedback-windows-lpd-anonymous-logon]]).
  6. Anotar la IP de esa PC y el share name → formato address en la app: `IP/ShareName`.

  Incluir botón **"Probar conexión"** que dispare un handshake LPR (`\x02<queue>\n` → leer 1 byte) antes de guardar. Mapeo de errores legibles:
  - `código 1 (\x01)` → "El servidor LPD rechazó la cola. Verificá que la impresora esté compartida con ese nombre y que `ANONYMOUS LOGON` tenga permiso de imprimir (paso 5)".
  - `timeout / connection refused` → "No se puede conectar al puerto 515. Verificá firewall y que el servicio LPD esté corriendo (paso 1+4)".
  - `ACK 0x00` → "Cola accesible, podés guardar".
- [ ] **Adjuntos polimórficos release 2 — solo falta UI** (auditado 2026-06-08). El **backend ya está**: handler genérico `adjuntos.handler.ts` (`get-adjuntos`/`create-adjunto`/`delete-adjunto`) + permisos para ~18 tipos (`documentos-permissions.config.ts`: GASTO, CPP, CPP_CUOTA, CPC, CPC_CUOTA, CHEQUE, RETIRO_CAJA, ENTRADA_VARIA, OPERACION_FINANCIERA, MOVIMIENTO_BANCARIO, ACREDITACION_POS, COMPRA, VENTA, VALE, PRESTAMO_FUNCIONARIO, LIQUIDACION_SUELDO, LIQUIDACION_FINAL, ASISTENCIA). El componente `<app-adjuntos-list>` está cableado **solo a GASTO**. **Falta:** sumar `<app-adjuntos-list entidadTipo="...">` al resto de los dialogs/detalles.
- [ ] **Imagen en `create-edit-sabor-dialog` (Gestión de Sabores)** — `sabor-dialog` (dentro de `gestionar-producto`) ya tiene `<app-file-upload>`/`imageUrl`, pero `create-edit-sabor-dialog` (`pages/gestion-sabores/dialogs/`) es un diálogo distinto y **no** tiene subida de imagen.
- [ ] **Migrar `create-edit-persona` a `<app-file-upload>`** — actualmente usa `<input type=file>` artesanal con `save-profile-image` legacy. Reemplazar por shared `<app-file-upload carpeta="profile-images">` mantiene los mismos URLs `app://profile-images/<file>` sin migración de datos. Beneficia: thumbnails automáticos, preview consistente.
- [ ] **Migrar `PdvCategoriaItem.imagen` (base64 → app://)** — hoy guarda base64 directo en BD (anti-patrón). Crear job de migración que: lee cada `imagen` que empieza con `data:image/...`, llama `save-file` con carpeta='producto-images' o nueva 'pdv-images', actualiza la columna con la URL devuelta, y opcionalmente elimina el data URL viejo (o deja la columna apuntando al archivo). Patrón: tab de "Mantenimiento BD" con botón "Migrar imágenes legacy".
- [ ] **Backup/restore extender a carpetas userData** — el backup actual cubre solo la BD. Sumar `userData/{profile-images,producto-images,funcionario-documentos,factura-imports,adjuntos}` al ZIP de backup. Restore correspondiente.
- [ ] Limpiar `.js` y `.js.map` del repo (deberían estar en `.gitignore`).
- [x] Eliminar entidad `RecetaAdicional` legacy (verificado 2026-06-28: ya no existe el `.entity.ts` ni referencias; solo queda `RecetaAdicionalVinculacion`).
- [ ] **Inferidor de presentación** (regex en `producto-inference.util.ts`) no detecta unidad cuando la descripción no incluye número/unidad explícita (ej "MANDIOCA" sin tamaño). Mejora futura: que el OCR sugiera unidad y cantidad por separado en el JSON.

## Refactor técnico

- [ ] **Unificar los botones de ventana en Linux cuando se actualice Electron.** Desde 2026-08-27 los botones de min/max/cerrar los dibuja el SO (overlay en Windows, semáforos en macOS); Linux sigue siendo la excepción porque Electron 24 no soporta Window Controls Overlay ahí, y arrastra el único código de botones custom que queda (`.window-controls` en `app.component.html` + la barra propia de la pantalla de login). Al subir a un Electron con WCO en Linux, pasar Linux a `controlsMode: 'native'` en `resolveControlsMode()` y borrar ese camino. Ver [architecture/electron-bootstrap.md](../architecture/electron-bootstrap.md).

- [ ] **Modo headless para el servidor (`--headless` en `main.ts`)**. Hoy el Fastify server vive dentro del proceso Electron (los handlers se registran con `ipcMain`), y `app.on('ready')` llama a `createWindow()` incondicionalmente. No hay forma de levantar sólo el server: para probar la web `/admin` en un navegador, o para correr un nodo `mode=server` en una máquina sin monitor, igual se abre una ventana ociosa. Un flag que saltee `createWindow()` cuando `mode === 'server'` es chico y desbloquea las dos cosas. Detectado el 2026-08-19 probando dashboards en Chrome.

- [x] **`--prefer-ts-exts` en el resto de los `npm run test:*`** — RESUELTO (verificado 2026-09-01: los 53 scripts que invocan `ts-node` lo tienen). El pitfall que lo motiva sigue vigente y documentado en `conventions/pitfalls-typeorm-electron.md`: sin el flag, ts-node resuelve el `.js` compilado antes que el `.ts` y el test corre la versión del último commit en vez del working tree.

- [ ] **Barrido periódico de consistencia del corpus documental.** Hay una clase de doc-rot que **ningún auditor de un PR puede detectar**, porque la información que invalida la afirmación vieja está en un commit ajeno: un PR marcado "abierto" que se mergeó hace semanas, un TODO que otra rama resolvió, un número de regla que se corrió al insertar otra, una instrucción repetida en cuatro lugares y actualizada en uno. El barrido de 2026-09-01 encontró cinco de éstas de una sentada. Debería correr por cadencia (mensual, o cada 15–20 PRs a `develop`), no por PR: grepear afirmaciones repetidas y cruzarlas entre sí, verificar los checkboxes de este archivo contra el código, cruzar los PR/issues citados en `SKILL.md` §4 contra `git log`, y chequear la numeración cruzada de las reglas duras. Salida: ítems de backlog o un PR de `docs`.

- [ ] **El CI no corre ninguna suite `test:*`.** `.github/workflows/ci.yml` corre `tsc --noEmit`, `ng lint`, el build de producción y el job de migraciones contra Postgres — pero **ninguno de los 53 tests de dominio**. La batería del paso 9 del ciclo es enteramente manual: si alguien la saltea, nada lo detecta. Con `npm run test:all` ya existiendo, agregar un job que lo corra es barato. Ojo con el tiempo total y con las dos suites que se autosaltean sin Postgres (`test:locks-pg`, `test:pg-backup`).

- [ ] **Cobertura de Postgres en los tests de dominio.** Los 53 scripts corren sólo contra SQLite. El riesgo de `decimal`/`numeric` que llega como **string** (no hay `pg.types.setTypeParser(1700)` en el repo) está documentado en varios encabezados pero no lo cubre ningún test — se han arreglado bugs de ese tipo *después* de llegar a producción. `scripts/test-resumen-caja-numeros.ts` tiene un `comoPostgres()` que stringifica decimales vía Proxy, pero sólo envuelve `getRepository().find/findOne`, no `dbQuery()`. Extenderlo a `dbQuery` habilitaría cubrir los helpers que usan SQL crudo.


- [ ] **Sweep `appCurrencyInput` global**. Directiva nueva en `src/app/shared/directives/currency-input.directive.ts` formatea inputs monetarios con separador locale-aware (PYG sin decimales, USD/BRL con coma decimal). Aplicada SOLO en `compras/create-edit-compra/` (costoUnitario + subtotal). Falta escanear y aplicar al resto del proyecto. Patrón:
  ```html
  <input matInput type="text" inputmode="decimal"
         formControlName="campo" appCurrencyInput [decimals]="decimalesMoneda" />
  ```
  Donde `decimalesMoneda` es propiedad reactiva en el componente, recalculada cuando cambia `monedaId` (ver `recalcDecimalesMoneda()` en create-edit-compra). **No usar getter** (regla del proyecto). Buscar candidatos:
  ```bash
  grep -rn 'type="number".*min="0".*step' src/app
  grep -rn "monto\|importe\|costo\|precio\|saldo\|total" src/app/pages --include="*.html"
  ```
  Lugares prioritarios (alto impacto):
  - **PdV cobrar venta** (`cobrar-venta-dialog`): inputs de monto pagado por forma.
  - **Caja Mayor**: registrar gasto, retiro, entrada varia, operacion financiera (montos).
  - **CPP / CPC**: pagar cuotas (montos a pagar).
  - **Bancos**: movimientos bancarios, acreditaciones POS.
  - **RRHH**: vales (monto), liquidaciones (montos), prestamos.
  - **Productos**: precios de venta/costo en `gestionar-producto`.
  - **Conteos**: `conteo-detalle` (cantidades de billetes ya manejan locale propio, revisar).
  
  Para precios de venta donde la moneda es la del precio (no la del form), pasar `[decimals]="precio.moneda?.decimales || 0"`.
  
  El locale `es-PY` esta registrado globalmente en `main.ts` (DecimalPipe usa `'es-PY'` por default via `LOCALE_ID`). Para mostrar valores read-only, pipe ya formatea: `{{ valor | number:(dec === 0 ? '1.0-0' : '1.2-2') }}`. (`project_todo_currency_input_global`)

- [ ] **Migrar `ngModel` → Reactive Forms** en todo el proyecto. `grep -rn "ngModel" src/app/`. Priorizar los que están dentro de un `[formGroup]` (rompen con `NG01350`). Patrón ya aplicado en `compras/create-edit-compra/`. (`project_todo_ngmodel_to_reactive`)

- [ ] **Sweep de fechas timezone-safe**. `grep -rn "new Date(data\." electron/handlers/` y reemplazar por `parseLocalDate(s)` (helper ya existe en `compras.handler.ts` — moverlo a `electron/utils/date.utils.ts`). Handlers afectados (columnas `date` sin hora):
  - gastos, retiros-caja, caja-mayor, entradas-varias
  - operaciones-financieras, cheques
  - cuentas-por-pagar, cuentas-por-cobrar
  - vales, liquidaciones, prestamos
  - feriados, asistencias, comisiones
  - vacaciones (`fechaCorte`, `fechaDesde/fechaHasta`)
  
  (`project_todo_fechas_local_timezone`)

- [ ] **Componente reutilizable `<app-table-toolbar>`** (header con título + acciones tipo refresh/filtros/export). Pattern provisional: botón refresh manual con `.spinning` class — implementado solo en `caja-mayor-detalle`. (`project_todo_table_toolbar`)

- [ ] **Autocomplete en selects largos**: convertir `mat-select` a `mat-autocomplete` con búsqueda incremental cuando puede haber 20+ items. Casos identificados:
  - Selector de Persona en `create-edit-funcionario-dialog`
  - Selector de Cliente en cobros / CPC
  - Selector de Producto en reglas de comisión
  - Selector de Funcionario en vales / préstamos / asistencias
  
  (`project_todo_autocompletes`)

- [ ] **Migrar componentes legacy a standalone**:
  - `MonedasModule` → standalone
  - `GestionRecetasModule` → standalone
  - `GestionarProductoComponent` y sub-componentes (declarados en AppModule actualmente)

- [ ] **Unificar política de delete**: hoy mixto (soft delete con `activo=false` en algunos, hard delete con checks en otros). Definir criterio: idealmente soft delete universal con `eliminado_en` timestamp.

## Producto / Recetas

- [ ] **Imágenes de producto**: reactivar handler comentado en `images.handler.ts:31-121`. `ProductoImage` entity fue eliminada — usar columna `imageUrl` en `Producto`.
- [ ] **Promociones UI**: entities `Promocion` + `PromocionPresentacion` existen. 4 tipos (DESCUENTO_PORCENTAJE, DESCUENTO_MONTO, PRODUCTO_GRATIS, COMBO_ESPECIAL). Sin UI ni motor de aplicación en PdV.
- [ ] **Producción UI**: entities `Produccion` + `ProduccionIngrediente` existen, sin UI. Necesita: registrar producción de elaborado → genera `StockMovimiento.PRODUCCION_SALIDA` (ingredientes) + `PRODUCCION_ENTRADA` (producto terminado).
- [ ] **Ensamblado Pizza UI**: `EnsambladoPizza` + `EnsambladoPizzaSabor` + `TamanhoPizza` + `SaborPizza` existen pero sin UI (es legacy del modelo viejo, evaluar deprecar a favor del refactor con `RecetaPresentacion`).

## Ventas / PdV

- [ ] **Reservas UI completa**: entity `Reserva` existe, falta UI para crear/gestionar reservas, calendario, notificaciones de reservas próximas.
- [ ] **Categorías click → agregar al carrito**: items de categoría se muestran pero no agregan productos al carrito.
- [ ] **Retirar el árbol viejo de categorías del PdV**: `PdvGrupoCategoria` → `PdvCategoria` → `PdvCategoriaItem` → `PdvItemProducto` quedó reemplazado por los **atajos** (`PdvAtajoGrupo`/`PdvAtajoItem`/`PdvAtajoItemProducto`). Sigue con entidades, handlers y una FK en `PdvConfig`. Baja con estrategia de 2 versiones (no hay `DROP` directo).
- [x] ~~**UI Precios de Delivery**~~: ya existe (`ListPreciosDeliveryComponent`, Ventas → Configuración → Precios de Delivery). Ítem obsoleto, cerrado al hacer F7 (2026-11).
- [ ] **UI Configuración PdV**: dialogo para editar umbrales y parámetros de `PdvConfig` (parcialmente hecho via `pdv-config-dialog`, falta refinamiento).
- [ ] **Cancelar Caja**: cancela caja con ventas, cobros y movimientos de stock. UI parcial.
- [ ] **Bug findPrecioCosto()**: retorna 0 hardcodeado en vez de buscar el precio de costo real.
- [ ] **`DividirCuentaDialog` quedó de facto reemplazado por el cobro parcial por ítems** (que sí persiste quién pagó qué; el diálogo viejo es informativo). Decidir si se quita o se reusa como atajo de selección de ítems.
- [ ] **`anularCobroParcial` no tiene llamador en el frontend** — el handler existe y es transaccional, pero desde la UI no hay forma de anular una ronda. Ver `domains/ventas-pdv.md`.
- [ ] **Fichas de cantina — fase 2** (la fase 1, emisión en la venta directa, está hecha; ver `domains/ventas-pdv.md` §Fichas de cantina):
  - [ ] **Canje por escaneo en la barra**: QR en la ficha + pantalla de canje que la marca usada. Es lo único que detecta una ficha fotocopiada o reimpresa de más.
  - [ ] **Auditoría de reimpresiones**: hoy sólo hay un contador (`ventas.fichas_reimpresiones`); falta quién, cuándo y motivo, y quizás PIN de gerente a partir de la 2ª.
  - [ ] **Impresora dedicada de fichas por caja** (`Dispositivo.printerFicha`).
  - [ ] **Fichas en mesas** (flag aparte).
  - [ ] **Entidad Evento** con reportes por evento (hoy el evento es un texto en `PdvConfig`).
  - [ ] **UI de fichas en la PWA mobile** (el backend ya aplica; falta reimprimir desde mobile).
- [ ] **Comprobante por ronda de cobro parcial**: fuera del alcance original, pero el modelo ya lo habilita (`PagoDetalle.cobroParcialId` identifica la plata de cada ronda).

## Compras

- [ ] **C-5 Testing E2E** completo: crear borrador → editar → finalizar contado → verificar stock+costo+caja+ProveedorProducto. Después crédito → 6 cuotas → pagar 1 → anular sin/con cuotas pagadas.
- [ ] **Recepción de mercadería**: flag `isRecepcionMercaderia` existe en BD pero sin flujo. Diferenciar OC vs recepción física.
- [ ] **Devoluciones a proveedor** (parciales): no implementado.
- [ ] **Importación de compras desde CSV/Excel**.
- [ ] **Reportes de compras** por categoría/proveedor/producto con exports PDF/Excel.
- [ ] **Alertas stock mínimo** al finalizar compra (chequea contra `producto.stockMinimo`).
- [ ] **Tipo de cambio histórico** para compras en otra moneda (snapshot al finalizar).
- [ ] **Sugerencia de compras** desde POS (productos con stock bajo).
- [ ] **CPP detalle**: link inverso a Compra origen en `cuenta-por-pagar-detalle.component`.
- [ ] **Tab de Productos en `proveedor-detalle`**: mostrar `ProveedorProducto` con último costo y fecha (entidad ya tiene los campos, solo falta UI).
- [ ] **Anular compra con motivo**: dialog adecuado en lugar de `window.prompt` actual.

## RRHH

- [ ] **Crear Persona inline** en `create-edit-funcionario-dialog`: botón "+" junto al select de Persona que abra `CreateEditPersonaComponent` como dialog. Auto-seleccionar al guardar.
- [ ] **Quitar campo "usuario login"** del alta inicial de funcionario. Permitir vincular usuario después desde `funcionario-detalle`.
- [ ] **Reemplazar `cuentaBancariaPropia` (boolean) por `formaCobroSalario` enum** (EFECTIVO | TRANSFERENCIA), meramente informativo.
- [ ] **Visor universal de documentos**: dialog que soporte imágenes (jpg/png/webp), PDF, Word (docx), Excel (xlsx), texto plano. Antes de implementar, buscar deps ya instaladas (`pdfmake` solo genera, no visualiza; revisar `mammoth.js` para docx, `pdf.js` para PDF). Reusar para `FuncionarioDocumento`, comprobantes de Vale/Liquidación/CPP/CPC. Componente shared bajo `src/app/shared/components/visor-documento-dialog/`.
- [ ] **`marcar-asistencia-masiva-dialog` layout roto**: grid actual desborda. Rediseñar layout responsive. Columna Turno se sale del área visible.
- [ ] **Dialog de "Marcar asistencia individual"** en `list-asistencias`: actualmente solo flujo masivo. Agregar botón "Nueva asistencia" con: funcionario (autocomplete), fecha, estado, turno (auto-cargar turno vigente), hora entrada/salida, observación.
- [ ] **Integrar emisión de Vale en dialog Egresos de Caja Mayor**: opción "Vale a funcionario" en `registrar-egreso-dialog`. Reusar handlers `crear-vale` + `confirmar-vale`.
- [ ] **Tasa de interés en préstamo a funcionario**: dialog `crear-prestamo-funcionario-dialog` debe permitir `tasaInteresPorcentaje` (default 0). Calcular monto_total con interés simple (preferido) o compuesto. Extender `CuentaPorPagar` con `tasaInteres` decimal nullable y `tipoCalculoInteres` enum.
- [ ] **Cobrar cuota préstamo func. desde dialog Egresos** (acceso rápido).
- [x] ~~Cobro de CPC desde el diálogo de Ingresos~~ — hecho 2026-08: la tarjeta *Cobrar a Cliente* abre el wizard consolidado (`concepto = COBRO_CLIENTE`), multi-cuota, multi-moneda y con descuento.
- [ ] **Ofrecer el cobro multi-cuota desde `cuenta-por-cobrar-detalle` y `cliente-detalle`** con `origenIdsPreseleccionados` (el wizard ya soporta ese dato). Hoy esas dos pantallas siguen cobrando de a una cuota por `cobrar-cuota-dialog`, que es donde un cajero parado en la ficha del cliente naturalmente intenta cobrarle todo junto.
- [ ] **Lock pesimista en `cobrar-cpc-cuota`** (el camino viejo, que usa la PWA). El cobro consolidado sí lockea cuota → CPC → cliente; el viejo no. Desde #349 el `saldoActual` del cliente ya no se pisa (ajuste atómico); lo que queda expuesto es el estado de cuota/CPC.

## Comisiones

- [ ] (depende del usuario; el motor está implementado, falta validar con datos reales)

## Financiero

- [ ] **UI de TipoPrecio**: componentes eliminados. Sin forma de gestionar tipos de precio desde la UI.
- [ ] **Verificar conversión de moneda y configuración monetaria**: `ConversionMoneda` y `ConfiguracionMonetaria` (en módulo productos por razones legacy) — flujo end-to-end.

## Seguridad (alta prioridad para producción)

- [x] **Hash de contraseñas con bcrypt** (HECHO, verificado 2026-06-28): `electron/utils/password.utils.ts` (`hashPassword`/`verifyPassword` con `bcryptjs`, 10 rounds) + migración one-shot `migrate-passwords.ts` que hashea los plaintext legacy al arranque. `verifyPassword` solo cae a comparación plaintext como fallback si el valor aún no fue hasheado.
- [x] **JWT secret fuera del código** (HECHO, verificado 2026-06-28): `electron/utils/jwt-secret.utils.ts` (`getJwtSecret`) lee el secret de keytar (fallback a archivo local en userData) y lo genera si no existe. Ya NO está hardcodeado.
- [x] **Validación de permisos en backend** (HECHO, auditado 2026-06-08): sweep `ensurePermission` en ~178 handlers IPC (memoria `project_todo_sweep_handlers_auth`).
- [ ] **Portar el modelo de 3 colores de mesas a la PWA mobile.** El desktop distingue verde (vacía) / amarillo (sólo comandas) / naranja (cuenta de mesa); `projects/mobile/.../mesas-list.page.ts` sigue con un modelo binario ocupada/libre. La derivación es server-side así que no está roto, pero la PWA no muestra la distinción que le importa al cajero. → [domains/ventas-pdv.md](../domains/ventas-pdv.md).

- [ ] **`musica-salon.service.ts` lee `pdv_mesas.estado` crudo.** Funciona porque el cache ahora se mantiene al día, pero es el único consumidor que no pasa por las consultas que derivan. Si algún día se limpia la columna, este se rompe en silencio (la música elige tempo por mesas ocupadas).

- [ ] 🔴 **Escaneo completo de roles y permisos, y granularización.** Pedido explícito de Gabriel (2026-08-21) tras encontrar, en una sola sesión, ocho operaciones cotidianas bloqueadas para el rol que las hace. El barrido de 2026-07 se preguntó *"¿este handler tiene guard?"*; falta la otra pregunta: *"¿el rol que hace esta operación tiene el permiso que el handler pide?"*.

  **El patrón que hay que buscar es el permiso equivocado por proximidad**: se eligió el que estaba a mano en el archivo, no el que describe la operación (cobrar una venta pedía `COMPRAS_GESTIONAR`; ver Caja Mayor en la PWA pedía el permiso de la caja del turno). Ninguno se nota probando como admin.

  Dos pasadas:
  1. **Inventario mecánico** — un script que cruce cada `ipcMain.handle` con el permiso que exige (o si no exige ninguno), cada `*appHasPermission` del desktop y cada `permiso`/`permisos` de la PWA, contra `SEED_PERMISOS` y los roles plantilla. Saca sin criterio humano: handlers que mutan sin guard, permisos huérfanos (como estaba `FINANCIERO_CAJA_AJUSTAR`), gates de frontend que piden un permiso distinto al del backend, y códigos que no existen en el catálogo.
  2. **Matriz por perfil, ejecutada** — extender `scripts/test-roles-pdv-e2e.ts` de las ~30 operaciones de hoy a compras, RRHH, caja mayor, facturación, música y reportes. Queda como test de regresión, no como informe que envejece.

  **Granularizar**: `VENTAS_PDV` es enorme — atender mesas, transferir cuentas, cancelar ítems, aplicar descuentos y concluir ventas van todos juntos. Un mozo hoy puede cancelar ítems ya cargados sin que eso esté separado de tomar el pedido. Ídem `updateVenta`, que sigue dejando a un mozo marcar una venta CONCLUIDA (ver [architecture/auth-permissions.md](../architecture/auth-permissions.md)).

  ⚠️ **Diseñar la migración de roles, no improvisarla**: `seedRolesPlantilla` sólo **agrega** permisos, nunca quita. Partir `VENTAS_PDV` en varios deja a los roles existentes — y sobre todo a los **roles custom** creados a mano — con el permiso viejo hasta que alguien los revise a mano.

- [ ] 🟠 **Recortar la `Persona` en las ~20 lecturas que todavía hidratan `createdBy`.** Resto del PR `fix/usuario-password-select` (2026-09-28), que cerró la fuga del **hash** en todo el sistema (`Usuario.password` es `select: false`) y recortó los datos personales en los **11 canales del dominio caja**. Lo que queda no publica contraseñas, pero sí **documento, teléfono, email y dirección** de quien cargó cada registro, sobre canales que `/api/rpc` sirve default-allow.

  Los seis archivos con `createdBy.persona`, verificados el 2026-09-28: `caja-mayor.handler.ts:1149, 1198, 2061, 2090, 2336, 2373`; `banking.handler.ts:744, 773`; `dashboard-financiero.handler.ts:71`; `dashboard-ventas.handler.ts:332`; `vales.handler.ts:52`; `ventas.handler.ts:1619, 1644` (`getVenta`/`getVentaItems`). Más otras ~15 que hidratan el `Usuario` sin su persona (`financiero.handler.ts:352` y `:362`, etc.).

  Se reproduce con `rg -n "createdBy\.persona" electron/` y `rg -n "'createdBy'" electron/handlers electron/utils`. La herramienta ya existe: `selectUsuarioPublico` en `electron/utils/select-usuario-publico.util.ts`. Antes de recortar cada canal hay que grepear qué consume el frontend de esa respuesta — en el PR de caja hubo que **conservar `cliente.persona.direccion`** en `delivery-listar-pdv` porque `convertir-modo-delivery-dialog` la usa de fallback. Al terminar, extender `scripts/test-sin-fuga-datos-e2e.ts` con los canales nuevos. → [reference/known-bugs.md](../reference/known-bugs.md).
- [ ] **Idle timeout server-side**: hoy solo `last_activity_time` se actualiza, sin auto-logout.
- [ ] **Refresh tokens** + invalidación.
- [ ] **Recuperación de contraseña**.
- [ ] **Bloqueo por intentos fallidos**.
- [ ] **MFA / 2FA**.
- [ ] **Backup automático de BD + carpetas userData/funcionario-documentos/**: tab "Backup completo" futuro.

## Reportes y exports

- [x] **Reportes de cierre de mes (Ventas + Finanzas)** — hub interactivo con período comparativo, modo presentación, export PDF y envío por WhatsApp (2026-07). → [domains/reportes.md](../domains/reportes.md). Pendiente: portar a **modo client** (los 3 métodos HTTP lanzan "no implementado"); export a **Excel**; superficie del ranking de **meseros** (calculado pero no mostrado).
- [ ] **Reportes de Compras** (ya listados arriba).
- [ ] **Reportes RRHH** ya tiene base (Fase 8) — auditar coverage de cada reporte.
- [ ] **Dashboard de Ventas estadísticas** con datos reales (actualmente placeholder).

## Testing

- [ ] **Test E2E completo**: flujo Producto → Receta → Variaciones → PDV → Venta → Stock.
- [ ] **Test integridad**: cascadas de eliminación, referencias circulares.
- [ ] **Test multi-moneda**: precios, costos, conversiones, pagos.
- [ ] **Test impresión**: tickets, comandas.
- [ ] **Performance**: paginación en todas las listas, carga lazy de relaciones.


## Fechas y períodos — abierto tras el PR de jornada comercial (2026-08-24)

- [ ] **Barrer los `ds.query()` directos con fechas.** `dbQuery` normaliza el
      límite ISO-Z al formato de SQLite, pero **sólo cubre sus propios call
      sites**. Cualquier consulta de fechas escrita con `dataSource.query()`
      pelado sigue expuesta al bug de comparación de texto (una fila creada hoy
      cae fuera del rango "hoy", sin error). Vale un `grep` de `ds.query(` con
      `created_at`/`fecha` y migrarlos, o mover la normalización más abajo.
- [ ] **La ventana `anterior` no-mensual suma milisegundos.**
      `reportes-periodo.util.ts`, rama `else` de `comparar` (`today`/`week`/
      `quarter`/`custom`): resta `hasta - desde` en ms para conseguir "una
      ventana de igual longitud". Es intencional y hoy inofensivo — Paraguay no
      tiene horario de verano — pero es la única excepción al principio que el
      propio archivo documenta. Si alguna vez opera en un país con DST, revisar.
- [ ] **Persistir los filtros del resumen entre visitas.** Hoy se pierden al
      salir de la pantalla. Se dejó afuera del PR porque **no hay precedente en
      el proyecto**: ninguna otra lista persiste sus filtros, y hacerlo en una
      sola crea una inconsistencia. Si se hace, hacerlo para todas.
- [ ] **El rótulo del período usa la zona del navegador.** `filtroAplicado` viaja
      como ISO absoluto y el front lo formatea con `getHours()` local. Backend y
      dispositivos del local comparten zona, así que coincide; un dispositivo con
      la zona mal configurada mostraría el corte corrido. Sólo importa si alguna
      vez se accede desde otra zona horaria.

---
---

## Plan de implementación priorizado (P0→P5)

Reorganizado **2026-06-08** tras auditar el código (espejo de la memoria `project_roadmap_prioritizado`). Orden por urgencia × impacto × esfuerzo. Es una propuesta; el negocio puede reordenar. Ataca de arriba hacia abajo.

### P0 — Gating de producción (seguridad) 🔴
- ✅ **Hash de contraseñas (bcrypt)** — HECHO (verificado 2026-06-28, `password.utils.ts`).
- ✅ **JWT secret fuera del código** — HECHO (verificado 2026-06-28, `jwt-secret.utils.ts`, en keytar).
- ✅ **Validación de permisos backend** — HECHO.
- Restante (2º orden): idle timeout server-side, bloqueo por intentos fallidos, refresh tokens (existe `RefreshToken` entity + `password-recovery.handler.ts`; auditar cobertura real).

### P1 — Correctness / riesgo de datos
- **Sweep fechas timezone-safe** (`parseLocalDate`) en handlers con columnas `date` — parcial, completar los restantes.
- **Anular compra con dialog** en vez de `window.prompt` (`compra-detalle.component`).

### P2 — Quick wins con backend ya listo (alto valor / bajo esfuerzo)
- **Botón Reimprimir comanda** (handler `print-comanda` ya soporta `forceReprint`; falta solo la UI).
- **Auto-impresión al cobrar venta** (campo `autoImprimirTicketVenta` ya existe; falta el `imprimirTicket` post-cobro).
- **Printer Settings UI**: traducir a español + acciones con mat-menu.
- **UI producto→sectores** (handler listo; desbloquea pizza mitad-y-mitad cocina+bar).
- **Onboarding task "Agregar impresora"** + **wizard de configuración LPR** (ver detalle arriba en "Acciones inmediatas").

### P3 — Sweeps de calidad / consistencia
- **Forma de pago EFECTIVO por fuente**: 5 diálogos de Caja Mayor
  (`create-edit-gasto`, `create-edit-entrada-varia`, `pagar-cuota` de CPP,
  `edit-movimiento`, `create-retiro-caja`) filtran el select con un
  `.includes('EFECTIVO')` inline. Cumplen la regla pero ignoran `activo` /
  `movimentaCaja` y pueden quedar vacíos. Pasar a `formasPagoEfectivoDeCaja()` de
  `shared/utils/forma-pago-efectivo.util.ts`, que es la fuente única
  desktop + PWA. Ver `domains/financiero-caja-mayor.md`.
- **Preselecciones** en dialogs (única opción / principal / última-usada).
- Sweep **`appCurrencyInput`** global (inputs monetarios locale-aware).
- **ngModel → Reactive Forms** (~35 archivos).
- Rollout **`<app-table-toolbar>`** (3/~16 migrados).
- **Adjuntos UI por entidad** (backend genérico + permisos listos; UI solo en GASTO).

### P4 — Completar features con base existente
- **UI de Liquidación Final (egreso)**: el backend existe y ahora **netea deudas** del funcionario (vales + préstamos + consumo a crédito CPC, prioridad vales→préstamo→crédito, neto topado en 0, residual queda a cobrar — ver `liquidacion-final.handler.ts` `generar`/`pagar` + entidad con `totalHaberes/Descuentos/Neto` y `tipo`/`referencia_*` en items). **Falta la pantalla**: ningún componente invoca `generar/aprobar/pagar-liquidacion-final`. Al construirla mostrar haberes, descuentos neteados y neto; disparar desde el egreso del funcionario. Falta también `anular-liquidacion-final` (no existe).
- **Multimoneda en el cálculo de liquidación (sueldo/final)**: `LiquidacionItem`/`LiquidacionFinalItem` no guardan moneda → se netea/suma monedas distintas como iguales. La capa de resumen ya convierte a PYG (PR #198, `electron/utils/moneda.utils.ts`), pero el cálculo interno no. Requiere migración (moneda + cotización en items) + decisión: convertir con cotización vs bloquear/avisar. Ver [reference/known-bugs.md](../reference/known-bugs.md).
- **Impresoras: validar en Windows real** la conexión `system` (spooler RAW por nombre) y el descubrimiento mDNS — solo se verificó compilación (CI Linux no puede probarlo). El módulo nativo `@thiagoelg/node-printer` es `optionalDependency` (se compila en el release Windows). Wizard LPR guiado sigue pendiente para impresora compartida en otra PC.
- **Caja Mayor Fase 5**: arqueos/cortes formales + reportes imprimibles.
- UI de **Promociones** (sin UI ni motor) y **Producción genérica** (solo existe el dialog buffet). *Combos ya tiene UI (tab del editor).*
- **Reportes** Ventas/Compras con exports PDF/Excel.
- **Compras secundarias**: recepción de mercadería, devoluciones, tab Productos en proveedor-detalle, link CPP→Compra en detalle, C-5 testing E2E.
- **Visor universal de documentos** (UX RRHH).

### P5 — Features grandes / nuevas
- **Pago mixto** reutilizable (efectivo+banco, N líneas).
- **Clientes F3/F4**: loyalty/puntos, direcciones múltiples, cumpleaños, import CSV, reportes avanzados.
- **Propina digital**: al cobrar, ofrecer 10/15/20% y registrarla como línea de pago tipo PROPINA.
- **Cupones de descuento / promo tickets**: código único, validación al cobrar, vinculados a campañas.
- **Tótem de autoatención**: pantalla táctil donde el cliente pide sin mozo. (El QR en mesa ya existe: es el canal MESA_QR.)
- **Agendamiento de pedidos**: pedido con hora programada de lanzamiento a cocina — eventos, pedidos anticipados, delivery programado.
- **App web del repartidor**: hoy el reparto se sigue desde el diálogo de delivery del PdV; el repartidor no tiene pantalla propia con dirección, teléfono, ítems y monto, ni hay seguimiento en vivo.
- **`AuditLog`**: entidad + log de acciones críticas. No existe; hoy la trazabilidad es `createdBy`/`updatedBy` de `BaseModel` y los movimientos de caja.
- ~~**KDS** + impresión ESC/POS avanzada~~ — ✅ **HECHO** (KDS completo + impresión real). Ver sección "Reauditado 2026-07-26".
- **Reservas** UI completa.
- **Pedidos Online / Storefront**: en operación desde 2026-08 (PICKUP + DELIVERY materializan en `Venta`, zonas por polígono resueltas server-side). F4: tarjeta online por uPay. F8 (2026-11): el pedido registra cómo paga el cliente (métodos al recibir configurables, efectivo con moneda y vuelto) y el cobro del delivery viene precargado. F9 (2026-11): detalle del pedido con solicitud de cancelación (la aprueba el local), modificar mientras espera confirmación, repetir, compartir y contacto; código de ingreso por WhatsApp elegible (Meta o Evolution). F8b fase 1 (2026-11): vínculo manual cuenta web ↔ Cliente (`RUNBOOK-TIENDA-VINCULAR-CUENTAS`). Pendiente: **F8b fase 2, compra a cuenta**; cargar el Client ID de Google y elegir el proveedor de WhatsApp en producción; Bancard/PagoPar siguen siendo enums. Ver `domains/pedidos-online.md`.

### Continuo (transversal)
- Testing E2E (Producto→Receta→PdV→Venta→Stock; Compras contado/crédito; multi-moneda).
- Probar margen/precio sugerido de receta con una receta con ingredientes (implementado, sin probar).

### Música ambiental (branch `feat/musica-ambiental`)

**Probado y funcionando** (2026-08-11, con Spotify y OpenAI reales): conexión y control del reproductor, brief → grilla semanal, descubrimiento con IA (427 temas en 3 rondas), generación del plan y **creación de las 15 playlists en Spotify**, con el planificador de F3 corriendo (`origen = IA`).

**Sin probar todavía:**
- **`Analizar temas` (ReccoBeats)** — el único paso que nunca se ejecutó. El cliente se escribió a ciegas porque su doc pública no publica el esquema de respuesta ni la base URL; es defensivo y la URL es configurable en *Opciones generales*. **Hasta que corra, `bpm`/`valencia` están vacíos y las tres variantes de energía salen casi iguales** (sólo cambia el orden).
- **Runtime en horario real** — que el cambio de bloque dispare la playlist correcta.
- **SSE a través del túnel Cloudflare** — funciona en localhost; falta ver si un proxy bufferea el stream.
- **Reacción al salón** — necesita mesas ocupadas y ventas reales.

**Ajustes de UX pendientes:**
- El toggle *"Permitir explícitos"* está en Programación → Opciones generales, pero **el filtro actúa en el descubrimiento**: hay que moverlo o duplicarlo junto a ese botón.
- Al aplicar la programación, **la propuesta desaparece** sin poder copiarla.
- Si la importación de una semilla falla, **la semilla queda creada con 0 temas** y "Reimportar todo" la reintenta cada vez. Debería revertirse.
- Tamaños de inputs y espaciados en general (el dueño marcó que hay varios).

**Hecho en el descubrimiento dirigido (2026-08-15, PR de `feat/musica-descubrimiento-dirigido`):**
- ~~El descubridor leía `generosPreferidos` y nunca veía las cuotas por bloque~~ → ahora el déficit encabeza el prompt. **Era la causa de que el repertorio creciera en indie anglo y no donde las cuotas lo pedían.**
- ~~No había forma de decirle a la IA qué estilos gustan más~~ → voto por estilo (`preferencia`).
- ~~Apagar un estilo entero requería tocar la tabla de vetos a mano~~ → toggle *Que no suene* en la pestaña Estilos.
- ~~"Descubrir música nueva" no explicaba su criterio~~ → panel *¿Qué va a buscar?*.
- ~~No se podía dirigir una búsqueda~~ → cinco fuentes (`AUTOMATICO`/`PROMPT`/`ESTILO`/`TEMA`/`PLAYLIST`).
- ~~El plan del día se generaba recién cuando había que reproducirlo~~ → `asegurarPlanDelDia` al arrancar y al cruzar la medianoche.
- ~~Buscar "qué hay de bossa" en el repertorio era scrollear 12 páginas~~ → filtros por estilo y género.

**Pendiente:**
- **Semilla que declara su estilo.** La procedencia es el discriminador más barato y confiable: lo que entró por *Bossa Nova Covers* **es** un cover, sin inferencia. Columna en `MusicaSemilla` + migración; encaja entre manual y agente en la cadena de precedencia que ya existe. **Sigue siendo lo más valioso que queda**, y ahora encaja aún mejor: la fuente `PLAYLIST` del descubrimiento ya trabaja con playlists de referencia.
- **El repertorio, no el algoritmo, es el limitante.** Medido en producción: `PAGODE 6 temas · SERTANEJO 6 · BRASIL FESTIVO 0` contra `INDIE 53 · POP 47 · ROCK 44`. El descubrimiento dirigido mejora *con qué* se pide música pero **no agrega un solo tema por sí solo**: hay que correr rondas. Mirar `musica-deficit` del bloque antes de tocar nada.
- **Recalibrar los rangos de BPM de la grilla** con los datos reales de ReccoBeats: SOBREMESA pide 50–70 y el repertorio no tiene nada por debajo de 75, así que ese bloque cae siempre en modo relajado.
- **Paridad en la PWA mobile**: los ejes de ánimo y momento, las acciones de catálogo, el voto de estilos y las fuentes de descubrimiento están solo en el desktop. No es regresión (el handler solo actualiza lo que recibe), pero la configuración desde el teléfono queda incompleta.

**Notas de operación:**
- **La música paraguaya no aparece por descubrimiento**: el modelo no conoce bien esa escena. Se siembra con **semillas de artista** (Kchiporros, Tierra Adentro) — los links de artista funcionan desde cualquier cuenta, a diferencia de las playlists ajenas.
- En desarrollo las playlists `FRC · …` se crean en la **cuenta personal** conectada, no en la del local.


## Pago consolidado — seguimiento (2026-08)

- [x] **Wizard único de pago desde Caja Mayor** — compras, gastos, vales y
  salarios en un solo componente; N obligaciones × M formas de pago; movimiento
  consolidado con detalle y anulación del evento entero. Retirado el pago inline
  de los diálogos de alta y eliminado `pagar-compras-dialog`.
  → [domains/financiero-caja-mayor.md](../domains/financiero-caja-mayor.md).

- [ ] **Borrar `modoConfirmar` de `create-edit-vale-dialog` (desktop).** Quedó sin
  entrada: el hub de egresos ya abre el alta simple. El código sigue porque
  `crear-vale-confirmado` está vivo para la PWA mobile, que no tiene pago
  diferido. Borrarlo cuando el mobile tenga su propia pantalla de pago.

- [ ] **Pago consolidado en la PWA mobile.** Hoy el mobile sigue con los flujos
  viejos (gasto que paga al instante, confirmar vale, pagar cuota). No está roto,
  pero no puede saldar varias obligaciones de una ni anular un evento.

- [ ] **`RepositoryHttpService`**: los 4 canales nuevos quedaron como stubs, igual
  que el resto del archivo (el bundle web usa el shim de `window.api`).

- [ ] **Cheque como fuente de pago** — frc-comercial lo tiene (emite el cheque
  desde el propio pago, con chequera y hojas). Acá el cheque sigue por
  `emitir-cheque`. Se dejó fuera del alcance a propósito.

- [ ] **Ofrecer el wizard consolidado desde `cuenta-por-cobrar-detalle` y
  `cliente-detalle`** con `origenIdsPreseleccionados` (el diálogo ya soporta el
  dato). Hoy esas dos pantallas sólo abren `cobrar-cuota-dialog`, de a una cuota:
  el cajero parado en la ficha del cliente no llega al cobro múltiple ni al
  descuento.
## PdV: mesa y cliente (2026-08)

- [x] **La mesa se ocupa y se libera con permiso de mozo** — el estado viaja con
  la venta, más un handler operativo. Cierra el bug "Mesas colgadas en OCUPADO",
  cuya causa real era de permisos, no una race condition.
- [x] **El cliente se guarda al facturar** y se autocompleta por RUC.

- [ ] **Unificar RUCs duplicados y recién ahí poner UNIQUE.** Hoy el índice es
  simple: un UNIQUE fallaría al arrancar si alguna instalación ya tiene
  duplicados. Hace falta un reporte de duplicados y una herramienta de fusión
  antes de endurecerlo.
- [ ] **`get-cliente-por-ruc` sin permiso**: sigue el precedente de los `get-*`,
  pero expone datos de contacto a cualquier llamador autenticado de `/api/rpc`.
  Revisar junto con el resto de las lecturas si alguna vez se endurece.
- [ ] **`repository-http`**: los 2 canales nuevos quedaron como stubs, igual que
  el resto del archivo.

## Delivery — resto pendiente (2026-08-24)

El módulo se cerró para poder usarse en producción
(`docs/DIAGNOSTICO-DELIVERY.md`). Quedó fuera de alcance, a propósito:

- **`Delivery.cobroAnticipado` no lo lee nadie.** Decidir qué debe hacer: ¿forzar
  el cobro al crear? Hoy es un toggle que se guarda y nada más. **Parcialmente
  cubierto (2026-08-27)**: aunque el flag siga sin leerse, si efectivamente se
  cobró algo por anticipado el ticket **ya lo muestra** (bloque
  `PAGOS REGISTRADOS` + `SALDO A COBRAR`), que era la mitad de lo que este ítem
  pedía. **Y desde 2026-08-28 el flag SÍ se reporta**: aparece en el mix por
  canal del reporte y en el bloque del cierre de caja. Lo que sigue faltando es
  decidir si el toggle debe *forzar* el cobro.
- **Comisiones por entrega.** El repartidor ya es un `Funcionario`, que es lo que
  habilita engancharlo a `comisiones/`. Falta la regla. **El insumo ya existe**
  (2026-08-28): el ranking de repartidores del reporte de Ventas da entregas,
  monto y minutos promedio por persona y período.
- **Reusar `venta-reversa.utils.ts` en Últimas Ventas**, que sigue cancelando una
  venta cobrada sin revertir el cobro (ver `reference/known-bugs.md`).
- **Baja lógica en `deletePrecioDelivery`** (hoy es `repo.remove`).
- **Delivery en modo cliente (HTTP).** `repository-http.service.ts` tiene los
  ocho métodos nuevos como stubs que lanzan, igual que los otros ~769 del
  archivo.

### Cerrado el 2026-08-28 (informes de delivery)

- ~~El delivery no aparecía en ningún informe.~~ Hecho: reporte de cierre de mes
  (4 KPIs + 5 tarjetas), dashboard de Ventas, resumen de la PWA, cierre de caja
  (diálogo + ticket + WhatsApp) e historial de ventas (columna Canal + 4 filtros
  + totales del filtro).
- ~~El reparto que venía de la tienda online nacía sin zona.~~ Hecho: el alta la
  sella y una migración backfillea los viejos.

### Nuevo pendiente que dejó este trabajo

- **Paleta de los gráficos de Reportes en modo oscuro.** El validador de la guía
  `dataviz` marca dos pasos de la paleta categórica (naranja `#eb6834` y
  amarillo `#eda100`) fuera de la banda de luminosidad contra la superficie
  oscura. Contraste y separación CVD pasan; es sólo la banda. Es la paleta
  preexistente, compartida por el mix de forma de pago y el mix por canal, así
  que hay que re-paletizar **todas las pantallas de Reportes a la vez** — cambiar
  sólo una deja dos donas con paletas distintas en la misma pantalla.
- **Mapa de zonas con polígonos.** Sigue descartado **en Reportes** (el canvas
  del mapa no se captura bien en el export a PDF). Se hizo en la pantalla de
  Zonas de Delivery (F7, 2026-11): mapa con las zonas de la tienda y los pedidos
  web como puntos. Las tarifas del PdV siguen sin polígono: el delivery por
  teléfono se atribuye a una zona por su tarifa (una por zona) y no tiene punto.
- **Unicidad de la tarifa por zona en la base.** La regla vive en
  `guardar-zona-delivery` (control y después guardado, sin índice único): dos
  guardados simultáneos la podrían romper. El dashboard lo tolera («varias
  zonas» + alerta). Un índice único parcial necesita migración y limpiar datos
  previos.
- **Rentabilidad por envío.** Requiere modelar lo que se le paga al repartidor;
  hoy no hay entidad para eso.

## Caja cerrada — deuda que dejó el PR del guard (2026-09-28)

Las tres primeras salen de decisiones explícitas de Gabriel al aprobar el plan
(§0 de `docs/planes/PLAN-caja-cerrada-guard.md`): se dejaron **fuera de alcance a
propósito**, no se olvidaron.

- **Q4 — Aviso visible de cajas duplicadas / índice no creado.** Si una base
  tiene dos cajas `ABIERTO` en el mismo dispositivo, la migración **no crea** el
  índice único `UQ_cajas_abierta_por_dispositivo` y `asegurarIndicesOpcionales()`
  lo reintenta en cada arranque; mientras tanto, lo único que hay es un
  `console.error` con la lista de dispositivos. ⚠️ **Nadie lo ve**: la instalación
  queda sin el control primario del invariante y sin señal en la UI. Falta una
  tarjeta o banner en *Sistema* que muestre el resultado de
  `asegurarIndicesOpcionales` (ya devuelve
  `{ cajaUnicaAbierta: 'ok' | 'duplicados' | 'error' }` justamente para esto) con
  el link a Financiero › Cajas para cerrar las sobrantes. **No** debe cerrar
  cajas solo — eso lo decide una persona.
- **Q6 — Cierre asistido de cajas abiertas varios días.** Hoy lo único que hay es
  la **advertencia de jornada anterior** (D13): si la única caja abierta se abrió
  antes del corte de `PdvConfig.inicioJornadaHora`, el PdV pregunta *«¿la usás
  igual o la cerrás antes de vender?»*. Falta el flujo asistido para el caso
  crudo: una caja abierta hace tres días, con ventas de varias jornadas adentro,
  que hoy hay que cerrar a mano sabiendo que el arqueo va a mezclar días. Está
  fuera de alcance porque requiere decidir política contable (¿se parte la caja?
  ¿se imputa todo al día de apertura?), no sólo UI.
- **Fuga de datos de los RPC de lectura de caja.** El PR sanea el fix de raíz
  (`select: false` en `Usuario.password`) y los 11 canales del dominio caja;
  quedan **~30 canales que hidratan `createdBy.persona`** con su lista. Ver
  `reference/known-bugs.md`.

Y una que encontró la implementación:

- ✅ **`removeTabById('pdv')` no cerraba la pestaña del PdV abierta desde el
  menú** — **resuelto** en la ronda de fixes post-auditoría (helper
  `cerrarPestanaPdv()` con los dos ids). Ver `reference/known-bugs.md`.
- **`npm run test:mesa-una-venta-abierta` no termina el proceso** (falta
  `process.exit(0)`; el `setInterval` del retry de comandas sostiene el event
  loop). Arreglo de una línea, también en `reference/known-bugs.md`. ⚠️ Mientras
  siga así, la suite **no se corre** en las rondas de verificación.

### Deuda que dejó la ronda de fixes post-auditoría (§17 del plan)

Las 39 observaciones de las dos auditorías de diff quedaron en **31 aplicadas, 4
descartadas y 4 deudas**. Éstas son las cuatro, más una que apareció
implementando:

- **Marcar la grilla de mesas/comandas cuando la cuenta es de una caja no
  abierta** (M3). Hoy sólo está marcada la **cuenta seleccionada** (aviso + COBRAR
  y COBRO RÁPIDO deshabilitados), porque `getPdvMesas` **no joinea `venta.caja`**:
  la fila de la grilla sigue mostrando su total sin señal. Arreglo: agregar
  `caja.id` + `caja.estado` al `leftJoinAndSelect` de `getPdvMesas` (dos columnas
  escalares, como se hizo en `delivery-listar-pdv`) y reusar el mismo chip.
  ⚠️ **Antes hay que cerrar la decisión de producto con Gabriel:** qué pasa con las
  mesas abiertas cuando se cierra la caja. Hoy el backend no deja cerrar una caja
  con ventas `ABIERTA`, pero las cuentas que sobreviven a un cierre hecho desde
  otra terminal se **transfieren** (pasan a la caja activa, Q2) o se **cancelan**.
  Alternativas: (1) dejarlo así y sólo marcar la grilla; (2) avisar en el cierre y
  ofrecer transferir/cancelar desde ahí; (3) reimputar automáticamente a la caja
  que quede activa — lo más cómodo y lo más riesgoso, porque mueve cuentas entre
  arqueos sin que nadie lo decida. La (3) necesita política contable, no UI.
- **`puede-ajustar-caja` y `finalizar-ajuste-caja` exigen `CERRADO`** en vez de
  `!== ABIERTO` (M8). Con una caja `CANCELADO`, el ajuste muere en el pre-chequeo
  con «La caja no está cerrada.» aunque `assertCajaOperableConAjuste` sí lo acepte
  y el front ya use el criterio correcto. **No urge:** ningún código escribe ese
  estado hoy (verificado con grep en `src`, `electron` y `projects`). Si alguna vez
  se agrega un camino que cancele cajas, esto se vuelve un bloqueo real.
- **`update-caja` sobre una caja `CERRADO` no exige motivo** (P4). Exige
  `FINANCIERO_CAJA_AJUSTAR`, pero no pasa por `assertCajaOperableConAjuste` ni
  estampa `motivoAjuste`/`revisado`/`revisadoPor`. Se aceptó porque la traza del
  ajuste de conteo la deja `finalizar-ajuste-caja` (que sí pide motivo) y
  `updatedBy` registra al autor. Cerrarlo es reusar el helper también acá.
- **Postgres en CI** (D2). `test:locks-pg` es el **único gate real** del invariante
  «una caja `ABIERTO` por dispositivo» (índice + `23505` + `FOR SHARE`/`FOR UPDATE`
  + `CAJA_CAMBIO` post-commit leído desde una segunda conexión). Se corrió a mano
  contra un Postgres 17 real (**33/0**), pero el workflow de PR **no tiene servicio
  Postgres** y la suite se saltea con exit 0. Falta un job dedicado (o un service
  container) que la haga bloqueante; si no, borrar `withAperturaCajaLock` o el
  índice deja todo en verde.
- ~~**El guard «sólo quien abrió la caja puede cerrarla» usa `getCurrentUser()`**~~ —
  **resuelto por #341/PR #356** (todos los handlers reciben el usuario efectivo).

Y dos riesgos de la auditoría que quedaron **abiertos a propósito**, por si alguien
los vuelve a encontrar:

- **`withAperturaCajaLock` no tiene timeout** (R-B). Si el `fn` se queda esperando
  un lock de base (en Postgres `lock_timeout` es 0: espera para siempre), las
  aperturas siguientes de ese dispositivo se encolan en memoria y, en modo
  servidor, cada request de Fastify se cuelga sin error ni log. Un `lock_timeout`
  explícito en las transacciones de apertura/cierre, o un `Promise.race`, lo cierra.
- **El fail-open del front es estructural** (R-D). `revalidarCajaInterno` devuelve
  `true` ante error de red y la PWA hace lo mismo, así que el guard de backend es
  el **único** control. Está bien argumentado (bloquear el cobro porque no se pudo
  confirmar un estado deja el local sin facturar), pero cualquier canal nuevo sin
  `assertCajaAbierta` queda sin red de contención.
