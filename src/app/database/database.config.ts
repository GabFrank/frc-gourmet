import { DataSource, DataSourceOptions } from 'typeorm';
import * as path from 'path';
import * as electron from 'electron';

// Import all entities
import { Printer } from './entities/printer.entity';
import { Persona } from './entities/personas/persona.entity';
import { Usuario } from './entities/personas/usuario.entity';
import { Role } from './entities/personas/role.entity';
import { UsuarioRole } from './entities/personas/usuario-role.entity';
import { TipoCliente } from './entities/personas/tipo-cliente.entity';
import { Cliente } from './entities/personas/cliente.entity';
import { Convenio } from './entities/personas/convenio.entity';
import { Permission } from './entities/personas/permission.entity';
import { RolePermission } from './entities/personas/role-permission.entity';
import { LoginSession } from './entities/auth/login-session.entity';
import { RefreshToken } from './entities/auth/refresh-token.entity';
import { DeviceAuthCode } from './entities/auth/device-auth-code.entity';
import { PasswordResetToken } from './entities/auth/password-reset-token.entity';
import { Adjunto } from './entities/shared/adjunto.entity';

// Notificaciones (Email + WhatsApp)
import { ConfiguracionNotificacion } from './entities/notificaciones/configuracion-notificacion.entity';
import { EventoNotificacion } from './entities/notificaciones/evento-notificacion.entity';
import { ReceptorNotificacion } from './entities/notificaciones/receptor-notificacion.entity';
import { SuscripcionNotificacion } from './entities/notificaciones/suscripcion-notificacion.entity';
import { LogNotificacion } from './entities/notificaciones/log-notificacion.entity';
import { MusicaSemilla } from './entities/musica/musica-semilla.entity';
import { MusicaTrack } from './entities/musica/musica-track.entity';
import { MusicaVeto } from './entities/musica/musica-veto.entity';
import { BloqueProgramacion } from './entities/musica/bloque-programacion.entity';
import { PlanProgramacion } from './entities/musica/plan-programacion.entity';
import { PlanBloque } from './entities/musica/plan-bloque.entity';
import { TrackLog } from './entities/musica/track-log.entity';
import { MusicaFeedback } from './entities/musica/musica-feedback.entity';
import { MusicaEstilo } from './entities/musica/musica-estilo.entity';
import { MusicaEstiloAlias } from './entities/musica/musica-estilo-alias.entity';
import { BloqueEstiloMezcla } from './entities/musica/bloque-estilo-mezcla.entity';

// RRHH entities
import { ConfiguracionRrhh } from './entities/rrhh/configuracion-rrhh.entity';
import { Cargo } from './entities/rrhh/cargo.entity';
import { Funcionario } from './entities/rrhh/funcionario.entity';
import { HistoricoCargo } from './entities/rrhh/historico-cargo.entity';
import { HistoricoSalario } from './entities/rrhh/historico-salario.entity';
import { FuncionarioDocumento } from './entities/rrhh/funcionario-documento.entity';
import { FuncionarioFicha } from './entities/rrhh/funcionario-ficha.entity';
import { SolicitudRrhh } from './entities/rrhh/solicitudes/solicitud-rrhh.entity';
import { SolicitudMensaje } from './entities/rrhh/solicitudes/solicitud-mensaje.entity';
import { Turno } from './entities/rrhh/turno.entity';
import { FuncionarioTurno } from './entities/rrhh/funcionario-turno.entity';
import { Asistencia } from './entities/rrhh/asistencia.entity';
import { FuncionarioRostro } from './entities/rrhh/funcionario-rostro.entity';
import { Penalizacion } from './entities/rrhh/penalizacion.entity';
// RRHH - Disciplina y Reconocimiento (tablas dr_*)
import { DrGrupo } from './entities/rrhh/disciplina/dr-grupo.entity';
import { DrGrupoMiembro } from './entities/rrhh/disciplina/dr-grupo-miembro.entity';
import { DrTipoFalta } from './entities/rrhh/disciplina/dr-tipo-falta.entity';
import { DrChecklistItem } from './entities/rrhh/disciplina/dr-checklist-item.entity';
import { DrGravedad } from './entities/rrhh/disciplina/dr-gravedad.entity';
import { DrTipoError } from './entities/rrhh/disciplina/dr-tipo-error.entity';
import { DrPremio } from './entities/rrhh/disciplina/dr-premio.entity';
import { DrCriterio } from './entities/rrhh/disciplina/dr-criterio.entity';
import { DrEncuesta } from './entities/rrhh/disciplina/dr-encuesta.entity';
import { DrEncuestaPregunta } from './entities/rrhh/disciplina/dr-encuesta-pregunta.entity';
import { DrFalta } from './entities/rrhh/disciplina/dr-falta.entity';
import { DrError } from './entities/rrhh/disciplina/dr-error.entity';
import { DrPuntajeCriterio } from './entities/rrhh/disciplina/dr-puntaje-criterio.entity';
import { DrPeriodo } from './entities/rrhh/disciplina/dr-periodo.entity';
import { DrResultadoPremio } from './entities/rrhh/disciplina/dr-resultado-premio.entity';
import { DrParticipacion } from './entities/rrhh/disciplina/dr-participacion.entity';
import { DrVotoAgregado } from './entities/rrhh/disciplina/dr-voto-agregado.entity';
import { DrEncuestaParticipante } from './entities/rrhh/disciplina/dr-encuesta-participante.entity';
import { DrPeriodoParticipante } from './entities/rrhh/disciplina/dr-periodo-participante.entity';
import { DrRespuestaTexto } from './entities/rrhh/disciplina/dr-respuesta-texto.entity';
import { DrLiquidacionPendiente } from './entities/rrhh/disciplina/dr-liquidacion-pendiente.entity';
// RRHH - Funciones y Tareas (tablas ft_*)
import { FtFuncion } from './entities/rrhh/funciones-tareas/ft-funcion.entity';
import { FtPlantillaTarea } from './entities/rrhh/funciones-tareas/ft-plantilla-tarea.entity';
import { FtPlantillaItem } from './entities/rrhh/funciones-tareas/ft-plantilla-item.entity';
import { FtReglaAviso } from './entities/rrhh/funciones-tareas/ft-regla-aviso.entity';
import { FtTarea } from './entities/rrhh/funciones-tareas/ft-tarea.entity';
import { FtTareaItem } from './entities/rrhh/funciones-tareas/ft-tarea-item.entity';
import { FtConfig } from './entities/rrhh/funciones-tareas/ft-config.entity';
import { FtAvisoEnviado } from './entities/rrhh/funciones-tareas/ft-aviso-enviado.entity';
import { FtPropuestaFalta } from './entities/rrhh/funciones-tareas/ft-propuesta-falta.entity';
import { Feriado } from './entities/rrhh/feriado.entity';
import { HoraExtra } from './entities/rrhh/hora-extra.entity';
import { Vale } from './entities/rrhh/vale.entity';
import { MotivoVale } from './entities/rrhh/motivo-vale.entity';
import { LiquidacionSueldo } from './entities/rrhh/liquidacion-sueldo.entity';
import { LiquidacionItem } from './entities/rrhh/liquidacion-item.entity';
import { LiquidacionConcepto } from './entities/rrhh/liquidacion-concepto.entity';
import { Bono } from './entities/rrhh/bono.entity';
import { Aguinaldo } from './entities/rrhh/aguinaldo.entity';
import { AguinaldoPago } from './entities/rrhh/aguinaldo-pago.entity';
import { Vacacion } from './entities/rrhh/vacacion.entity';
import { VacacionPeriodo } from './entities/rrhh/vacacion-periodo.entity';
import { VacacionVenta } from './entities/rrhh/vacacion-venta.entity';
import { LiquidacionFinal } from './entities/rrhh/liquidacion-final.entity';
import { LiquidacionFinalItem } from './entities/rrhh/liquidacion-final-item.entity';
// RRHH Fase 6 - Comisiones
import { ReglaComision } from './entities/rrhh/regla-comision.entity';
import { ReglaComisionProducto } from './entities/rrhh/regla-comision-producto.entity';
import { ReglaComisionRequisito } from './entities/rrhh/regla-comision-requisito.entity';
import { FuncionarioReglaComision } from './entities/rrhh/funcionario-regla-comision.entity';
import { EquipoComision } from './entities/rrhh/equipo-comision.entity';
import { EquipoComisionMiembro } from './entities/rrhh/equipo-comision-miembro.entity';
import { EquipoComisionRegla } from './entities/rrhh/equipo-comision-regla.entity';
import { LiquidacionComision } from './entities/rrhh/liquidacion-comision.entity';
import { LiquidacionComisionItem } from './entities/rrhh/liquidacion-comision-item.entity';
// RRHH Fase 8 - Notificaciones
import { NotificacionRrhh } from './entities/rrhh/notificacion-rrhh.entity';

