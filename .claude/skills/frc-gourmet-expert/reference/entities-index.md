# Índice de entidades

**231 archivos `*.entity.ts`** (conteo 2026-12-01) en `src/app/database/entities/` (incluye `base.entity.ts` abstracto). Todas las entidades concretas extienden `BaseModel` (id, createdAt, updatedAt, createdBy, updatedBy). Listadas en `getEntitiesList()` de `database.config.ts`. Lista regenerada del filesystem.

> El esquema se gestiona **solo por migraciones** (`synchronize: false`). Una entity nueva exige también una migración driver-aware. Ver [architecture/database.md](../architecture/database.md).

## Auth (`auth/`) — 2

| Entidad | Notas |
|---|---|
| LoginSession | Sesiones de login (token NO persistido) |
| RefreshToken | Refresh tokens (modo server/client) |

## Personas (`personas/`) — 9

| Entidad | Notas |
|---|---|
| Persona | Entidad raíz para Usuario/Cliente/Funcionario |
| Usuario | nickname UNIQUE, password **bcrypt**, `mustChangePassword` |
| Role | Rol del sistema |
| UsuarioRole | M:N Usuario↔Role |
| Permission | codigo UNIQUE UPPERCASE |
| RolePermission | M:N Role↔Permission |
| Cliente | Persona + datos comerciales (saldoActual, credito) |
| TipoCliente | Catálogo de tipos de cliente |
| Convenio | Convenio comercial de cliente (cobro consolidado) |

## Personalización (`personalizacion/`) — 2

| Entidad | Notas |
|---|---|
| DashboardShortcut | Accesos rápidos personalizados de Home |
| OnboardingTaskOverride | Override de tareas de onboarding |

## Productos (`productos/`) — 33

| Entidad | Notas |
|---|---|
| Familia / Subfamilia | Jerarquía de clasificación |
| Producto | tipo: ProductoTipo. `subfamilia` nullable (productos parciales). `iva`, `registroCompleto` |
| Presentacion | Presentaciones del producto |
| CodigoBarra | N por presentación |
| PrecioVenta | Polimórfico (presentacion / receta / producto / recetaPresentacion); con vigencia |
| PrecioCosto | fuente: COMPRA / MANUAL / AJUSTE_RECETA |
| Receta | + costoCalculado cache |
| RecetaIngrediente / RecetaIngredienteIntercambiable | Ingredientes y alternativas |
| RecetaFase / RecetaFaseIngrediente | Preparación por fases |
| RecetaMaterial | Materiales de receta |
| Adicional / RecetaAdicionalVinculacion | Adicionales y su precio por receta |
| Observacion / ProductoObservacion | Observaciones (M:N) |
| TamanhoPizza / SaborPizza / EnsambladoPizza / EnsambladoPizzaSabor | LEGACY (sistema viejo de pizzas) |
| Combo / ComboProducto | Combos y sus componentes |
| Promocion / PromocionPresentacion | Promociones (M:N) |
| Sabor | Para ELABORADO_CON_VARIACION |
| RecetaPresentacion | Variación = Presentación × Sabor + Receta única (eager → Receta) |
| Produccion / ProduccionIngrediente | Producción |
| StockMovimiento | Movimientos de stock |
| ProductoSector | M2M Producto↔Sector (routing de comanda) |
| ConfiguracionMonetaria | Moneda principal del sistema |
| ConversionMoneda | Histórico de tasas |

## Ventas (`ventas/`) — 24

| Entidad | Notas |
|---|---|
| Venta | estado: ABIERTA / CONCLUIDA / CANCELADA |
| VentaItem | estado: ACTIVO / MODIFICADO / CANCELADO |
| VentaItemSabor / VentaItemAdicional | Multi-sabor / extras |
| VentaItemIngredienteModificacion | REMOVIDO / INTERCAMBIADO |
| VentaItemObservacion | predefinida o libre |
| PdvMesa | estado: DISPONIBLE / OCUPADO |
| Sector / SectorImpresora | Sectores y su mapeo a impresoras |
| Reserva | UI parcial |
| Delivery / PrecioDelivery | Delivery y zonas |
| Comanda / ComandaItem | Tarjeta cocina + items |
| KdsPantalla | Pantallas de KDS |
| PdvGrupoCategoria / PdvCategoria / PdvCategoriaItem / PdvItemProducto | LEGACY (categorías PdV) |
| PdvAtajoGrupo / PdvAtajoGrupoItem / PdvAtajoItem / PdvAtajoItemProducto | Sistema actual de atajos |
| PdvConfig | Config global PdV (1 fila) |

