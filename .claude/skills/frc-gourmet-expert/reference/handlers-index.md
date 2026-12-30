# Índice de handlers IPC

**84 archivos `*.handler.ts`** en `electron/handlers/` (~1050 canales `ipcMain.handle`; conteo 2026-12-01). Cada uno expone una función `registerXxxHandlers(dataSource, getCurrentUser?)` que se invoca desde la **fuente única** `registerAllAppHandlers()` en `electron/utils/register-all-handlers.ts` (llamada por `main.ts` tras inicializar la BD, y también por los tests E2E). **No hay una segunda lista en `main.ts`** — agregar un handler nuevo = agregarlo sólo en `register-all-handlers.ts`. Al arranque, `installHandlerRegistry()` monkey-patchea `ipcMain.handle` para que cada canal quede también accesible vía `POST /api/rpc` (modo server). Ver [architecture/electron-bootstrap.md](../architecture/electron-bootstrap.md).

## Tabla principal (orden alfabético)

| Handler | LOC | Dominios / responsabilidad |
|---|---:|---|
| **adjuntos.handler.ts** | 139 | Adjuntos polimórficos (CRUD genérico vinculable a cualquier entidad) |
| **app-mode.handler.ts** | 108 | Modo de operación standalone / server / client; test de conexión a server |
| **asistencias.handler.ts** | 389 | Turno, FuncionarioTurno, Asistencia, Penalizacion + auto-penalización por tardanza. Desde PR #313: `get-penalizaciones` exige permiso y los registros `[DR]` no se crean/editan/anulan desde acá |
| **auth.handler.ts** | 212 | Login/logout, LoginSession, JWT (`getJwtSecret`), `verifyPassword` (bcrypt) |
| **backup.handler.ts** | 548 | Backup/restore de BD + `startAutoBackupScheduler` |
| **banking.handler.ts** | 916 | CuentaBancaria, MovimientoBancario, MaquinaPos, AcreditacionPos, Chequera, Cheque + `startAcreditacionesScheduler` |
| **acreditaciones-pos-reglas.handler.ts** | 435 | MaquinaPosRegla (reglas por medio), ConciliacionPos (conciliar/deshacer), resumen de comisiones y retenciones (#320) |
| **caja-mayor.handler.ts** | 2530 | CajaMayor*, Gasto*, RetiroCaja*, EntradaVaria*, OperacionFinanciera*. Incluye `anular-caja-mayor-movimiento` y `recalcular-saldos`. |
| **caja-mayor-utils.ts** | 51 | (no es handler) `actualizarSaldoCajaMayor()`, `esIngreso()` — helpers del módulo financiero |
| **comisiones.handler.ts** | 723 | ReglaComision*, FuncionarioReglaComision, LiquidacionComision* + motor de evaluación |
| **compras.handler.ts** | 1638 | Proveedor, ProveedorProducto, Compra, CompraDetalle, FormasPago. `finalizar-compra` (transacción: stock + CPP + costo promedio); `anular-compra` revierte el costo (EXACTO/RECALCULADO/SIN_CAMBIO, #363) |
| **compra-clases.handler.ts** | 213 | CompraItemClase y alias de producto (#362): `get-compra-item-clases` (sin permiso), `create-/update-compra-item-clase`, `get-alias-productos-proveedor`, `upsert-alias-producto`, `get-reporte-compras-por-clase` |
| **configuracion-rrhh.handler.ts** | 165 | ConfiguracionRrhh + helpers getConfigNumber/Boolean/String/Date + `seedConfiguracionRrhh` |
| **convenios.handler.ts** | 527 | Convenios + cobro consolidado de clientes |
| **cotizacion-mercado.handler.ts** | 21 | Scraping on-demand de cotizaciones de mercado |
| **cuentas-por-cobrar.handler.ts** | 1332 | CuentaPorCobrar*, `cobrar-cpc-cuota`, cobro en lote. Nov 2026: `cancelar-cpc-lote` (#367, `CPC_CANCELAR`, simular + esperado) y `fusionar-clientes` (#368, `CPC_GESTIONAR`, simular + esperado); `cancelar-cuenta-por-cobrar` cancela cuotas (#346). Dic 2026: `reactivar-cuenta-por-cobrar` y `reactivar-cpc-lote` (#380, `CPC_CANCELAR`, solo cancelaciones manuales) |
| **cuentas-por-pagar.handler.ts** | 819 | CompraCategoria, CuentaPorPagar*, `aplicar-pago-cpp`, pago en lote |
| **dashboard-caja-mayor.handler.ts** | 186 | KPIs Caja Mayor |
| **dashboard-compras.handler.ts** | 135 | KPIs Compras |
| **dashboard-financiero.handler.ts** | 150 | KPIs Financiero |
| **dashboard-productos.handler.ts** | 120 | KPIs Productos |
| **dashboard-rrhh.handler.ts** | 169 | KPIs RRHH (nómina, asistencia, cumpleaños, etc.) |
| **dashboard-shortcuts.handler.ts** | 78 | DashboardShortcut (personalización de Home) |
| **dashboard-ventas.handler.ts** | ~590 | KPIs Ventas. Devuelve además el bloque `delivery` (envíos, retiros, ingreso por envíos y `enCamino`, este último SIN filtro de período: es estado operativo) |
| **delivery.handler.ts** | ~930 | Máquina de estados del delivery/retiro (`delivery-crear`, `-cambiar-estado`, `-actualizar-datos`, `-asignar-repartidor`, `-cancelar` transaccional, `-listar-pdv`, `-imprimir-ticket`) + **`delivery-convertir-modo`** (DELIVERY ⇄ RETIRO: mueve `venta.costoDelivery`, desasigna repartidor y sincroniza el `PedidoOnline`). El CRUD genérico de `ventas.handler.ts` rechaza estado, zona y `modo` |
| **db-config.handler.ts** | 273 | Configuración de BD (sqlite path / postgres); `db-config-init-postgres` crea rol+DB |
| **disciplina.handler.ts** | 502 | Disciplina y Reconocimiento (DR): DrTipoFalta + DrFalta. Registro (motor de multas, lote, tardanza sin doble descuento), apelación/renuncia por identidad de sesión, vista previa sin guardar (`dr-preview-falta`), aprobación idempotente → Penalizacion `[DR]` (mes abierto, tope en cuotas, `dr_liquidacion_pendiente`), justificar/anular. → [domains/rrhh-disciplina.md](../domains/rrhh-disciplina.md) |
| **disciplina-catalogos.handler.ts** | 97 | DR: `dr-get-*` / `dr-save-*` genérico para grupos, miembros, encuestas, preguntas, premios, tipos de error, gravedades, criterios y checklist (textos en MAYÚSCULAS) |
| **disciplina-premios.handler.ts** | 175 | DR: cálculo de premios (VOTACION / CRITERIOS / SALDO_PUNTOS, reglas de empate) y aprobación → Bono `[DR]` |
| **disciplina-reportes.handler.ts** | 150 | DR (fase 4): tablero y reporte por persona, solo lectura y solo agregados (multas = Penalizacion `[DR]` de faltas aprobadas; premios = resultados APROBADOS) |
| **disciplina-puntos.handler.ts** | 171 | DR: errores con puntos (DrError), puntaje diario por criterios (DrPuntajeCriterio), mis puntos / mis premios |
| **disciplina-votacion.handler.ts** | 294 | DR: períodos y votación anónima (participación + agregados cifrados AES-GCM en una transacción; clave `userData/dr-votos.key`), cierre con reescritura mezclada, resultados con mínimo de votantes |
| **documentos-tickets.handler.ts** | 2901 | Tickets térmicos (comanda multi-sector, venta, recibos, vales). Los 13 builders exponen contexto + secciones y pasan por `aplicarDiseno` (#374) |
| **ticket-disenos.handler.ts** | 249 | Diseñador de tickets (#374, `TICKETS_DISENAR`): `ticket-disenos-catalogo/-list/-get/-save/-activar/-desactivar/-delete/-historial/-preview/-imprimir-prueba` |
| **empresa.handler.ts** | 96 | Empresa singleton (datos + branding + fiscal) |
| **equipos-comision.handler.ts** | 338 | EquipoComision* |
| **factura-import.handler.ts** | 610 | DocumentoCompraImportado, OcrAlias* + IaConfig. OCR + IA (GPT vision), confirmar = transacción Compra |
| **feriados.handler.ts** | 56 | Feriado |
| **files.handler.ts** | 210 | IPCs genéricos de archivos (save/delete/read/open) + thumbnails. Reemplaza producto-images de images.handler |
| **financiero.handler.ts** | 739 | Moneda, MonedaBillete, MonedaCambio, TipoPrecio, Dispositivo, Caja, CajaMoneda, Conteo* |
| **funcionario-documentos.handler.ts** | 123 | FuncionarioDocumento (filesystem) |
| **funciones-tareas.handler.ts** | 881 | Funciones y Tareas (FT): ABM de funciones y plantillas (ítems + reglas de aviso), `ft-config-*`, mis tareas, marcar/foto/no aplica, verificar/rechazar (nadie verifica lo propio), tarea manual, `ft-avisos` (contrato con el Gerente), propuestas de falta. Motor en `electron/services/funciones-tareas/`. → [domains/rrhh-funciones-tareas.md](../domains/rrhh-funciones-tareas.md) |
| **funciones-tareas-lectura.handler.ts** | 248 | FT solo lectura para el bot Gerente y reportes: `ft-cumplimiento`, `ft-vencidas`, `ft-historico`, `ft-de-turno-hoy`, `ft-estado-motor` (REPORTES \| VER_TODO, rango ≤ 31 días) |
| **horas-extra.handler.ts** | 91 | HoraExtra |
| **images.handler.ts** | 31 | Solo imágenes de perfil (legacy compat). Lo nuevo usa files.handler |
| **kds.handler.ts** | 216 | KDS: comandas en pantalla de cocina (estado por sector); ver kds-sse-routes en server/ |
| **liquidacion-final.handler.ts** | 263 | LiquidacionFinal* + antigüedad / indemnización / vacaciones no gozadas |
| **liquidacion-sueldo.handler.ts** | 1582 | LiquidacionSueldo*, Bono, Aguinaldo + `seedLiquidacionConceptos`, `anular-liquidacion-sueldo`. Desde PR #313: `aprobar-liquidacion-sueldo` rechaza si hay `dr_liquidacion_pendiente` PENDIENTE (regenerar el borrador lo resuelve), `get-bonos` exige permiso, Bonos `[DR]` protegidos. Nov 2026: `get-cpc-cuotas-abiertas-funcionario`, `agregar-item-liquidacion` con `cpcCuotaIds`, `cobrar-cpc-por-liquidacion` (`RRHH_LIQUIDACION_PAGAR`) |
| **movimientos-cliente.handler.ts** | 217 | MovimientoCliente (tracking saldo cliente) |
| **notificaciones-rrhh.handler.ts** | 354 | NotificacionRrhh + `generarNotificacionesRrhh` (startup + cada 24h) |
| **onboarding.handler.ts** | 161 | Tareas guiadas de onboarding en Home |
| **permissions.handler.ts** | 313 | Permission, RolePermission, `get-permissions-by-user` + `seedPermissions` (94 códigos) |
| **personas.handler.ts** | 927 | Persona, Usuario, Role, UsuarioRole, TipoCliente, Cliente + búsqueda por teléfono |
| **printers.handler.ts** | ~180 | Printer (epson/star; system/network/lpr/usb/bluetooth). 2026-07: `list-system-printers`, `scan-network-printers`, `test-printer-connection` |
| **producto-sectores.handler.ts** | 107 | M2M Producto↔Sector (routing de comanda por producto) |
| **productos.handler.ts** | 2275 | Familia, Subfamilia, Producto, Presentacion, CodigoBarra, PrecioVenta, PrecioCosto, Adicional, Observacion + search por modo venta/compra |
| **qr-upload.handler.ts** | ~110 | Emparejamiento QR → subida desde la PWA mobile (`qr-upload-{create-session,enable-remote,poll,close}`). Store en `server/qr-upload-store.ts`, rutas Fastify en `server/qr-upload-routes.ts`, arranque on-demand en `server/pairing.ts`. Detalles → [domains/archivos-y-adjuntos.md](../domains/archivos-y-adjuntos.md) §8 |
| **receta-presentacion.handler.ts** | 556 | Helpers `generarNombreVariacion`, `generarSKU` usados desde recetas.handler (NO se registra como handler propio) |
| **recetas.handler.ts** | 2427 | Receta, RecetaIngrediente*, RecetaAdicionalVinculacion **+ RecetaPresentacion (variaciones) + Sabores** (unificado) + vínculo producto↔receta (`get-recetas-asignables`, `vincular-receta-a-producto`, `desvincular-receta-de-producto`) |
| **remote-tunnel.handler.ts** | 172 | Acceso remoto vía Cloudflare quick tunnel |
| **reportes.handler.ts** | 73 | Reportes de cierre de mes: `get-reporte-ventas-cierre`, `get-reporte-finanzas-cierre`, `enviar-reporte-whatsapp`. Delega en `reportes-{ventas,finanzas}.helper.ts` + `reportes-periodo.util.ts`. → [domains/reportes.md](../domains/reportes.md) |
| **reportes-delivery.helper.ts** | ~720 | *(helper, no registra canales)* Motor único de métricas de delivery/retiro: KPIs, mix por canal, zonas, repartidores, tiempos+SLA, cancelaciones, y `resumenDeliveryCaja` para el cierre. Lo consumen `reportes-ventas.helper.ts`, `dashboard-ventas.handler.ts` y `resumen-caja.utils.ts`. → [domains/reportes.md](../domains/reportes.md) §8 |
| **reportes-rrhh.handler.ts** | 472 | Exports PDF/Excel (pdfmake + exceljs) |
| **rrhh-funcionarios.handler.ts** | ~530 | Cargo, Funcionario, HistoricoCargo/Salario + alta transaccional. 2026-07: `get-funcionario-resumen-financiero` (deudas convertidas a PYG), `get-funcionario-de-cliente` (vínculo cruzado) |
| **sabores.handler.ts** | 437 | Sabor + auto-generación de variaciones al crear sabor (NO se registra como handler propio — unificado en `recetas.handler.ts`) |
| **sectores-impresoras.handler.ts** | 135 | M2M Sector↔Printer con rol (COMANDA / TICKET_VENTA / PRECUENTA) |
| **system.handler.ts** | 68 | OS info / MAC address. No necesita DB |
| **vacaciones.handler.ts** | 380 | Vacacion, VacacionPeriodo + auto-Asistencia VACACION al marcar GOZADA |
| **vales.handler.ts** | 417 | Vale, MotivoVale + `confirmar-vale` (EGRESO_VALE), `anular-vale` (contra-mov) |
| **ventas.handler.ts** | ~3300 | Venta*, Comanda*, PdvMesa, Sector, Reserva, Delivery, PdvAtajo*, PdvConfig. Incluye `procesarStockVenta`/`revertirStockVenta`, `set-pdv-mesa-estado` (ocupar/liberar, permiso operativo) y `transferir-venta-pdv` (mover una cuenta entre mesas y comandas, transaccional). El más grande. `getVentasByDateRange` filtra además por canal / zona / repartidor / origen y devuelve `totales.costoDelivery` del resultado filtrado. ⚠️ **No tiene `ensurePermission`** y no está en `BLOCKED_CHANNELS` — ver `known-bugs.md`. |

> **Nota:** `receta-presentacion.handler.ts`, `sabores.handler.ts` y `caja-mayor-utils.ts` NO se registran como handlers en `main.ts` — exportan helpers usados por otros handlers (sabores y variaciones quedaron unificados en `recetas.handler.ts`, ver comentario en `main.ts`).

## Patrón estándar de handler

```typescript
ipcMain.handle('canal', async (_event, ...args) => {
  try {
    // (si muta datos sensibles) validar permiso en backend:
    await ensurePermission(dataSource, getCurrentUser, 'CODIGO_PERMISO');
    const repo = dataSource.getRepository(MiEntidad);
    // ... lógica
    const userId = getCurrentUser?.()?.id;
    await setEntityUserTracking(dataSource, entity, userId, isUpdate);
    return await repo.save(entity);
  } catch (error) {
    console.error('Error canal:', error);
    throw error;
  }
});
```

## Patrones de error handling (inconsistentes)

Dos modos coexisten:
- **`throw error`** → renderer recibe Promise rejection (preferido en handlers nuevos).
- **`return { success: false, message: '...' }`** → renderer recibe objeto con flag (común en handlers viejos).

**Antes de cambiar, chequear cómo lo consume el renderer.**

## Validación de permisos en backend

Los handlers sensibles llaman `ensurePermission(dataSource, getCurrentUser, 'CODIGO')` o `checkPermission(...)` (`electron/utils/auth.utils.ts`). Cache por usuario con TTL 30s; en modo server lee el usuario del JWT vía `withRequestUser` (AsyncLocalStorage). Ver [architecture/auth-permissions.md](../architecture/auth-permissions.md). **Grepear el código de permiso real del handler** antes de asumirlo (no inventar).

## Schedulers en main process

| Scheduler | Frecuencia | Qué hace |
|---|---|---|
| `startAcreditacionesScheduler(ds, 5)` | 5 min | Procesa AcreditacionPos PENDIENTE con fechaEsperada ≤ now |
| `startAutoBackupScheduler(...)` | configurable | Backup automático de la BD |
| `setInterval(generarNotificacionesRrhh, 24h)` | 24h | Notificaciones RRHH (cumpleaños, vacaciones, cuotas vencidas, etc.) |

## Servidor HTTP (modo server)

`electron/server/`: `server.ts` (Fastify), `rpc-router.ts` (`POST /api/rpc` → `handlerRegistry.get(method)`), `auth-middleware.ts` + `auth-routes.ts` (login/refresh/logout JWT), `file-routes.ts` (`/api/files/by-url`), `kds-sse-routes.ts` (SSE para KDS), `special-routes.ts`. Puede servir la PWA estática (`dist/mobile`). Ver [architecture/cliente-servidor.md](../architecture/cliente-servidor.md).

## Helpers compartidos

`electron/utils/`:
- `entity.utils.ts`: `setEntityUserTracking(dataSource, entity, userId, isUpdate)` — popula createdBy/updatedBy.
- `auth.utils.ts`: `checkPermission`/`ensurePermission` + cache + `withRequestUser`/`getRequestUser`/`getEffectiveUser`.
- `password.utils.ts`: `hashPassword`/`verifyPassword` (bcryptjs).
- `jwt-secret.utils.ts`: `getJwtSecret()` (keytar + fallback filesystem).
- `handler-registry.ts`: `installHandlerRegistry()`, `handlerRegistry`, `invokeHandler`/`invokeHandlerWithContext`.
- `image-handler.utils.ts`: `saveProfileImage`/`deleteProfileImage`.
- `seed-data.ts` / `seed-system.ts`: seeds iniciales.

`electron/handlers/caja-mayor-utils.ts`:
- `actualizarSaldoCajaMayor(qr, cajaMayorId, monedaId, formaPagoId, monto, tipo)` — único punto de actualización de CajaMayorSaldo.
- `esIngreso(tipo): boolean` — clasifica TipoMovimiento.

---

## Handlers nuevos 2026-07

- `facturacion.handler.ts` — timbrado/plantillas/facturas, numeración atómica. → [domains/facturacion.md](../domains/facturacion.md).
- `pedidos-online-auth.handler.ts`, `pedidos-online-pedidos.handler.ts`, `pedidos-online-admin.handler.ts` (+ `config`/`menu`) — storefront público (`/pub/*`) + bandeja PdV. F9: `solicitar-cancelacion-pedido-online` / `modificar-pedido-online` (públicas, `pedido.cancelacion.solicitar` / `pedido.modificar`) y `resolver-cancelacion-pedido-online` (bandeja; aprobar reutiliza `cancelarPedido`, el camino del rechazo). → [domains/pedidos-online.md](../domains/pedidos-online.md).
  - `get-monedas-tienda` = op pública `monedas.get` (F8): monedas activas con cotización (compraLocal, resuelta en el servidor), decimales y billetes. Utilidades del pago en `electron/utils/pago-pedido.utils.ts` (`validarPagoPedido`, `resumenPago`, `metodosAlRecibir`).
  - `get-dashboard-zonas-delivery` (F7, `VENTAS_PDV`): KPIs, filas por zona (tienda y teléfono), puntos del mapa y `puedeConfigurar`. Motor: `enviosPorZonaYCanal` en `reportes-delivery.helper.ts` + `asignarEnviosAZonas` en `electron/utils/zonas-dashboard.utils.ts`. `guardar-zona-delivery` rechaza `tarifa_en_uso`.
- `kds.handler.ts` — feed KDS, bump/recall/estado, broadcast de eventos. → [domains/cocina-impresion.md](../domains/cocina-impresion.md).
- `gastos-caja.handler.ts`, `pdv-egresos.handler.ts` — utilitarios del cajón (GastoCaja / EgresoCaja: vale, compra). → [domains/ventas-pdv.md](../domains/ventas-pdv.md).
- `asistencia-facial.handler.ts`, `face-models.handler.ts`, `empresa.handler.ts` — fichaje facial + geocerca. → [domains/rrhh-asistencia-facial.md](../domains/rrhh-asistencia-facial.md).
- Cobro parcial: `getEstadoCobroVenta`/`registrarCobroParcial`/`anularCobroParcial` (en `ventas.handler.ts`).
- **`getVentaRapidaAbierta`** (`ventas.handler.ts`, `VENTAS_PDV`) — venta directa ABIERTA de la caja y de la terminal del request (más reciente). La usa el PdV para retomar una venta rápida tras recargar.
- Cajas: `get-cajas-abiertas`, `generar-retiro-cierre-caja`, `puede-ajustar-caja`/`finalizar-ajuste-caja`.
- Sabores: `get-all-sabores`, `reparar-recetas-compartidas` (en `recetas.handler.ts`).
- Vínculo producto↔receta: `get-recetas-asignables`, `vincular-receta-a-producto`, `desvincular-receta-de-producto` (en `recetas.handler.ts`, perm `PRODUCTOS_GESTIONAR`). Únicos caminos válidos: **no** encadenar `update-producto` + `update-receta`. → [domains/recetas-sabores-variaciones.md](../domains/recetas-sabores-variaciones.md).
- Ingredientes multi-variación: `agregar-ingrediente-multiples-variaciones` (transaccional, deduplica y omite duplicados), `get-recetas-con-ingrediente`, `delete-receta-ingrediente-multiples-variaciones` (en `recetas.handler.ts`). → [domains/recetas-sabores-variaciones.md](../domains/recetas-sabores-variaciones.md).
- Login QR: rutas Fastify `electron/server/device-auth-routes.ts` (`/api/auth/device/*`).
- Rutas Fastify: `electron/server/public-routes.ts` (`/pub/*`), `kds-sse-routes.ts` (`/api/kds/stream`), static `/admin/` + `/tienda/`.
- Impresoras: `list-system-printers`, `scan-network-printers`, `test-printer-connection`, `print-cierre-caja`.
- WhatsApp: `enviar-resumen-cierre-whatsapp` (+ `whatsapp.service.ts` / `whatsapp-sender.ts`).

## Handlers nuevos 2026-10 — Disciplina y Reconocimiento (PR #313)

Registrados en `register-all-handlers.ts` justo después de `registerAsistenciasHandlers`. Todos validan permiso adentro (`ensurePermission`); los de «lo mío» y votar toman el funcionario de la sesión/token. → [domains/rrhh-disciplina.md](../domains/rrhh-disciplina.md).

| Archivo | Canal | Permiso |
|---|---|---|
| `disciplina.handler.ts` | `dr-get-tipos-falta` | CONFIGURAR \| REGISTRAR \| APROBAR |
| | `dr-save-tipo-falta`, `dr-set-tipo-falta-activo` | CONFIGURAR |
| | `dr-registrar-falta`, `dr-preview-falta` (solo lectura, no guarda), `dr-get-faltas` (este también con APROBAR) | REGISTRAR |
| | `dr-mis-faltas`, `dr-apelar-falta`, `dr-renunciar-apelacion` | MIS_DATOS |
| | `dr-aprobar-falta`, `dr-justificar-falta`, `dr-anular-falta` | APROBAR |
| `disciplina-votacion.handler.ts` | `dr-abrir-periodo`, `dr-cerrar-periodo` | APROBAR |
| | `dr-get-periodos` | APROBAR \| RESULTADOS_VER |
| | `dr-mis-encuestas-pendientes`, `dr-votar` | VOTAR |
| | `dr-get-resultados-encuesta` | RESULTADOS_VER |
| `disciplina-premios.handler.ts` | `dr-calcular-premio`, `dr-aprobar-premio`, `dr-ajustar-resultado-premio` (monto/ganador, nunca sobre APROBADO) | APROBAR |
| | `dr-get-resultados-premio` | APROBAR \| RESULTADOS_VER |
| `disciplina-reportes.handler.ts` | `dr-tablero` (agregados por funcionario), `dr-reporte-persona` (hechos y neto por mes destino); rango ≤ 366 días | APROBAR \| RESULTADOS_VER |
| `disciplina-puntos.handler.ts` | `dr-registrar-error` | REGISTRAR |
| | `dr-anular-error` | APROBAR |
| | `dr-get-errores` | REGISTRAR \| APROBAR \| RESULTADOS_VER |
| | `dr-puntuar` | PUNTUAR |
| | `dr-get-puntajes` | PUNTUAR \| APROBAR \| RESULTADOS_VER |
| | `dr-mis-puntos`, `dr-mis-premios` | MIS_DATOS |
| `disciplina-catalogos.handler.ts` | `dr-get-{grupos, grupo-miembros, encuestas, encuesta-preguntas, premios, tipos-error, gravedades, criterios, checklist-items}` | CONFIGURAR \| REGISTRAR \| PUNTUAR \| APROBAR \| RESULTADOS_VER |
| | `dr-save-{…mismos 9}` | CONFIGURAR |

Permisos abreviados: `RRHH_DR_<X>`. Helpers: motor puro `electron/services/disciplina/` y `electron/utils/disciplina-proteccion.ts` (`bloquearSiEsDr`, `PERMISOS_LECTURA_PENALIZACIONES`, `PERMISOS_LECTURA_BONOS`).

## Handlers nuevos 2026-10 — Funciones y Tareas (rama `feat-funciones-tareas`)

Registrados en `register-all-handlers.ts` (`registerFuncionesTareasHandlers`, `registerFuncionesTareasLecturaHandlers`). Todos llaman `ensurePermission` adentro (`/api/rpc` es default-allow); «mis tareas», marcar y foto toman el funcionario de la sesión. Hooks post-commit `dispararEventoFt` en `create-caja`, `update-caja` (cierre), `abrir-caja-desde-conteo`, `create-caja-mayor`, `cerrar-caja-mayor`, `finalizar-compra` y `crear-compra-simplificada`. → [domains/rrhh-funciones-tareas.md](../domains/rrhh-funciones-tareas.md).

| Archivo | Canal | Permiso |
|---|---|---|
| `funciones-tareas.handler.ts` | `ft-funciones-list`, `ft-plantillas-list`, `ft-plantillas-get`, `ft-config-get`, `ft-tareas-list`, `ft-propuestas-list` | CONFIGURAR \| VER_TODO \| VERIFICAR \| REPORTES |
| | `ft-funciones-{save, set-activo, delete}`, `ft-plantillas-{save, set-activo, delete}`, `ft-config-set` | CONFIGURAR |
| | `ft-funciones-de` | lectura general o MARCAR_PROPIAS (solo las propias) |
| | `ft-mis-tareas-hoy`, `ft-tarea-marcar`, `ft-tarea-subir-foto` | MARCAR_PROPIAS |
| | `ft-tarea-no-aplica` | MARCAR_PROPIAS (propia) \| VERIFICAR (ajena) |
| | `ft-tarea-verificar`, `ft-tarea-rechazar`, `ft-tarea-crear-manual` | VERIFICAR |
| | `ft-avisos` | REPORTES \| VER_TODO |
| | `ft-propuesta-resolver` | VERIFICAR \| CONFIGURAR |
| | `ft-aviso-marcar-enviado` | AVISOS_GERENTE \| CONFIGURAR |
| `funciones-tareas-lectura.handler.ts` | `ft-cumplimiento`, `ft-vencidas`, `ft-historico`, `ft-de-turno-hoy`, `ft-estado-motor` | REPORTES \| VER_TODO |

Permisos abreviados: `RRHH_FT_<X>`.

## Handlers nuevos 2026-10 — Fichas de cantina (venta directa)

- **`print-fichas-venta`** (`documentos-tickets.handler.ts`) — **sólo reimpresión** de las
  fichas de una venta CONCLUIDA que ya las emitió. Permiso `DOCUMENTOS_REIMPRIMIR_FICHAS`.
  No acepta `printerId` (va a la impresora de tickets de la terminal). Sale con
  `** REIMPRESION **`, código `-R<n>` y suma `ventas.fichas_reimpresiones` sólo si salió
  alguna ficha. La emisión original no tiene canal: la hacen los hooks.
- Funciones internas (sin IPC, sin permisos — las llaman hooks): `buildFichasVenta` (pura,
  la que testea `test:fichas`), `printFichasVentaInternal`, `imprimirFichasSiCorresponde`
  (gate + claim), `imprimirPostConclusion` (ticket → fichas, en orden).
- Helper `electron/utils/venta-directa.utils.ts` → `esVentaDirecta(venta)`: predicado único
  que comparten los tres gates de cocina y las fichas.
- Cambios en canales existentes: `updateVenta` y `createVenta` descartan `fichas*` del
  payload; `updateVenta` exige `VENTAS_CANCELAR_CON_FICHAS` para cancelar una venta con
  fichas; `updatePdvConfig`/`createPdvConfig` normalizan los campos `fichas*`;
  `createProducto`/`updateProducto` aceptan `fichaModo`.

## Handlers que faltaban en este índice (conteo 2026-12-01)

| Handler | LOC | Canales / responsabilidad |
|---|---:|---|
| **busqueda-global.handler.ts** | 127 | `buscar-global` (ver [domains/buscador-global.md](../domains/buscador-global.md)) |
| **cuentas-bancarias-destino.handler.ts** | 192 | Cuentas bancarias destino de proveedores (CRUD, 5 canales) |
| **menu-config.handler.ts** | 82 | `get-menu-config`, `save-menu-config` |
| **mesa-qr.handler.ts** | 116 | `generar-qr-mesa`, `get-qr-mesas`, `set-autoservicio-mesa` |
| **totem.handler.ts** | ~540 | Canal TOTEM: `get-totems`, `guardar-totem`, `rotar-token-totem`, `get-totem-por-cobrar`, `reimprimir-ticket-totem`, `get-totem-online-por-token` / `get-totem-llamador` (públicas `totem.get` / `totem.llamador`); worker de pedidos vencidos. → [domains/pedidos-online.md](../domains/pedidos-online.md#canal-totem-tótem-de-autoatención-en-el-local) |
| **musica.handler.ts** | 1063 | Música ambiental (63 canales `musica-*`; ver [domains/musica-ambiental.md](../domains/musica-ambiental.md)) |
| **notificaciones-config.handler.ts** | 272 | Configuración, eventos y receptores de notificaciones (16 canales `*-notif-*`) |
| **pago-consolidado.handler.ts** | 730 | `get-obligaciones-pendientes`, `registrar-pago-consolidado`, `get-pago-consolidado-detalle`, `anular-pago-consolidado` |
| **password-recovery.handler.ts** | 214 | `get-reset-channels`, `request-password-reset`, `reset-password-with-code`, `cleanup-reset-tokens` |
| **pedidos-online-config.handler.ts** | 131 | `get-tienda-online-config(-public)`, `update-tienda-online-config` |
| **pedidos-online.handler.ts** | 276 | `get-menu-online` (el resto de pedidos online va por los `pedidos-online-*.handler.ts` y `/pub/rpc`) |
| **compra-clases.handler.ts**, **ticket-disenos.handler.ts** | — | ver la tabla principal |