import { Moneda } from './entities/financiero/moneda.entity';
import { TipoPrecio } from './entities/financiero/tipo-precio.entity';

// Import productos entities
import { Familia } from './entities/productos/familia.entity';
import { Subfamilia } from './entities/productos/subfamilia.entity';
import { Producto } from './entities/productos/producto.entity';
import { Presentacion } from './entities/productos/presentacion.entity';
import { CodigoBarra } from './entities/productos/codigo-barra.entity';
import { PrecioVenta } from './entities/productos/precio-venta.entity';
import { PrecioCosto } from './entities/productos/precio-costo.entity';
import { Receta } from './entities/productos/receta.entity';
import { RecetaIngrediente } from './entities/productos/receta-ingrediente.entity';
import { Adicional } from './entities/productos/adicional.entity';
import { RecetaAdicionalVinculacion } from './entities/productos/receta-adicional-vinculacion.entity';
import { RecetaIngredienteIntercambiable } from './entities/productos/receta-ingrediente-intercambiable.entity';
import { RecetaMaterial } from './entities/productos/receta-material.entity';
import { RecetaFase } from './entities/productos/receta-fase.entity';
import { RecetaFaseIngrediente } from './entities/productos/receta-fase-ingrediente.entity';
import { Observacion } from './entities/productos/observacion.entity';
import { ProductoObservacion } from './entities/productos/producto-observacion.entity';
import { TamanhoPizza } from './entities/productos/tamanho-pizza.entity';
import { SaborPizza } from './entities/productos/sabor-pizza.entity';
import { EnsambladoPizza } from './entities/productos/ensamblado-pizza.entity';
import { EnsambladoPizzaSabor } from './entities/productos/ensamblado-pizza-sabor.entity';
import { Produccion } from './entities/productos/produccion.entity';
import { ProduccionIngrediente } from './entities/productos/produccion-ingrediente.entity';
import { StockMovimiento } from './entities/productos/stock-movimiento.entity';
import { Combo } from './entities/productos/combo.entity';
import { ComboProducto } from './entities/productos/combo-producto.entity';
import { Promocion } from './entities/productos/promocion.entity';
import { PromocionPresentacion } from './entities/productos/promocion-presentacion.entity';
import { ConversionMoneda } from './entities/productos/conversion-moneda.entity';
import { ConfiguracionMonetaria } from './entities/productos/configuracion-monetaria.entity';
// ✅ NUEVAS ENTIDADES PARA ARQUITECTURA CON VARIACIONES
import { Sabor } from './entities/productos/sabor.entity';
import { RecetaPresentacion } from './entities/productos/receta-presentacion.entity';

// Import new financial entities
import { MonedaBillete } from './entities/financiero/moneda-billete.entity';
import { Dispositivo } from './entities/financiero/dispositivo.entity';
import { Conteo } from './entities/financiero/conteo.entity';
import { ConteoDetalle } from './entities/financiero/conteo-detalle.entity';
import { Caja } from './entities/financiero/caja.entity';
import { CajaMoneda } from './entities/financiero/caja-moneda.entity';
import { MonedaCambio } from './entities/financiero/moneda-cambio.entity';

// Caja Mayor entities
import { CajaMayor } from './entities/financiero/caja-mayor.entity';
import { CajaMayorSaldo } from './entities/financiero/caja-mayor-saldo.entity';
import { CajaMayorMovimiento } from './entities/financiero/caja-mayor-movimiento.entity';
import { CajaMayorConfiguracion } from './entities/financiero/caja-mayor-configuracion.entity';
import { GastoCategoria } from './entities/financiero/gasto-categoria.entity';
import { Gasto } from './entities/financiero/gasto.entity';
import { RetiroCaja } from './entities/financiero/retiro-caja.entity';
import { RetiroCajaDetalle } from './entities/financiero/retiro-caja-detalle.entity';
import { GastoCaja } from './entities/financiero/gasto-caja.entity';
import { EgresoCaja } from './entities/financiero/egreso-caja.entity';
import { GastoDetalle } from './entities/financiero/gasto-detalle.entity';

// Banking entities (Fase 2)
import { CuentaBancaria } from './entities/financiero/cuenta-bancaria.entity';
import { CuentaBancariaDestino } from './entities/financiero/cuenta-bancaria-destino.entity';
import { MaquinaPos } from './entities/financiero/maquina-pos.entity';
import { AcreditacionPos } from './entities/financiero/acreditacion-pos.entity';
import { MaquinaPosRegla } from './entities/financiero/maquina-pos-regla.entity';
import { ConciliacionPos } from './entities/financiero/conciliacion-pos.entity';
import { MovimientoBancario } from './entities/financiero/movimiento-bancario.entity';

// Compras + CuentasPorPagar (Fase 3)
import { CompraCategoria } from './entities/compras/compra-categoria.entity';
import { CompraCuota } from './entities/compras/compra-cuota.entity';
import { CuentaPorPagar } from './entities/financiero/cuenta-por-pagar.entity';
import { CuentaPorPagarCuota } from './entities/financiero/cuenta-por-pagar-cuota.entity';