## Compras (`compras/`) — 12

| Entidad | Notas |
|---|---|
| Proveedor / ProveedorProducto | Proveedores e histórico de precios |
| Compra / CompraDetalle | estado: ABIERTO / FINALIZADO / CANCELADO |
| CompraCategoria | Jerárquica |
| CompraCuota | DEPRECATED (reemplazado por CuentaPorPagarCuota) |
| Pago / PagoDetalle | DEPRECATED |
| FormasPago | Tabla general |
| DocumentoCompraImportado | Factura subida vía OCR + IA |
| OcrAliasProveedor / OcrAliasProducto | Aprendizaje de mapeos OCR |

## Financiero (`financiero/`) — 35

| Entidad | Notas |
|---|---|
| Moneda / MonedaBillete / MonedaCambio | Monedas, denominaciones, tasas |
| TipoPrecio | NORMAL / etc. |
| Dispositivo | Hardware POS |
| Caja / CajaMoneda | Registradora + M:N moneda |
| Conteo / ConteoDetalle | Apertura/cierre por billete |
| CajaMayor / CajaMayorMovimiento / CajaMayorSaldo / CajaMayorConfiguracion | Ledger central |
| Gasto / GastoCategoria / GastoDetalle | Gastos (multi-moneda) |
| RetiroCaja / RetiroCajaDetalle | Retiros |
| EntradaVaria / EntradaVariaCategoria | Entradas varias |
| OperacionFinanciera / OperacionFinancieraCategoria | Cambio divisa, depósito, retiro, transferencia |
| CuentaBancaria / MovimientoBancario | Cuentas + movimientos manuales |
| MaquinaPos / AcreditacionPos | POS + acreditaciones (scheduler) |
| Chequera / Cheque | Cheques |
| CuentaPorPagar / CuentaPorPagarCuota | CPP |
| CuentaPorCobrar / CuentaPorCobrarCuota | CPC |
| MovimientoCliente | Tracking saldoActual cliente |
| CobroConsolidado / CobroConsolidadoDetalle | Cobro consolidado de convenios |

## RRHH (`rrhh/`) — 34

| Entidad | Notas |
|---|---|
| ConfiguracionRrhh | clave UNIQUE (parámetros legales) |
| Cargo / Funcionario / HistoricoCargo / HistoricoSalario | Funcionarios e históricos |
| FuncionarioDocumento | Filesystem path |
| Turno / FuncionarioTurno | Turnos y vigencia |
| Asistencia / Penalizacion / Feriado / HoraExtra | Asistencia |
| Vale / MotivoVale | Vales/adelantos |
| LiquidacionSueldo / LiquidacionItem / LiquidacionConcepto | Liquidación de sueldo |
| Bono / Aguinaldo | Bonos y aguinaldos |
| Vacacion / VacacionPeriodo / VacacionVenta | Vacaciones |
| LiquidacionFinal / LiquidacionFinalItem | Liquidación final |
| ReglaComision / ReglaComisionProducto / ReglaComisionRequisito | Reglas de comisión |
| FuncionarioReglaComision | Vigencia |
| EquipoComision / EquipoComisionMiembro / EquipoComisionRegla | Equipos |
| LiquidacionComision / LiquidacionComisionItem | Liquidación de comisión |
| NotificacionRrhh | claveDedupe UNIQUE |

## RRHH — Disciplina y Reconocimiento (`rrhh/disciplina/`) — 19