// CuentasPorCobrar + MovimientosCliente (Fase 7)
import { CuentaPorCobrar } from './entities/financiero/cuenta-por-cobrar.entity';
import { CuentaPorCobrarCuota } from './entities/financiero/cuenta-por-cobrar-cuota.entity';
import { CobroConsolidado } from './entities/financiero/cobro-consolidado.entity';
import { CobroConsolidadoDetalle } from './entities/financiero/cobro-consolidado-detalle.entity';
import { PagoConsolidado } from './entities/financiero/pago-consolidado.entity';
import { PagoConsolidadoDetalle } from './entities/financiero/pago-consolidado-detalle.entity';
import { PagoCuotaCppDetalle } from './entities/financiero/pago-cuota-cpp-detalle.entity';
import { MovimientoCliente } from './entities/financiero/movimiento-cliente.entity';

// Entradas Varias + Operaciones Financieras (caja mayor)
import { EntradaVariaCategoria } from './entities/financiero/entrada-varia-categoria.entity';
import { EntradaVaria } from './entities/financiero/entrada-varia.entity';
import { OperacionFinancieraCategoria } from './entities/financiero/operacion-financiera-categoria.entity';
import { OperacionFinanciera } from './entities/financiero/operacion-financiera.entity';

// Chequeras + Cheques (banking)
import { Chequera } from './entities/financiero/chequera.entity';
import { Cheque } from './entities/financiero/cheque.entity';

// Personalización
import { DashboardShortcut } from './entities/personalizacion/dashboard-shortcut.entity';
import { OnboardingTaskOverride } from './entities/personalizacion/onboarding-task-override.entity';

// Sistema (config global)
import { Empresa } from './entities/sistema/empresa.entity';
import { MenuConfig } from './entities/sistema/menu-config.entity';
import { TicketDiseno } from './entities/sistema/ticket-diseno.entity';
import { TicketDisenoHistorial } from './entities/sistema/ticket-diseno-historial.entity';

// Import compras entities
import { Proveedor } from './entities/compras/proveedor.entity';
import { Pago } from './entities/compras/pago.entity';
import { PagoDetalle } from './entities/compras/pago-detalle.entity';
import { Compra } from './entities/compras/compra.entity';
import { CompraDetalle } from './entities/compras/compra-detalle.entity';
import { ProveedorProducto } from './entities/compras/proveedor-producto.entity';
import { FormasPago } from './entities/compras/forma-pago.entity';
import { DocumentoCompraImportado } from './entities/compras/documento-compra-importado.entity';
import { OcrAliasProveedor } from './entities/compras/ocr-alias-proveedor.entity';
import { OcrAliasProducto } from './entities/compras/ocr-alias-producto.entity';
import { CompraItemClase } from './entities/compras/compra-item-clase.entity';

// IA Prompt config
import { IaPromptConfig } from './entities/ia/ia-prompt-config.entity';
import { IaPromptSugerencia } from './entities/ia/ia-prompt-sugerencia.entity';

// Migrations baseline + futuras

// Import new PDV entities
import { PrecioDelivery } from './entities/ventas/precio-delivery.entity';
import { Delivery } from './entities/ventas/delivery.entity';
import { Venta } from './entities/ventas/venta.entity';
import { VentaItem } from './entities/ventas/venta-item.entity';
import { VentaItemObservacion } from './entities/ventas/venta-item-observacion.entity';
import { VentaItemAdicional } from './entities/ventas/venta-item-adicional.entity';
import { VentaItemIngredienteModificacion } from './entities/ventas/venta-item-ingrediente-modificacion.entity';
import { PdvGrupoCategoria } from './entities/ventas/pdv-grupo-categoria.entity';
import { PdvCategoria } from './entities/ventas/pdv-categoria.entity';
import { PdvCategoriaItem } from './entities/ventas/pdv-categoria-item.entity';
import { PdvItemProducto } from './entities/ventas/pdv-item-producto.entity';
import { PdvConfig } from './entities/ventas/pdv-config.entity';
// Import new entities for Mesas, Reservas, and Comandas
import { PdvMesa } from './entities/ventas/pdv-mesa.entity';
import { Reserva } from './entities/ventas/reserva.entity';
import { Comanda } from './entities/ventas/comanda.entity';
import { ComandaItem } from './entities/ventas/comanda-item.entity';
import { KdsPantalla } from './entities/ventas/kds-pantalla.entity';
import { Sector } from './entities/ventas/sector.entity';
import { SectorImpresora } from './entities/ventas/sector-impresora.entity';
import { ProductoSector } from './entities/productos/producto-sector.entity';
// Migrations
import { Baseline1778378410416 } from './migrations/1778378410416-Baseline';
import { BaselinePostgres1778380893207 } from './migrations/1778380893207-BaselinePostgres';
import { AddDispositivoIdToTrackedEntities1778390000000 } from './migrations/1778390000000-AddDispositivoIdToTrackedEntities';
import { AddOnboardingTaskOverrides1778400000000 } from './migrations/1778400000000-AddOnboardingTaskOverrides';
import { AddEmpresa1778500000000 } from './migrations/1778500000000-AddEmpresa';
import { AddMustChangePasswordToUsuario1778600000000 } from './migrations/1778600000000-AddMustChangePasswordToUsuario';
import { AddPrecioVentaVigencia1778700000000 } from './migrations/1778700000000-AddPrecioVentaVigencia';
import { AddBuffetPorPeso1778800000000 } from './migrations/1778800000000-AddBuffetPorPeso';
import { AddBalanzaConfigToPdvConfig1778900000000 } from './migrations/1778900000000-AddBalanzaConfigToPdvConfig';
import { AddSistemaDocumentos1779000000000 } from './migrations/1779000000000-AddSistemaDocumentos';
import { AddRequiereComandaToProducto1779100000000 } from './migrations/1779100000000-AddRequiereComandaToProducto';
import { AddPrinterTicketToDispositivo1779200000000 } from './migrations/1779200000000-AddPrinterTicketToDispositivo';
import { AddDestinoToGasto1779300000000 } from './migrations/1779300000000-AddDestinoToGasto';
import { AddCuentaBancariaToLiquidacionSueldo1779400000000 } from './migrations/1779400000000-AddCuentaBancariaToLiquidacionSueldo';
import { AddConveniosCobroConsolidado1779500000000 } from './migrations/1779500000000-AddConveniosCobroConsolidado';
import { AddPagoConsolidado1787169888415 } from './migrations/1787169888415-AddPagoConsolidado';
import { DeliveryCostoRepartidorYConfig1787564255118 } from './migrations/1787564255118-DeliveryCostoRepartidorYConfig';
import { DeliveryRepartidorEtapa1787602817736 } from './migrations/1787602817736-DeliveryRepartidorEtapa';
import { VentaCanalOrigen1787603993308 } from './migrations/1787603993308-VentaCanalOrigen';
import { ZonaDeliveryPoligono1787605293739 } from './migrations/1787605293739-ZonaDeliveryPoligono';
import { MostrarEnNombreVariacion1787616860074 } from './migrations/1787616860074-MostrarEnNombreVariacion';
import { DireccionDeliveryOpcional1787668984617 } from './migrations/1787668984617-DireccionDeliveryOpcional';
import { DeliveryModoRetiro1787677459724 } from './migrations/1787677459724-DeliveryModoRetiro';
import { PdvConfigTerminalAjena1787842650376 } from './migrations/1787842650376-PdvConfigTerminalAjena';
import { PagoDetalleDestinoAcreditacion1787842699124 } from './migrations/1787842699124-PagoDetalleDestinoAcreditacion';
import { CobroConsolidadoCpc1787848148246 } from './migrations/1787848148246-CobroConsolidadoCpc';
import { BackfillZonaDeliveryPedidosOnline1787877249492 } from './migrations/1787877249492-BackfillZonaDeliveryPedidosOnline';
import { AddPagoCuotaCppDetalle1785320463398 } from './migrations/1785320463398-AddPagoCuotaCppDetalle';
import { AddEgresoCajaToPagoCuotaDetalle1785335253817 } from './migrations/1785335253817-AddEgresoCajaToPagoCuotaDetalle';
import { AddVacacionVentas1779600000000 } from './migrations/1779600000000-AddVacacionVentas';
import { AddCuentaBancariaToPagosCobros1779700000000 } from './migrations/1779700000000-AddCuentaBancariaToPagosCobros';
import { AddCotizacionBancariaToPagosCobros1779800000000 } from './migrations/1779800000000-AddCotizacionBancariaToPagosCobros';
import { AddKdsToComandaItem1780000000000 } from './migrations/1780000000000-AddKdsToComandaItem';
import { AddGastoCaja1783025751400 } from './migrations/1783025751400-AddGastoCaja';
import { AddMontoToConteoDetalle1783173960142 } from './migrations/1783173960142-AddMontoToConteoDetalle';
import { AddDeviceAuthCodes1783088331915 } from './migrations/1783088331915-AddDeviceAuthCodes';
import { AddKdsPantalla1780100000000 } from './migrations/1780100000000-AddKdsPantalla';
import { AddOrigenToRetiroCaja1780200000000 } from './migrations/1780200000000-AddOrigenToRetiroCaja';
import { AddConteoToCajaMayorMovimiento1780300000000 } from './migrations/1780300000000-AddConteoToCajaMayorMovimiento';
import { AddRecetaPreparacion1780400000000 } from './migrations/1780400000000-AddRecetaPreparacion';
import { AddOcuparMesaAlVincularComanda1780500000000 } from './migrations/1780500000000-AddOcuparMesaAlVincularComanda';
import { AddFacturacion1782519234187 } from './migrations/1782519234187-AddFacturacion';
import { AddFacturacionConfig1782519876542 } from './migrations/1782519876542-AddFacturacionConfig';
import { AddTipoToSector1782860367433 } from './migrations/1782860367433-AddTipoToSector';
import { AddOnlineFieldsToProducto1783520460210 } from './migrations/1783520460210-AddOnlineFieldsToProducto';
import { AddCuentasClienteYOtp1783520460211 } from './migrations/1783520460211-AddCuentasClienteYOtp';
import { AddPedidosOnline1783520460212 } from './migrations/1783520460212-AddPedidosOnline';
import { AddTiendaConfigYCustomerRefresh1783525141550 } from './migrations/1783525141550-AddTiendaConfigYCustomerRefresh';
import { CuentaClienteTelefonoNullable1783740826975 } from './migrations/1783740826975-CuentaClienteTelefonoNullable';
import { AddUbicacionPedidoOnline1783741165054 } from './migrations/1783741165054-AddUbicacionPedidoOnline';
import { AddCobroParcialPorItems1783805921597 } from './migrations/1783805921597-AddCobroParcialPorItems';
import { AddReconocimientoFacial1783808912909 } from './migrations/1783808912909-AddReconocimientoFacial';
import { AddUbicacionEmpresa1783915694893 } from './migrations/1783915694893-AddUbicacionEmpresa';
import { AddNotificaciones1782606189440 } from './migrations/1782606189440-AddNotificaciones';
import { AddWhatsappCierreCajaConfig1783975019373 } from './migrations/1783975019373-AddWhatsappCierreCajaConfig';
import { ReclasificarMovimientosAcreditacionPos1784049746457 } from './migrations/1784049746457-ReclasificarMovimientosAcreditacionPos';
import { AddMotivoAjusteToCaja1784316132819 } from './migrations/1784316132819-AddMotivoAjusteToCaja';
import { AddLiquidacionIdToCpcCuota1784554795703 } from './migrations/1784554795703-AddLiquidacionIdToCpcCuota';
import { AddNeteoDeudasLiquidacionFinal1784555556082 } from './migrations/1784555556082-AddNeteoDeudasLiquidacionFinal';
import { AddSimplificadaToCompra1784652193704 } from './migrations/1784652193704-AddSimplificadaToCompra';
import { AddEgresoCaja1784664715714 } from './migrations/1784664715714-AddEgresoCaja';
import { AddMenuConfig1784756065888 } from './migrations/1784756065888-AddMenuConfig';
import { AddAnuladoToMovimientoCliente1784136362576 } from './migrations/1784136362576-AddAnuladoToMovimientoCliente';
import { AddMesaQrAutoservicio1785082533104 } from './migrations/1785082533104-AddMesaQrAutoservicio';
import { DropCheckTipoOperacionFinanciera1785170061312 } from './migrations/1785170061312-DropCheckTipoOperacionFinanciera';
import { AddCuentasBancariasOrdenCajaMayorConfig1785170062316 } from './migrations/1785170062316-AddCuentasBancariasOrdenCajaMayorConfig';
import { MusicaAmbiental1786378422682 } from './migrations/1786378422682-MusicaAmbiental';
import { MusicaOpcionesAvanzadas1786383979096 } from './migrations/1786383979096-MusicaOpcionesAvanzadas';
import { MusicaCatalogoEstilos1786475808081 } from './migrations/1786475808081-MusicaCatalogoEstilos';
import { MusicaClasificacionSemantica1786563231306 } from './migrations/1786563231306-MusicaClasificacionSemantica';
import { MusicaPreferenciaEstilo1786804287491 } from './migrations/1786804287491-MusicaPreferenciaEstilo';
import { ProductoConfigVariacion1787063450518 } from './migrations/1787063450518-ProductoConfigVariacion';
import { IndicesRucYReconciliarMesas1787255528889 } from './migrations/1787255528889-IndicesRucYReconciliarMesas';
import { InicioJornadaHora1787563118200 } from './migrations/1787563118200-InicioJornadaHora';
import { AddSeqToVenta1789151316209 } from './migrations/1789151316209-AddSeqToVenta';
import { AddSeqToPdvMesa1789151316210 } from './migrations/1789151316210-AddSeqToPdvMesa';
import { AddSeqToComanda1789151316211 } from './migrations/1789151316211-AddSeqToComanda';
import { CuentasBancariasDestinoHibrido1789586966573 } from './migrations/1789586966573-CuentasBancariasDestinoHibrido';
import { ProveedorCuentaBancariaDefault1789587015222 } from './migrations/1789587015222-ProveedorCuentaBancariaDefault';
import { PagoConsolidadoDetalleCuentaDestino1789587032713 } from './migrations/1789587032713-PagoConsolidadoDetalleCuentaDestino';
import { MovimientoBancarioCuentaDestino1789587049751 } from './migrations/1789587049751-MovimientoBancarioCuentaDestino';
import { CajaUnicaAbiertaPorDispositivo1790617935368 } from './migrations/1790617935368-CajaUnicaAbiertaPorDispositivo';
import { DisciplinaReconocimiento1792785488053 } from './migrations/1792785488053-DisciplinaReconocimiento';
import { FuncionesTareas1793042064365 } from './migrations/1793042064365-FuncionesTareas';
import { AcreditacionesPosReglas1793110000000 } from './migrations/1793110000000-AcreditacionesPosReglas';
import { FichasCantina1793299117857 } from './migrations/1793299117857-FichasCantina';
import { CajaMayorMontosAmplios1793302813170 } from './migrations/1793302813170-CajaMayorMontosAmplios';
import { PdvTiposVenta1793381465964 } from './migrations/1793381465964-PdvTiposVenta';
import { TiendaOnlineSeguridad1793727680955 } from './migrations/1793727680955-TiendaOnlineSeguridad';
import { TiendaSeguimientoMesa1793727681955 } from './migrations/1793727681955-TiendaSeguimientoMesa';
import { TiendaIngresoClientes1793727682955 } from './migrations/1793727682955-TiendaIngresoClientes';
import { TiendaPagoOnline1793727683955 } from './migrations/1793727683955-TiendaPagoOnline';
import { TiendaCategorias1793727684955 } from './migrations/1793727684955-TiendaCategorias';
import { TiendaPersonalizarSabores1793727685955 } from './migrations/1793727685955-TiendaPersonalizarSabores';
import { TiendaPagoMoneda1793912540026 } from './migrations/1793912540026-TiendaPagoMoneda';
import { TiendaDetallePedido1793919146544 } from './migrations/1793919146544-TiendaDetallePedido';
import { TiendaTelefonoContactoCuenta1793995236513 } from './migrations/1793995236513-TiendaTelefonoContactoCuenta';
import { TiendaPagoProveedores1793998020104 } from './migrations/1793998020104-TiendaPagoProveedores';
import { TiendaVinculoCuentaCliente1794069224523 } from './migrations/1794069224523-TiendaVinculoCuentaCliente';
import { TiendaPagosMultiIcpay1794242488018 } from './migrations/1794242488018-TiendaPagosMultiIcpay';
import { TiendaAvisosPedido1794318252364 } from './migrations/1794318252364-TiendaAvisosPedido';
import { TiendaAvisosPreferenciaCuenta1794424012805 } from './migrations/1794424012805-TiendaAvisosPreferenciaCuenta';
import { TiendaFormaPagoOnlinePos1794427578823 } from './migrations/1794427578823-TiendaFormaPagoOnlinePos';
import { PedidoOnlineAviso } from './entities/pedidos-online/pedido-online-aviso.entity';
import { PagoOnlineEvento } from './entities/pedidos-online/pago-online-evento.entity';
import { TarjetaGuardada } from './entities/pedidos-online/tarjeta-guardada.entity';
import { ClasificacionItemsCompra1794356000000 } from './migrations/1794356000000-ClasificacionItemsCompra';
import { CompraDetalleSnapshotCosto1794700000000 } from './migrations/1794700000000-CompraDetalleSnapshotCosto';
import { MovimientoClienteLiquidacionItem1794800000000 } from './migrations/1794800000000-MovimientoClienteLiquidacionItem';
import { TiendaPagoDinelco1794900000000 } from './migrations/1794900000000-TiendaPagoDinelco';
import { TiendaTarjetaGuardada1795000000000 } from './migrations/1795000000000-TiendaTarjetaGuardada';
import { TicketDisenos1795200000000 } from './migrations/1795200000000-TicketDisenos';
import { AguinaldoSeparado1795300000000 } from './migrations/1795300000000-AguinaldoSeparado';
import { AguinaldoManualParcial1796200000000 } from './migrations/1796200000000-AguinaldoManualParcial';
import { FacturaNumeroUnico1797700000000 } from './migrations/1797700000000-FacturaNumeroUnico';
import { RedConveniosBase1795400000000 } from './migrations/1795400000000-RedConveniosBase';
import { RedEmpresaPar, RedClaveEntrante, RedEnvio, RedRecibido } from './entities/red/red-convenios.entity';
import { RedDeuda, RedDeudaEvento } from './entities/red/red-deuda.entity';
import { RedConveniosDeuda1795600000000 } from './migrations/1795600000000-RedConveniosDeuda';
import { RedDeudaMovimiento } from './entities/red/red-deuda-movimiento.entity';
import { RedCompensacion, RedCompensacionItem, RedCompensacionEvento } from './entities/red/red-compensacion.entity';
import { RedConveniosCompensacion1795750000000 } from './migrations/1795750000000-RedConveniosCompensacion';
import { RedConveniosMovimientos1795700000000 } from './migrations/1795700000000-RedConveniosMovimientos';
import { RedVinculo } from './entities/red/red-vinculo.entity';
import { RedConveniosVinculo1795800000000 } from './migrations/1795800000000-RedConveniosVinculo';
import { RedVenta, RedVentaDescuento, RedCierre, RedCierreAjuste, RedLimite } from './entities/red/red-venta.entity';
import { RedConveniosVenta1796000000000 } from './migrations/1796000000000-RedConveniosVenta';
import { RedConveniosDescuentoAvisado1796100000000 } from './migrations/1796100000000-RedConveniosDescuentoAvisado';
import { SolicitudesFuncionario1797604418835 } from './migrations/1797604418835-SolicitudesFuncionario';
import { TotemAutoatencion1795400000000 } from './migrations/1795400000000-TotemAutoatencion';
import { TotemFase21795500000000 } from './migrations/1795500000000-TotemFase2';
import { PagoJornalPdv1795800000000 } from './migrations/1795800000000-PagoJornalPdv';
import { AdicionalCobroEnteroFraccion1795900000000 } from './migrations/1795900000000-AdicionalCobroEnteroFraccion';
import { LiquidacionAprobacionAutomatica1795950000000 } from './migrations/1795950000000-LiquidacionAprobacionAutomatica';
import { VotacionesV21795600000000 } from './migrations/1795600000000-VotacionesV2';
import { CuentaCliente } from './entities/pedidos-online/cuenta-cliente.entity';
import { CuentaClienteVinculo } from './entities/pedidos-online/cuenta-cliente-vinculo.entity';
import { CodigoOtp } from './entities/pedidos-online/codigo-otp.entity';
import { ZonaDelivery } from './entities/pedidos-online/zona-delivery.entity';
import { PedidoOnline } from './entities/pedidos-online/pedido-online.entity';
import { FormaPagoOnline } from './entities/pedidos-online/forma-pago-online.entity';
import { PedidoOnlineItem } from './entities/pedidos-online/pedido-online-item.entity';
import { CustomerRefreshToken } from './entities/pedidos-online/customer-refresh-token.entity';
import { TiendaOnlineConfig } from './entities/pedidos-online/tienda-online-config.entity';
import { TiendaCategoria, TiendaCategoriaProducto } from './entities/pedidos-online/tienda-categoria.entity';
import { Totem } from './entities/pedidos-online/totem.entity';
// Atajo (accesos rápidos) entities
import { PdvAtajoGrupo } from './entities/ventas/pdv-atajo-grupo.entity';
import { PdvAtajoItem } from './entities/ventas/pdv-atajo-item.entity';
import { PdvAtajoGrupoItem } from './entities/ventas/pdv-atajo-grupo-item.entity';
import { PdvAtajoItemProducto } from './entities/ventas/pdv-atajo-item-producto.entity';
import { VentaItemSabor } from './entities/ventas/venta-item-sabor.entity';
import { CobroParcial } from './entities/ventas/cobro-parcial.entity';
import { CobroParcialItem } from './entities/ventas/cobro-parcial-item.entity';