Tablas con prefijo `dr_`, migración `1792785488053-DisciplinaReconocimiento` (PR #313). Las 3 de votación **no** extienden `BaseModel` (sin `created_*`/`updated_*`, PK UUID varchar(36) generado en código): es lo que preserva el anonimato. → [domains/rrhh-disciplina.md](../domains/rrhh-disciplina.md).

| Entidad | Tabla | Notas |
|---|---|---|
| DrGrupo / DrGrupoMiembro | `dr_grupo` / `dr_grupo_miembro` | Grupo de trabajo; miembro con `rol` y `pesoVoto`. UNIQUE (grupo, funcionario) |
| DrTipoFalta / DrChecklistItem | `dr_tipo_falta` / `dr_checklist_item` | Configuración de faltas (advertencias, monto, escala JSON, reinicio, tolerancia, plazo de apelación) |
| DrGravedad / DrTipoError | `dr_gravedad` / `dr_tipo_error` | Gravedad = puntos que descuenta; catálogo de errores |
| DrPremio / DrCriterio | `dr_premio` / `dr_criterio` | Premio (método, regla de empate, puntos iniciales); criterios con escala |
| DrEncuesta / DrEncuestaPregunta | `dr_encuesta` / `dr_encuesta_pregunta` | Encuesta por grupo; preguntas ESCALA / SI_NO / TEXTO |
| DrFalta | `dr_falta` | Falta registrada. UNIQUE `penalizacion_id` (aprobación idempotente); `mes_destino`, `lote_id` |
| DrError | `dr_error` | Error con puntos copiados de la gravedad |
| DrPuntajeCriterio | `dr_puntaje_criterio` | UNIQUE (fecha, funcionario, criterio) |
| DrPeriodo | `dr_periodo` | Período de premio y/o encuesta (ABIERTO / CERRADO / APROBADO) |
| DrResultadoPremio | `dr_resultado_premio` | UNIQUE (periodo, funcionario) y UNIQUE `bono_id` |
| DrLiquidacionPendiente | `dr_liquidacion_pendiente` | Borrador de liquidación desactualizado por DR; bloquea aprobarlo |
| DrParticipacion | `dr_participacion` | **Sin BaseModel.** Solo (periodo, funcionario) UNIQUE: «ya votó» |
| DrVotoAgregado | `dr_voto_agregado` | **Sin BaseModel.** Suma por (periodo, evaluado, pregunta) UNIQUE; `datos_cifrados` mientras está abierto |
| DrRespuestaTexto | `dr_respuesta_texto` | **Sin BaseModel.** Texto libre sin autor ni hora |

## RRHH — Funciones y Tareas (`rrhh/funciones-tareas/`) — 9

Tablas con prefijo `ft_`, migración `1793042064365-FuncionesTareas` (rama `feat-funciones-tareas`). Todas heredan `BaseModel`. Enums en `ft.enums.ts`. → [domains/rrhh-funciones-tareas.md](../domains/rrhh-funciones-tareas.md).

| Entidad | Tabla | Notas |
|---|---|---|
| FtFuncion | `ft_funcion` | Función general (cargo) o específica (funcionario): exactamente uno, CHECK `CHK_ft_funcion_duenio` |
| FtPlantillaTarea | `ft_plantilla_tarea` | Plantilla SIMPLE/CHECKLIST: alcance (cargo+turno · funcionario · grupo DR), `reemplaza_plantilla_id`, recurrencia, ancla/ventana, evidencia, verificador, tipo de falta sugerido |
| FtPlantillaItem / FtReglaAviso | `ft_plantilla_item` / `ft_regla_aviso` | Ítems del checklist; reglas de aviso (momento, minutos, nivel 1–3, canal APP/WHATSAPP/AMBOS/GERENTE) |
| FtTarea / FtTareaItem | `ft_tarea` / `ft_tarea_item` | Instancia con snapshot de título/ítems. UNIQUE (plantilla, funcionario, fecha, evento_ref) = idempotencia del motor |
| FtConfig | `ft_config` | clave/valor (UNIQUE clave): interruptor `activo`, intervalo, reincidencia, canales, tope de foto, lock y último tick |
| FtAvisoEnviado | `ft_aviso_enviado` | UNIQUE `clave` `ft:<tarea>:<momento>:<nivel>` insertada antes de enviar (dedupe) |
| FtPropuestaFalta | `ft_propuesta_falta` | Nivel 3: propuesta PENDIENTE/REGISTRADA/DESCARTADA (nunca crea `dr_falta`) |

## IA (`ia/`) — 2

| Entidad | Notas |
|---|---|
| IaPromptConfig | Configuración de prompts de IA |
| IaPromptSugerencia | Sugerencias de prompts |

## Sistema (`sistema/`) — 1

| Entidad | Notas |
|---|---|
| Empresa | Singleton: datos + branding + fiscal |

## Shared (`shared/`) — 1

| Entidad | Notas |
|---|---|
| Adjunto | Adjunto polimórfico vinculable a cualquier entidad |

## Top-level — 2

| Entidad | Notas |
|---|---|
| BaseModel (`base.entity.ts`) | **Abstracta** — base de todas las entidades |
| Printer (`printer.entity.ts`) | epson / star / thermal |

## Listas programáticas

Lista completa en `getEntitiesList()` de `src/app/database/database.config.ts`. Para verificar el conteo: `find src/app/database/entities -name '*.entity.ts' | wc -l`.

---

## Entidades nuevas 2026-07 (por dominio)

- **facturacion/**: `Timbrado`, `TimbradoDetalle`, `Factura`, `FacturaItem`, `FacturaPlantilla`, `FacturacionConfig`. → [domains/facturacion.md](../domains/facturacion.md).
- **pedidos-online/**: `PedidoOnline`, `PedidoOnlineItem`, `CuentaCliente`, `ZonaDelivery`, `TiendaOnlineConfig`, `CustomerRefreshToken`, `CodigoOtp`, `Totem` (tabla `totems`, canal TOTEM; suma a `PedidoOnline` `totem_id`, `turno`, `fecha_turno`, `consumo`, `ruc`, `razon_social`, `clave_idempotencia` y a `TiendaOnlineConfig` `permite_totem`, `totem_sugeridos`, `ocultar_sin_stock`, `listo_desde_kds`; migraciones `TotemAutoatencion` y `TotemFase2`). F8 suma a `PedidoOnline` `pago_modalidad`, `pago_moneda_id`, `vuelto_para`, `pago_cotizacion`, `pago_observacion` y a `TiendaOnlineConfig` `metodos_pago` (migración `TiendaPagoMoneda`). F9 suma a `PedidoOnline` `cancelacion_solicitada_en`, `cancelacion_motivo`, `cancelacion_respuesta` y a `TiendaOnlineConfig` `whatsapp_proveedor`, `telefono_contacto` (migración `TiendaDetallePedido`). → [domains/pedidos-online.md](../domains/pedidos-online.md).
- **ventas/**: `CobroParcial`, `CobroParcialItem` (+ cache `VentaItem.montoCubierto`, `PagoDetalle.cobroParcialId`). → [domains/ventas-pdv.md](../domains/ventas-pdv.md).
- **financiero/**: `GastoCaja`, `EgresoCaja` (+ `ConteoDetalle.monto`, `Caja.motivoAjuste`).
- **auth/**: `DeviceAuthCode` (login por QR).
- **rrhh/**: `FuncionarioRostro` (+ `Asistencia.metodoRegistro`/`similitudFacial`, `Empresa` geocerca). → [domains/rrhh-asistencia-facial.md](../domains/rrhh-asistencia-facial.md).
- **productos/**: flags `Producto.disponibleOnline`/`pausadoOnline`, `Compra.simplificada`, `PrecioVenta.recetaPresentacion`, `Presentacion.imageUrl`, `Sabor.imageUrl`.
- **financiero/**: `MovimientoCliente.anulado`.

## Entidades nuevas 2026-10/11 (por dominio)

- **financiero/**: `MaquinaPosRegla`, `ConciliacionPos` (#320, PR #321) + columnas POS (medio, retenciones, `auto_acreditar`, `pagos_detalles.medio_pos`); `MovimientoCliente.liquidacionItemId` (liquidación de consumos CPC). → [domains/financiero-bancos-pos.md](../domains/financiero-bancos-pos.md).
- **compras/**: `CompraItemClase` (#362) + `clase_id` en producto/subfamilia/compras_detalles, snapshot de costo en `CompraDetalle` (#363). → [domains/compras-cpp.md](../domains/compras-cpp.md).
- **sistema/**: `TicketDiseno`, `TicketDisenoHistorial` (#374), además de `Empresa` y `MenuConfig`. → [domains/tickets-impresos.md](../domains/tickets-impresos.md).
- **auth/** tiene 4: `LoginSession`, `RefreshToken`, `DeviceAuthCode`, `PasswordResetToken`. **musica/** (11) y **notificaciones/** (5) no tienen sección arriba: ver [domains/musica-ambiental.md](../domains/musica-ambiental.md).
- Conteo por carpeta (2026-12-01): rrhh 63 (incluye disciplina 19 y funciones-tareas 9), financiero 43, productos 33, ventas 26, compras 13, musica 11, personas 9, pedidos-online 7, facturacion 6, notificaciones 5, auth 4, sistema 4, ia 2, personalizacion 2, shared 1, raíz 2 (`base`, `printer`). Los encabezados de las secciones de arriba conservan el conteo de su fecha.