// Facturacion entities (modulo de facturacion: pre-impreso, auto-impreso, electronica)
import { Timbrado } from './entities/facturacion/timbrado.entity';
import { TimbradoDetalle } from './entities/facturacion/timbrado-detalle.entity';
import { FacturaPlantilla } from './entities/facturacion/factura-plantilla.entity';
import { Factura } from './entities/facturacion/factura.entity';
import { FacturaItem } from './entities/facturacion/factura-item.entity';
import { FacturacionConfig } from './entities/facturacion/facturacion-config.entity';

/**
 * Override de conexion. F1.1: el caller (main.ts) lo construye leyendo
 * app-settings.database + keytar para password Postgres. Si no se pasa,
 * default = SQLite en `userData/frc-gourmet.db` (back compat).
 */
export interface DbConnectionOverride {
  type: 'sqlite' | 'postgres';
  // sqlite
  sqlitePath?: string; // 'default' o path absoluto
  // postgres
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string; // resuelto desde keytar antes de llegar aca
  schema?: string;
  ssl?: boolean;
}

/**
 * Get the configuration for TypeORM
 * @param userDataPath Path to store the database file
 * @param override     Si se pasa, define backend (sqlite custom o postgres)
 * @returns DataSourceOptions for TypeORM configuration
 */
export function getDataSourceOptions(
  userDataPath: string,
  override?: DbConnectionOverride,
): DataSourceOptions {
  const entities = getEntitiesList();
  const driverType: 'sqlite' | 'postgres' = override?.type === 'postgres' ? 'postgres' : 'sqlite';
  const sharedOptions = {
    entities,
    // F1.5: synchronize eliminado definitivamente. Toda nueva entity exige
    // migration generada con `npm run migration:generate`.
    // DatabaseService corre las migrations manualmente tras backup pre-migrate.
    synchronize: false,
    logging: process.env['NODE_ENV'] === 'development',
    migrations: getMigrations(driverType),
    migrationsRun: false,
    migrationsTableName: 'typeorm_migrations',
  };

  if (override?.type === 'postgres') {
    return {
      type: 'postgres',
      host: override.host || 'localhost',
      port: override.port || 5432,
      database: override.database || 'frc_gourmet',
      username: override.username || 'postgres',
      password: override.password || '',
      schema: override.schema,
      ssl: override.ssl,
      ...sharedOptions,
    } as DataSourceOptions;
  }

  // sqlite default o con path custom
  const dbPath =
    override?.sqlitePath && override.sqlitePath !== 'default'
      ? override.sqlitePath
      : path.join(userDataPath, 'frc-gourmet.db');
  return {
    type: 'sqlite',
    database: dbPath,
    ...sharedOptions,
  };
}

function getEntitiesList(): any[] {
  return [
      // Entity classes
      Printer,
      Persona,
      Usuario,
      Role,
      UsuarioRole,
      TipoCliente,
      Cliente,
      Convenio,
      Permission,
      RolePermission,
      LoginSession,
      RefreshToken,
      DeviceAuthCode,
      PasswordResetToken,
      // Pedidos online (web app)
      CuentaCliente,
      CuentaClienteVinculo,
      CodigoOtp,
      ZonaDelivery,
      PedidoOnline,
      FormaPagoOnline,
      PedidoOnlineAviso,
      PagoOnlineEvento,
      TarjetaGuardada,
      PedidoOnlineItem,
      CustomerRefreshToken,
      TiendaOnlineConfig,
      TiendaCategoria,
      TiendaCategoriaProducto,
      Totem,
      // Shared
      Adjunto,
      // Notificaciones (Email + WhatsApp)
      ConfiguracionNotificacion,
      EventoNotificacion,
      ReceptorNotificacion,
      SuscripcionNotificacion,
      LogNotificacion,
      // Musica ambiental (Spotify Connect)
      MusicaSemilla,
      MusicaTrack,
      MusicaVeto,
      BloqueProgramacion,
      PlanProgramacion,
      PlanBloque,
      TrackLog,
      MusicaFeedback,
      MusicaEstilo,
      MusicaEstiloAlias,
      BloqueEstiloMezcla,
      // RRHH entities
      ConfiguracionRrhh,
      Cargo,
      Funcionario,
      HistoricoCargo,
      HistoricoSalario,
      FuncionarioDocumento,
      FuncionarioFicha,
      SolicitudRrhh,
      SolicitudMensaje,
      Turno,
      FuncionarioTurno,
      Asistencia,
      FuncionarioRostro,
      Penalizacion,
      // Disciplina y Reconocimiento
      DrGrupo,
      DrGrupoMiembro,
      DrTipoFalta,
      DrChecklistItem,
      DrGravedad,
      DrTipoError,
      DrPremio,
      DrCriterio,
      DrEncuesta,
      DrEncuestaPregunta,
      DrFalta,
      DrError,
      DrPuntajeCriterio,
      DrPeriodo,
      DrResultadoPremio,
      DrParticipacion,
      DrVotoAgregado,
      DrEncuestaParticipante,
      DrPeriodoParticipante,
      DrRespuestaTexto,
      DrLiquidacionPendiente,
      // Funciones y Tareas
      FtFuncion,
      FtPlantillaTarea,
      FtPlantillaItem,
      FtReglaAviso,
      FtTarea,
      FtTareaItem,
      FtConfig,
      FtAvisoEnviado,
      FtPropuestaFalta,
      Feriado,
      HoraExtra,
      Vale,
      MotivoVale,
      LiquidacionSueldo,
      LiquidacionItem,
      LiquidacionConcepto,
      Bono,
      Aguinaldo,
      AguinaldoPago,
      Vacacion,
      VacacionPeriodo,
      VacacionVenta,
      LiquidacionFinal,
      LiquidacionFinalItem,
      // RRHH Fase 6 - Comisiones
      ReglaComision,
      ReglaComisionProducto,
      ReglaComisionRequisito,
      FuncionarioReglaComision,
      EquipoComision,
      EquipoComisionMiembro,
      EquipoComisionRegla,
      LiquidacionComision,
      LiquidacionComisionItem,
      // RRHH Fase 8 - Notificaciones
      NotificacionRrhh,
      // Financiero entities
      Moneda,
      TipoPrecio,
      MonedaBillete,
      Dispositivo,
      Conteo,
      ConteoDetalle,
      Caja,
      CajaMoneda,
      MonedaCambio,
      // Caja Mayor entities
      CajaMayor,
      CajaMayorSaldo,
      CajaMayorMovimiento,
      CajaMayorConfiguracion,
      GastoCategoria,
      Gasto,
      GastoDetalle,
      RetiroCaja,
      RetiroCajaDetalle,
      GastoCaja,
      EgresoCaja,
      // Banking (Fase 2)
      CuentaBancaria,
      CuentaBancariaDestino,
      MaquinaPos,
      AcreditacionPos,
      MaquinaPosRegla,
      ConciliacionPos,
      MovimientoBancario,
      // CuentasPorPagar (Fase 3)
      CompraCategoria,
      CompraCuota,
      CuentaPorPagar,
      CuentaPorPagarCuota,
      // CuentasPorCobrar + MovimientosCliente (Fase 7)
      CuentaPorCobrar,
      CuentaPorCobrarCuota,
      CobroConsolidado,
      CobroConsolidadoDetalle,
      PagoConsolidado,
      PagoConsolidadoDetalle,
      PagoCuotaCppDetalle,
      MovimientoCliente,
      // Entradas Varias + Operaciones Financieras + Chequeras + Cheques
      EntradaVariaCategoria,
      EntradaVaria,
      OperacionFinancieraCategoria,
      OperacionFinanciera,
      Chequera,
      Cheque,
      // Personalización
      DashboardShortcut,
      OnboardingTaskOverride,
      // Sistema (config global)
      Empresa,
      // Red de convenios entre empresas (#381)
      RedEmpresaPar,
      RedClaveEntrante,
      RedEnvio,
      RedRecibido,
      RedDeuda,
      RedDeudaEvento,
      RedDeudaMovimiento,
      RedCompensacion,
      RedCompensacionItem,
      RedCompensacionEvento,
      RedVinculo,
      RedVenta,
      RedVentaDescuento,
      RedCierre,
      RedCierreAjuste,
      RedLimite,
      MenuConfig,
      TicketDiseno,
      TicketDisenoHistorial,
      // Productos entities
      Familia,
      Subfamilia,
      Producto,
      Presentacion,
      CodigoBarra,
      PrecioVenta,
      PrecioCosto,
      Receta,
      RecetaIngrediente,
      Adicional,
      RecetaAdicionalVinculacion,
      RecetaIngredienteIntercambiable,
      RecetaMaterial,
      RecetaFase,
      RecetaFaseIngrediente,
      Observacion,
      ProductoObservacion,
      TamanhoPizza,
      SaborPizza,
      EnsambladoPizza,
      EnsambladoPizzaSabor,
      Produccion,
      ProduccionIngrediente,
      StockMovimiento,
      Combo,
      ComboProducto,
      Promocion,
      PromocionPresentacion,
      ConversionMoneda,
      ConfiguracionMonetaria,
      // ✅ NUEVAS ENTIDADES PARA VARIACIONES
      Sabor,
      RecetaPresentacion,
      // Compras entities
      Proveedor,
      Pago,
      PagoDetalle,
      Compra,
      CompraDetalle,
      ProveedorProducto,
      FormasPago,
      DocumentoCompraImportado,
      OcrAliasProveedor,
      OcrAliasProducto,
      CompraItemClase,
      // IA Prompt config + sugerencias
      IaPromptConfig,
      IaPromptSugerencia,
      // Ventas entities
      PrecioDelivery,
      Delivery,
      Venta,
      VentaItem,
      VentaItemObservacion,
      VentaItemAdicional,
      VentaItemIngredienteModificacion,
      // PDV entities
      PdvGrupoCategoria,
      PdvCategoria,
      PdvCategoriaItem,
      PdvItemProducto,
      PdvConfig,
      // Mesa, Reserva, and Comanda entities
      PdvMesa,
      Reserva,
      Comanda,
      ComandaItem,
      KdsPantalla,
      Sector,
      SectorImpresora,
      ProductoSector,
      // Atajo (accesos rápidos) entities
      PdvAtajoGrupo,
      PdvAtajoItem,
      PdvAtajoGrupoItem,
      PdvAtajoItemProducto,
      // VentaItem sabores (variaciones multi-sabor)
      VentaItemSabor,
      // Cobro parcial por items
      CobroParcial,
      CobroParcialItem,
      // Facturacion (modulo de facturacion)
      Timbrado,
      TimbradoDetalle,
      FacturaPlantilla,
      Factura,
      FacturaItem,
      FacturacionConfig,
  ];
}

/** Detecta si la app corre empaquetada (instalador) vs en dev. */
export function isPackagedApp(): boolean {
  if (process.env['ELECTRON_IS_PACKAGED'] === '1') return true;
  if (process.env['NODE_ENV'] === 'production') return true;
  try {
    // electron.app no existe en el renderer; sólo en el proceso principal.
    return !!(electron as any)?.app?.isPackaged;
  } catch {
    return false;
  }
}

/**
 * Lista de migraciones a ejecutar. Se importan acá para que el bundler las incluya.
 *
 * F1.4: la baseline difiere por driver porque `migration:generate` produce SQL
 * específico al driver target. Mantenemos dos baselines y elegimos según
 * el driver activo. Migraciones incrementales (post-baseline) van al final
 * y deben ser portables (testear en ambos drivers o usar guard `if (driverType)`).
 */
function getMigrations(driverType: 'sqlite' | 'postgres'): Function[] {
  const baseline = driverType === 'postgres'
    ? BaselinePostgres1778380893207
    : Baseline1778378410416;
  return [
    baseline,
    // Migraciones incrementales — corren post-baseline. Driver-aware si
    // necesitan SQL especifico de cada driver. Ver docs/MIGRATIONS.md
    AddDispositivoIdToTrackedEntities1778390000000,
    AddOnboardingTaskOverrides1778400000000,
    AddEmpresa1778500000000,
    AddMustChangePasswordToUsuario1778600000000,
    AddPrecioVentaVigencia1778700000000,
    AddBuffetPorPeso1778800000000,
    AddBalanzaConfigToPdvConfig1778900000000,
    AddSistemaDocumentos1779000000000,
    AddRequiereComandaToProducto1779100000000,
    AddPrinterTicketToDispositivo1779200000000,
    AddDestinoToGasto1779300000000,
    AddCuentaBancariaToLiquidacionSueldo1779400000000,
    AddConveniosCobroConsolidado1779500000000,
    AddVacacionVentas1779600000000,
    AddCuentaBancariaToPagosCobros1779700000000,
    AddCotizacionBancariaToPagosCobros1779800000000,
    AddKdsToComandaItem1780000000000,
    AddKdsPantalla1780100000000,
    AddOrigenToRetiroCaja1780200000000,
    AddConteoToCajaMayorMovimiento1780300000000,
    AddRecetaPreparacion1780400000000,
    AddOcuparMesaAlVincularComanda1780500000000,
    AddFacturacion1782519234187,
    AddFacturacionConfig1782519876542,
    AddTipoToSector1782860367433,
    AddGastoCaja1783025751400,
    AddDeviceAuthCodes1783088331915,
    AddMontoToConteoDetalle1783173960142,
    AddOnlineFieldsToProducto1783520460210,
    AddCuentasClienteYOtp1783520460211,
    AddPedidosOnline1783520460212,
    AddTiendaConfigYCustomerRefresh1783525141550,
    CuentaClienteTelefonoNullable1783740826975,
    AddUbicacionPedidoOnline1783741165054,
    AddCobroParcialPorItems1783805921597,
    AddReconocimientoFacial1783808912909,
    AddUbicacionEmpresa1783915694893,
    // Notificaciones (Email + WhatsApp): la migracion no habia llegado a develop
    // (el PR original se mergeo antes de agregarla). Timestamp menor que las de
    // arriba, pero TypeORM corre toda migracion no-ejecutada igual.
    AddNotificaciones1782606189440,
    AddWhatsappCierreCajaConfig1783975019373,
    ReclasificarMovimientosAcreditacionPos1784049746457,
    AddAnuladoToMovimientoCliente1784136362576,
    AddMotivoAjusteToCaja1784316132819,
    AddLiquidacionIdToCpcCuota1784554795703,
    AddNeteoDeudasLiquidacionFinal1784555556082,
    AddSimplificadaToCompra1784652193704,
    AddEgresoCaja1784664715714,
    AddMenuConfig1784756065888,
    AddMesaQrAutoservicio1785082533104,
    DropCheckTipoOperacionFinanciera1785170061312,
    AddCuentasBancariasOrdenCajaMayorConfig1785170062316,
    // Musica ambiental (Spotify Connect): repertorio, bloques y planes
    MusicaAmbiental1786378422682,
    MusicaOpcionesAvanzadas1786383979096,
    MusicaCatalogoEstilos1786475808081,
    MusicaClasificacionSemantica1786563231306,
    MusicaPreferenciaEstilo1786804287491,
    ProductoConfigVariacion1787063450518,
    AddPagoCuotaCppDetalle1785320463398,
    AddEgresoCajaToPagoCuotaDetalle1785335253817,
    AddPagoConsolidado1787169888415,
    IndicesRucYReconciliarMesas1787255528889,
    InicioJornadaHora1787563118200,
    DeliveryCostoRepartidorYConfig1787564255118,
    DeliveryRepartidorEtapa1787602817736,
    VentaCanalOrigen1787603993308,
    ZonaDeliveryPoligono1787605293739,
    MostrarEnNombreVariacion1787616860074,
    DireccionDeliveryOpcional1787668984617,
    DeliveryModoRetiro1787677459724,
    PdvConfigTerminalAjena1787842650376,
    PagoDetalleDestinoAcreditacion1787842699124,
    CobroConsolidadoCpc1787848148246,
    BackfillZonaDeliveryPedidosOnline1787877249492,
    // SSE mesas PDV: seq para ordenar eventos sin polling
    AddSeqToVenta1789151316209,
    AddSeqToPdvMesa1789151316210,
    AddSeqToComanda1789151316211,
    CuentasBancariasDestinoHibrido1789586966573,
    ProveedorCuentaBancariaDefault1789587015222,
    PagoConsolidadoDetalleCuentaDestino1789587032713,
    MovimientoBancarioCuentaDestino1789587049751,
    CajaUnicaAbiertaPorDispositivo1790617935368,
    // Disciplina y Reconocimiento (multas, premios, encuestas anónimas) — tablas dr_*
    DisciplinaReconocimiento1792785488053,
    // Funciones y Tareas (funciones por cargo/funcionario, tareas y checklists) — tablas ft_*
    FuncionesTareas1793042064365,
    AcreditacionesPosReglas1793110000000,
    // Cantina de eventos: fichas de la venta directa (pdv_config, producto, ventas)
    FichasCantina1793299117857,
    // Caja Mayor: monto y saldo a numeric(18,2) (issue #340, sólo Postgres)
    CajaMayorMontosAmplios1793302813170,
    // PdV: tipos de venta habilitados (mesas, comandas, venta rápida), global
    PdvTiposVenta1793381465964,
    TiendaOnlineSeguridad1793727680955,
    TiendaSeguimientoMesa1793727681955,
    TiendaIngresoClientes1793727682955,
    TiendaPagoOnline1793727683955,
    TiendaCategorias1793727684955,
    TiendaPersonalizarSabores1793727685955,
    TiendaPagoMoneda1793912540026,
    TiendaDetallePedido1793919146544,
    TiendaTelefonoContactoCuenta1793995236513,
    TiendaPagoProveedores1793998020104,
    TiendaVinculoCuentaCliente1794069224523,
    TiendaPagosMultiIcpay1794242488018,
    TiendaAvisosPedido1794318252364,
    TiendaAvisosPreferenciaCuenta1794424012805,
    TiendaFormaPagoOnlinePos1794427578823,
    // Compras: clase de ítem (CMV / gasto operativo / reventa) y alias con marca
    ClasificacionItemsCompra1794356000000,
    // Compras: snapshot del costo por línea para revertirlo al anular (#189)
    CompraDetalleSnapshotCosto1794700000000,
    // Liquidación: cobro de CPC enlazado al ítem que lo descontó
    MovimientoClienteLiquidacionItem1794800000000,
    TiendaPagoDinelco1794900000000,
    TiendaTarjetaGuardada1795000000000,
    // Diseñador de tickets térmicos (diseños por tipo e impresora + historial)
    TicketDisenos1795200000000,
    AguinaldoSeparado1795300000000,
    RedConveniosBase1795400000000,
    TotemAutoatencion1795400000000,
    TotemFase21795500000000,
    // Pago de jornal en el PdV (jornaleros y entregadores)
    PagoJornalPdv1795800000000,
    AdicionalCobroEnteroFraccion1795900000000,
    LiquidacionAprobacionAutomatica1795950000000,
    VotacionesV21795600000000,
    RedConveniosDeuda1795600000000,
    RedConveniosMovimientos1795700000000,
    RedConveniosCompensacion1795750000000,
    RedConveniosVinculo1795800000000,
    RedConveniosVenta1796000000000,
    RedConveniosDescuentoAvisado1796100000000,
    AguinaldoManualParcial1796200000000,
    SolicitudesFuncionario1797604418835,
    FacturaNumeroUnico1797700000000,
  ];
}

/**
 * Create a new TypeORM DataSource
 * @param userDataPath Path to store the database file
 * @param override     Connection override (sqlite path o postgres). Default sqlite.
 * @returns Promise with DataSource
 */
export function createDataSource(
  userDataPath: string,
  override?: DbConnectionOverride,
): Promise<DataSource> {
  const dataSource = new DataSource(getDataSourceOptions(userDataPath, override));
  return dataSource.initialize();
}
