import { Injectable } from '@angular/core';
import { Observable, from, BehaviorSubject, map } from 'rxjs';
import { Printer } from './entities/printer.entity';
import { Persona } from './entities/personas/persona.entity';
import { DocumentoTipo } from './entities/personas/documento-tipo.enum';
import { PersonaTipo } from './entities/personas/persona-tipo.enum';
import { Usuario } from './entities/personas/usuario.entity';
import { Role } from './entities/personas/role.entity';
import { UsuarioRole } from './entities/personas/usuario-role.entity';
import { TipoCliente } from './entities/personas/tipo-cliente.entity';
import { Cliente } from './entities/personas/cliente.entity';
import { LoginSession } from './entities/auth/login-session.entity';
import { DeviceInfo } from '../services/auth.service';
// Import new financial entities
import { MonedaBillete } from './entities/financiero/moneda-billete.entity';
import { MonedaCambio } from './entities/financiero/moneda-cambio.entity';
import { Conteo } from './entities/financiero/conteo.entity';
import { ConteoDetalle } from './entities/financiero/conteo-detalle.entity';
import { Dispositivo } from './entities/financiero/dispositivo.entity';
import { Caja, CajaEstado } from './entities/financiero/caja.entity';
import { CajaMoneda } from './entities/financiero/caja-moneda.entity';
import { Proveedor } from './entities/compras/proveedor.entity';
import { Compra } from './entities/compras/compra.entity';
import { CompraDetalle } from './entities/compras/compra-detalle.entity';
import { Pago } from './entities/compras/pago.entity';
import { PagoDetalle } from './entities/compras/pago-detalle.entity';
import { ProveedorProducto } from './entities/compras/proveedor-producto.entity';
import { FormasPago } from './entities/compras/forma-pago.entity';
import { PrecioDelivery } from './entities/ventas/precio-delivery.entity';
import { Delivery, DeliveryEstado } from './entities/ventas/delivery.entity';
import { ConvertirModoDeliveryPayload } from './convertir-modo-delivery.types';
import { DecisionPagoPayload } from './decision-pago-online.types';
import { Venta, VentaEstado } from './entities/ventas/venta.entity';
import { VentaItem } from './entities/ventas/venta-item.entity';
import { PdvGrupoCategoria } from './entities/ventas/pdv-grupo-categoria.entity';
import { PdvCategoria } from './entities/ventas/pdv-categoria.entity';
import { PdvCategoriaItem } from './entities/ventas/pdv-categoria-item.entity';
import { PdvItemProducto } from './entities/ventas/pdv-item-producto.entity';
import { PdvConfig } from './entities/ventas/pdv-config.entity';
import { PdvMesa } from './entities/ventas/pdv-mesa.entity';
import { Sector } from './entities/ventas/sector.entity';
import { Reserva } from './entities/ventas/reserva.entity';
import { Moneda } from './entities/financiero/moneda.entity';
import { TipoPrecio } from './entities/financiero/tipo-precio.entity';
import { Timbrado } from './entities/facturacion/timbrado.entity';
import { TimbradoDetalle } from './entities/facturacion/timbrado-detalle.entity';
import { FacturaPlantilla } from './entities/facturacion/factura-plantilla.entity';
import { Factura } from './entities/facturacion/factura.entity';
import { FacturacionConfig } from './entities/facturacion/facturacion-config.entity';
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
import { StockMovimiento } from './entities/productos/stock-movimiento.entity';
import { ConversionMoneda } from './entities/productos/conversion-moneda.entity';
import { ConfiguracionMonetaria } from './entities/productos/configuracion-monetaria.entity';
import { Observacion } from './entities/productos/observacion.entity';
import { ProductoObservacion } from './entities/productos/producto-observacion.entity';
import { Adicional } from './entities/productos/adicional.entity';
import { RecetaAdicionalVinculacion } from './entities/productos/receta-adicional-vinculacion.entity';
import { RecetaIngredienteIntercambiable } from './entities/productos/receta-ingrediente-intercambiable.entity';

// LoginResult queda definido en repository.service.ts (abstract base)
import { RepositoryService, LoginResult, ClienteFilters, ClientesPaginatedParams, ClientesPaginatedResult, DashboardVentasFiltro, CajaSelectorItem } from './repository.service';

// Define an interface for the electron API
interface ElectronAPI {
  // Generic IPC passthrough (window.api.callIpc) — usado por modulos que no
  // requieren firma tipada dedicada (ej. facturacion).
  callIpc: (channel: string, ...args: any[]) => Promise<any>;
  // Persona operations
  getPersonas: () => Promise<Persona[]>;
  getPersona: (personaId: number) => Promise<Persona>;
  createPersona: (personaData: any, currentUserId?: number) => Promise<Persona>;
  updatePersona: (personaId: number, personaData: any, currentUserId?: number) => Promise<any>;
  deletePersona: (personaId: number, currentUserId?: number) => Promise<any>;
  // Usuario operations
  getUsuarios: () => Promise<Usuario[]>;
  getUsuario: (usuarioId: number) => Promise<Usuario>;
  createUsuario: (usuarioData: any) => Promise<Usuario>;
  updateUsuario: (usuarioId: number, usuarioData: any) => Promise<any>;
  changePassword: (usuarioId: number, currentPassword: string, newPassword: string) => Promise<{ success: boolean; usuario?: Usuario; message?: string }>;
  deleteUsuario: (usuarioId: number) => Promise<any>;
  // Role operations
  getRoles: () => Promise<Role[]>;
  getRole: (roleId: number) => Promise<Role>;
  createRole: (roleData: any) => Promise<Role>;
  updateRole: (roleId: number, roleData: any) => Promise<any>;
  deleteRole: (roleId: number) => Promise<any>;
  // Usuario-Role operations
  getUsuarioRoles: (usuarioId: number) => Promise<UsuarioRole[]>;
  assignRoleToUsuario: (usuarioId: number, roleId: number) => Promise<any>;
  removeRoleFromUsuario: (usuarioRoleId: number) => Promise<any>;
  // TipoCliente operations
  getTipoClientes: () => Promise<TipoCliente[]>;
  getTipoCliente: (tipoClienteId: number) => Promise<TipoCliente>;
  createTipoCliente: (tipoClienteData: any) => Promise<TipoCliente>;
  updateTipoCliente: (tipoClienteId: number, tipoClienteData: any) => Promise<any>;
  deleteTipoCliente: (tipoClienteId: number) => Promise<any>;
  // Cliente operations
  getClientes: (filters?: ClienteFilters) => Promise<Cliente[]>;
  getClientesPaginated: (params?: ClientesPaginatedParams) => Promise<ClientesPaginatedResult>;
  getCliente: (clienteId: number) => Promise<Cliente>;
  createCliente: (clienteData: any) => Promise<Cliente>;
  updateCliente: (clienteId: number, clienteData: any) => Promise<any>;
  deleteCliente: (clienteId: number) => Promise<any>;
  // Printer operations
  getPrinters: () => Promise<any[]>;
  listSystemPrinters: () => Promise<any[]>;
  addPrinter: (printer: any) => Promise<any>;
  updatePrinter: (printerId: number, printer: any) => Promise<any>;
  deletePrinter: (printerId: number) => Promise<any>;
  printReceipt: (orderId: number, printerId: number) => Promise<any>;
  printTestPage: (printerId: number) => Promise<any>;
  on: (channel: string, callback: (data: any) => void) => void;
  getCurrentUser: () => Promise<Usuario | null>;
  restoreSession: (sessionId: number, token: string) => Promise<{ success: boolean; usuario?: Usuario; message?: string }>;
  getUsuariosPaginated: (page: number, pageSize: number, filters?: { nickname?: string; nombrePersona?: string; activo?: string | boolean }) => Promise<{items: Usuario[], total: number}>;
  // Auth operations
  login: (loginData: {nickname: string, password: string, deviceInfo: DeviceInfo}) => Promise<LoginResult>;
  validateCredentials: (data: { nickname: string, password: string }) => Promise<any>;
  logout: (sessionId: number) => Promise<boolean>;
  updateSessionActivity: (sessionId: number) => Promise<boolean>;
  getLoginSessions: (usuarioId: number) => Promise<LoginSession[]>;
  // Profile image operations
  saveProfileImage: (base64Data: string, fileName: string) => Promise<{ imageUrl: string }>;
  deleteProfileImage: (imageUrl: string) => Promise<boolean>;
  // Generic files API
  saveFile: (input: { carpeta: string; base64: string; fileName: string; generateThumbnails?: boolean }) => Promise<{ url: string; fileName: string; mimeType: string; tamanoBytes: number; thumbUrl?: string; mediumUrl?: string }>;
  deleteFile: (url: string) => Promise<{ ok: boolean }>;
  readFileBase64: (url: string) => Promise<{ base64: string; mimeType: string }>;
  openFileWithSystem: (url: string) => Promise<{ ok: boolean; error?: string }>;
  openBase64File: (base64: string, fileName: string) => Promise<{ ok: boolean; error?: string }>;
  // Subida por QR
  qrUploadCreateSession: (input: { carpeta: string; accept?: string; maxSizeMB?: number }) => Promise<any>;
  qrUploadEnableRemote: (sessionId: string) => Promise<any>;
  qrUploadPoll: (sessionId: string) => Promise<any>;
  qrUploadClose: (sessionId: string) => Promise<any>;

  // Adjuntos polimorficos
  getAdjuntos: (params: { entidadTipo: string; entidadId: number; tipo?: string }) => Promise<any[]>;
  getAdjuntoById: (id: number) => Promise<any>;
  createAdjunto: (data: { entidadTipo: string; entidadId: number; tipo?: string; archivoUrl: string; nombreArchivo: string; mimeType?: string; tamanoBytes?: number; observacion?: string }) => Promise<any>;
  updateAdjunto: (id: number, data: { tipo?: string; observacion?: string }) => Promise<any>;
  deleteAdjunto: (id: number) => Promise<{ success: boolean; message?: string }>;


  // Moneda methods
  getMonedas: () => Promise<Moneda[]>;
  getMoneda: (monedaId: number) => Promise<Moneda>;
  getMonedaPrincipal: () => Promise<Moneda>;
  createMoneda: (monedaData: any) => Promise<Moneda>;
  updateMoneda: (monedaId: number, monedaData: any) => Promise<any>;
  deleteMoneda: (monedaId: number) => Promise<any>;
  // TipoPrecio methods
  getTiposPrecio: () => Promise<TipoPrecio[]>;
  getTipoPrecio: (tipoPrecioId: number) => Promise<TipoPrecio>;
  createTipoPrecio: (tipoPrecioData: any) => Promise<TipoPrecio>;
  updateTipoPrecio: (tipoPrecioId: number, tipoPrecioData: any) => Promise<any>;
  deleteTipoPrecio: (tipoPrecioId: number) => Promise<any>;
  // MonedaBillete methods
  getMonedasBilletes: () => Promise<MonedaBillete[]>;
  getMonedaBillete: (monedaBilleteId: number) => Promise<MonedaBillete>;
  createMonedaBillete: (monedaBilleteData: Partial<MonedaBillete>) => Promise<MonedaBillete>;
  updateMonedaBillete: (monedaBilleteId: number, monedaBilleteData: Partial<MonedaBillete>) => Promise<any>;
  deleteMonedaBillete: (monedaBilleteId: number) => Promise<any>;
  // Conteo methods
  getConteos: () => Promise<Conteo[]>;
  getConteo: (conteoId: number) => Promise<Conteo>;
  createConteo: (conteoData: Partial<Conteo>) => Promise<Conteo>;
  updateConteo: (conteoId: number, conteoData: Partial<Conteo>) => Promise<any>;
  deleteConteo: (conteoId: number) => Promise<any>;
  // ConteoDetalle methods
  getConteoDetalles: (conteoId: number) => Promise<ConteoDetalle[]>;
  getConteoDetalle: (conteoDetalleId: number) => Promise<ConteoDetalle>;
  createConteoDetalle: (conteoDetalleData: Partial<ConteoDetalle>) => Promise<ConteoDetalle>;
  updateConteoDetalle: (conteoDetalleId: number, conteoDetalleData: Partial<ConteoDetalle>) => Promise<any>;
  deleteConteoDetalle: (conteoDetalleId: number) => Promise<any>;
  // Dispositivo methods
  getDispositivos: () => Promise<Dispositivo[]>;
  getDispositivo: (dispositivoId: number) => Promise<Dispositivo>;
  createDispositivo: (dispositivoData: Partial<Dispositivo>) => Promise<Dispositivo>;
  updateDispositivo: (dispositivoId: number, dispositivoData: Partial<Dispositivo>) => Promise<any>;
  deleteDispositivo: (dispositivoId: number) => Promise<any>;
  // Caja methods
  getCajas: () => Promise<Caja[]>;
  getCaja: (cajaId: number) => Promise<Caja>;
  getCajaAbiertaByUsuario: (usuarioId: number) => Promise<Caja>;
  getCajasAbiertas: () => Promise<Caja[]>;
  createCaja: (cajaData: Partial<Caja>) => Promise<Caja>;
  updateCaja: (cajaId: number, cajaData: Partial<Caja>) => Promise<any>;
  deleteCaja: (cajaId: number) => Promise<any>;
  getCajaByDispositivo: (dispositivoId: number) => Promise<Caja[]>;
  // CajaMoneda methods
  getCajasMonedas: () => Promise<CajaMoneda[]>;
  getCajaMoneda: (cajaMonedaId: number) => Promise<CajaMoneda>;
  createCajaMoneda: (cajaMonedaData: Partial<CajaMoneda>) => Promise<CajaMoneda>;
  updateCajaMoneda: (cajaMonedaId: number, cajaMonedaData: Partial<CajaMoneda>) => Promise<any>;
  deleteCajaMoneda: (cajaMonedaId: number) => Promise<any>;
  saveCajasMonedas: (updates: any[]) => Promise<any>;
  // MonedaCambio methods
  getMonedasCambio: () => Promise<MonedaCambio[]>;
  getMonedasCambioByMonedaOrigen: (monedaOrigenId: number) => Promise<MonedaCambio[]>;
  getMonedaCambio: (monedaCambioId: number) => Promise<MonedaCambio>;
  createMonedaCambio: (monedaCambioData: Partial<MonedaCambio>) => Promise<MonedaCambio>;
  updateMonedaCambio: (monedaCambioId: number, monedaCambioData: Partial<MonedaCambio>) => Promise<any>;
  deleteMonedaCambio: (monedaCambioId: number) => Promise<any>;
  getMonedaCambioByMonedaPrincipal: () => Promise<MonedaCambio>;
  getValorEnMonedaPrincipal: (monedaId: number, valor: number) => Promise<number>;
  // Proveedor methods
  getProveedores: () => Promise<Proveedor[]>;
  getProveedor: (proveedorId: number) => Promise<Proveedor>;
  createProveedor: (proveedorData: Partial<Proveedor>) => Promise<Proveedor>;
  updateProveedor: (proveedorId: number, proveedorData: Partial<Proveedor>) => Promise<any>;
  deleteProveedor: (proveedorId: number) => Promise<any>;
  // Compra methods
  getCompras: () => Promise<Compra[]>;
  getCompra: (compraId: number) => Promise<Compra>;
  createCompra: (compraData: Partial<Compra>) => Promise<Compra>;
  updateCompra: (compraId: number, compraData: Partial<Compra>) => Promise<any>;
  deleteCompra: (compraId: number) => Promise<any>;
  // Compra workflow (borrador, finalizar, anular)
  getComprasPaginado: (params: any) => Promise<{ items: Compra[]; total: number; page: number; pageSize: number }>;
  createCompraBorrador: (data: any) => Promise<Compra>;
  updateCompraBorrador: (id: number, data: any) => Promise<Compra>;
  finalizarCompra: (id: number, payload: any) => Promise<Compra>;
  crearCompraSimplificada: (payload: any) => Promise<Compra>;
  anularCompra: (id: number, motivo: string) => Promise<{ success: boolean; costos?: any[] }>;
  // Add CompraDetalle operations
  getCompraDetalles: (compraId: number) => Promise<CompraDetalle[]>;
  getCompraDetalle: (compraDetalleId: number) => Promise<CompraDetalle>;
  createCompraDetalle: (compraDetalleData: Partial<CompraDetalle>) => Promise<CompraDetalle>;
  updateCompraDetalle: (compraDetalleId: number, compraDetalleData: Partial<CompraDetalle>) => Promise<any>;
  deleteCompraDetalle: (compraDetalleId: number) => Promise<any>;
  // Add Pago operations
  getPagos: () => Promise<Pago[]>;
  getPago: (pagoId: number) => Promise<Pago>;
  getPagosByCompra: (compraId: number) => Promise<Pago[]>;
  createPago: (pagoData: Partial<Pago>) => Promise<Pago>;
  updatePago: (pagoId: number, pagoData: Partial<Pago>) => Promise<any>;
  deletePago: (pagoId: number) => Promise<any>;
  // Add PagoDetalle operations
  getPagoDetalles: (pagoId: number) => Promise<PagoDetalle[]>;
  getPagoDetalle: (pagoDetalleId: number) => Promise<PagoDetalle>;
  createPagoDetalle: (pagoDetalleData: Partial<PagoDetalle>) => Promise<PagoDetalle>;
  updatePagoDetalle: (pagoDetalleId: number, pagoDetalleData: Partial<PagoDetalle>) => Promise<any>;
  deletePagoDetalle: (pagoDetalleId: number) => Promise<any>;
  // Add ProveedorProducto operations
  getProveedorProductos: () => Promise<ProveedorProducto[]>;
  getProveedorProductosByProveedor: (proveedorId: number) => Promise<ProveedorProducto[]>;
  getProveedorProducto: (proveedorProductoId: number) => Promise<ProveedorProducto>;
  createProveedorProducto: (proveedorProductoData: Partial<ProveedorProducto>) => Promise<ProveedorProducto>;
  updateProveedorProducto: (proveedorProductoId: number, proveedorProductoData: Partial<ProveedorProducto>) => Promise<any>;
  deleteProveedorProducto: (proveedorProductoId: number) => Promise<any>;
  getProveedorProductosPaginado: (params: { proveedorId: number; search?: string; page?: number; pageSize?: number }) => Promise<{ items: any[]; total: number; page: number; pageSize: number }>;
  getUltimasComprasProducto: (params: { productoId: number; page?: number; pageSize?: number }) => Promise<{ items: any[]; total: number; page: number; pageSize: number }>;
  getUltimoCostoProducto: (params: { productoId: number; proveedorId?: number | null }) => Promise<{ ultimoCosto: number | null; fuente: 'PROVEEDOR_PRODUCTO' | 'COMPRA_DETALLE' | null; fecha: string | Date | null }>;
  // Add FormasPago operations
  getFormasPago: () => Promise<FormasPago[]>;
  getFormaPago: (formaPagoId: number) => Promise<FormasPago>;
  createFormaPago: (formaPagoData: Partial<FormasPago>) => Promise<FormasPago>;
  updateFormaPago: (formaPagoId: number, formaPagoData: Partial<FormasPago>) => Promise<any>;
  deleteFormaPago: (formaPagoId: number) => Promise<any>;
 // PrecioDelivery operations
  getPreciosDelivery: () => Promise<PrecioDelivery[]>;
  getPrecioDelivery: (precioDeliveryId: number) => Promise<PrecioDelivery>;
  createPrecioDelivery: (precioDeliveryData: Partial<PrecioDelivery>) => Promise<PrecioDelivery>;
  updatePrecioDelivery: (precioDeliveryId: number, precioDeliveryData: Partial<PrecioDelivery>) => Promise<any>;
  deletePrecioDelivery: (precioDeliveryId: number) => Promise<any>;
  // Delivery operations
  getDeliveries: () => Promise<Delivery[]>;
  getDeliveriesByEstado: (estado: DeliveryEstado) => Promise<Delivery[]>;
  getDelivery: (deliveryId: number) => Promise<Delivery>;
  createDelivery: (deliveryData: Partial<Delivery>) => Promise<Delivery>;
  updateDelivery: (deliveryId: number, deliveryData: Partial<Delivery>) => Promise<any>;
  deleteDelivery: (deliveryId: number) => Promise<any>;
  comandaItemsListos: (params: { ventaId: number; ventaItemIds: number[] }) => Promise<any>;
  reimprimirComandaItemModificado: (params: { ventaId: number; ventaItemIds: number[] }) => Promise<any>;
  deliveryListarPdv: (cajaId: number, filtros?: any) => Promise<{ data: any[]; total: number }>;
  deliveryListarRepartidores: () => Promise<any[]>;
  deliveryCrear: (payload: any) => Promise<any>;
  deliveryActualizarDatos: (deliveryId: number, payload: any) => Promise<any>;
  deliveryCambiarEstado: (deliveryId: number, nuevoEstado: string, opts?: any) => Promise<any>;
  deliveryAsignarRepartidor: (deliveryId: number, funcionarioId: number | null) => Promise<any>;
  deliveryCancelar: (deliveryId: number, motivo: string, decisionPago?: DecisionPagoPayload) => Promise<any>;
  deliveryConvertirModo: (deliveryId: number, payload: any) => Promise<any>;
  deliveryImprimirTicket: (deliveryId: number, printerId?: number) => Promise<any>;
  getDeliveriesByCaja: (cajaId: number, filtros?: any) => Promise<{ data: any[], total: number }>;
  buscarClientePorTelefono: (telefono: string) => Promise<any>;
  buscarClientesPorTelefono: (telefono: string) => Promise<any[]>;
  crearClienteRapido: (data: { telefono: string; nombre?: string; direccion?: string }) => Promise<any>;
  cerrarVentasAbiertasMesa: (mesaId: number, estado: string, opts?: { validarDispositivoCaja?: boolean }) => Promise<number>;
  // Venta operations
  getVentas: () => Promise<Venta[]>;
  getVentasByDateRange: (desde: string, hasta: string, filtros?: any) => Promise<{ data: Venta[], total: number }>;
  getBuffetMetricas: (filtros?: any) => Promise<any>;
  getVentasByEstado: (estado: VentaEstado) => Promise<Venta[]>;
  getVentasByCaja: (cajaId: number) => Promise<Venta[]>;
  getResumenCaja: (cajaId: number) => Promise<any>;
  getVentasTotalByCaja: (cajaId: number) => Promise<any[]>;
  getVenta: (ventaId: number) => Promise<Venta>;
  createVenta: (ventaData: Partial<Venta>) => Promise<Venta>;
  updateVenta: (ventaId: number, ventaData: Partial<Venta>) => Promise<any>;
  deleteVenta: (ventaId: number) => Promise<any>;
  // VentaItem operations
  getVentaItems: (ventaId: number) => Promise<VentaItem[]>;
  getVentaItem: (ventaItemId: number) => Promise<VentaItem>;
  createVentaItem: (ventaItemData: Partial<VentaItem>) => Promise<VentaItem>;
  updateVentaItem: (ventaItemId: number, ventaItemData: Partial<VentaItem>) => Promise<any>;
  deleteVentaItem: (ventaItemId: number) => Promise<any>;
  // VentaItemObservacion
  getObservacionesByVentaItem: (ventaItemId: number) => Promise<any[]>;
  createVentaItemObservacion: (data: any) => Promise<any>;
  deleteVentaItemObservacion: (id: number) => Promise<boolean>;
  // VentaItemAdicional
  getVentaItemAdicionales: (ventaItemId: number) => Promise<any[]>;
  createVentaItemAdicional: (data: any) => Promise<any>;
  deleteVentaItemAdicional: (id: number) => Promise<boolean>;
  // VentaItemIngredienteModificacion
  getVentaItemIngredienteModificaciones: (ventaItemId: number) => Promise<any[]>;
  createVentaItemIngredienteModificacion: (data: any) => Promise<any>;
  deleteVentaItemIngredienteModificacion: (id: number) => Promise<boolean>;
  // VentaItemSabor (multi-sabor / variaciones)
  createVentaItemSabor: (data: any) => Promise<any>;
  getVentaItemSabores: (ventaItemId: number) => Promise<any[]>;
  deleteVentaItemSaboresByItem: (ventaItemId: number) => Promise<any>;
  // Comanda (tarjetas de cuenta individual)
  getComandas: () => Promise<any[]>;
  getComandasActivas: () => Promise<any[]>;
  getComandasByMesa: (mesaId: number) => Promise<any[]>;
  getComanda: (id: number) => Promise<any>;
  createComanda: (data: any) => Promise<any>;
  updateComanda: (id: number, data: any) => Promise<any>;
  deleteComanda: (id: number) => Promise<boolean>;
  getComandasDisponibles: () => Promise<any[]>;
  getComandasOcupadas: () => Promise<any[]>;
  getComandasBySector: (sectorId: number) => Promise<any[]>;
  abrirComanda: (comandaId: number, data: { mesaId?: number, sectorId?: number, observacion?: string }) => Promise<any>;
  cerrarComanda: (comandaId: number) => Promise<any>;
  createBatchComandas: (batchData: any[]) => Promise<any[]>;
  getComandaWithVenta: (comandaId: number) => Promise<any>;
  // PDV Grupo Categoria
  getPdvGrupoCategorias: () => Promise<PdvGrupoCategoria[]>;
  getPdvGrupoCategoria: (id: number) => Promise<PdvGrupoCategoria>;
  createPdvGrupoCategoria: (data: Partial<PdvGrupoCategoria>) => Promise<PdvGrupoCategoria>;
  updatePdvGrupoCategoria: (id: number, data: Partial<PdvGrupoCategoria>) => Promise<PdvGrupoCategoria>;
  deletePdvGrupoCategoria: (id: number) => Promise<PdvGrupoCategoria>;
  // PDV Categoria
  getPdvCategorias: () => Promise<PdvCategoria[]>;
  getPdvCategoriasByGrupo: (grupoId: number) => Promise<PdvCategoria[]>;
  getPdvCategoria: (id: number) => Promise<PdvCategoria>;
  createPdvCategoria: (data: Partial<PdvCategoria>) => Promise<PdvCategoria>;
  updatePdvCategoria: (id: number, data: Partial<PdvCategoria>) => Promise<PdvCategoria>;
  deletePdvCategoria: (id: number) => Promise<PdvCategoria>;
  // PDV Categoria Item
  getPdvCategoriaItems: () => Promise<PdvCategoriaItem[]>;
  getPdvCategoriaItemsByCategoria: (categoriaId: number) => Promise<PdvCategoriaItem[]>;
  getPdvCategoriaItem: (id: number) => Promise<PdvCategoriaItem>;
  createPdvCategoriaItem: (data: Partial<PdvCategoriaItem>) => Promise<PdvCategoriaItem>;
  updatePdvCategoriaItem: (id: number, data: Partial<PdvCategoriaItem>) => Promise<PdvCategoriaItem>;
  deletePdvCategoriaItem: (id: number) => Promise<PdvCategoriaItem>;
  // PDV Item Producto
  getPdvItemProductos: () => Promise<PdvItemProducto[]>;
  getPdvItemProductosByItem: (itemId: number) => Promise<PdvItemProducto[]>;
  getPdvItemProducto: (id: number) => Promise<PdvItemProducto>;
  createPdvItemProducto: (data: Partial<PdvItemProducto>) => Promise<PdvItemProducto>;
  updatePdvItemProducto: (id: number, data: Partial<PdvItemProducto>) => Promise<PdvItemProducto>;
  deletePdvItemProducto: (id: number) => Promise<PdvItemProducto>;
  // PDV Config
  getPdvConfig: () => Promise<PdvConfig>;
  createPdvConfig: (data: Partial<PdvConfig>) => Promise<PdvConfig>;
  updatePdvConfig: (id: number, data: Partial<PdvConfig>) => Promise<PdvConfig>;

  // PdvMesa methods
  getPdvMesas: () => Promise<PdvMesa[]>;
  getPdvMesasActivas: () => Promise<PdvMesa[]>;
  getPdvMesasDisponibles: () => Promise<PdvMesa[]>;
  getPdvMesasBySector: (sectorId: number) => Promise<PdvMesa[]>;
  getPdvMesa: (id: number) => Promise<PdvMesa>;
  createPdvMesa: (data: Partial<PdvMesa>) => Promise<PdvMesa>;
  createBatchPdvMesas: (batchData: Partial<PdvMesa>[]) => Promise<PdvMesa[]>;
  updatePdvMesa: (id: number, data: Partial<PdvMesa>) => Promise<PdvMesa>;
  setPdvMesaEstado: (mesaId: number, estado: string) => Promise<any>;
  transferirVentaPdv: (payload: any) => Promise<any>;
  deletePdvMesa: (id: number) => Promise<boolean>;

  // Sector methods
  getSectores: (tipo?: string) => Promise<Sector[]>;
  getSectoresActivos: (tipo?: string) => Promise<Sector[]>;
  getSector: (id: number) => Promise<Sector>;
  createSector: (data: Partial<Sector>) => Promise<Sector>;
  updateSector: (id: number, data: Partial<Sector>) => Promise<Sector>;
  deleteSector: (id: number) => Promise<boolean>;

  // Observacion methods
  getObservaciones: () => Promise<Observacion[]>;
  searchObservaciones: (search: string) => Promise<Observacion[]>;
  getObservacion: (id: number) => Promise<Observacion>;
  createObservacion: (data: Partial<Observacion>) => Promise<Observacion>;
  updateObservacion: (id: number, data: Partial<Observacion>) => Promise<any>;
  deleteObservacion: (id: number) => Promise<any>;
  getObservacionesByProducto: (productoId: number) => Promise<ProductoObservacion[]>;
  createProductoObservacion: (data: Partial<ProductoObservacion>) => Promise<ProductoObservacion>;
  deleteProductoObservacion: (id: number) => Promise<any>;

  // Combo methods
  getComboByProducto: (productoId: number) => Promise<any>;
  createCombo: (data: any) => Promise<any>;
  updateCombo: (id: number, data: any) => Promise<any>;
  deleteCombo: (id: number) => Promise<any>;
  getComboProductos: (comboId: number) => Promise<any[]>;
  createComboProducto: (data: any) => Promise<any>;
  updateComboProducto: (id: number, data: any) => Promise<any>;
  deleteComboProducto: (id: number) => Promise<any>;

  // Adicional methods (Nueva Arquitectura)
  getAdicionales: () => Promise<Adicional[]>;
  getAdicionalesWithFilters: (filters: {
    search?: string;
    activo?: boolean | null;
    categoria?: string;
    page?: number;
    pageSize?: number;
  }) => Promise<{items: Adicional[], total: number, page: number, pageSize: number}>;
  getAdicional: (adicionalId: number) => Promise<Adicional>;
  getAdicionalWithReceta: (adicionalId: number) => Promise<Adicional>;
  createAdicional: (data: Partial<Adicional>) => Promise<Adicional>;
  updateAdicional: (id: number, data: Partial<Adicional>) => Promise<any>;
  deleteAdicional: (id: number) => Promise<any>;

  // ✅ NUEVOS MÉTODOS: Para gestión de recetas de adicionales
  createRecetaForAdicional: (adicionalId: number, recetaData: any) => Promise<Receta>;
  updateRecetaForAdicional: (adicionalId: number, recetaData: any) => Promise<any>;
  deleteRecetaForAdicional: (adicionalId: number) => Promise<any>;

  // RecetaAdicionalVinculacion methods (Nueva Arquitectura)
  getRecetaAdicionalVinculaciones: (recetaId: number) => Promise<RecetaAdicionalVinculacion[]>;
  getRecetaAdicionalVinculacion: (vinculacionId: number) => Promise<RecetaAdicionalVinculacion>;
  createRecetaAdicionalVinculacion: (data: Partial<RecetaAdicionalVinculacion>) => Promise<RecetaAdicionalVinculacion>;
  updateRecetaAdicionalVinculacion: (id: number, data: Partial<RecetaAdicionalVinculacion>) => Promise<any>;
  deleteRecetaAdicionalVinculacion: (id: number) => Promise<any>;

  // RecetaIngredienteIntercambiable methods
  getRecetaIngredientesIntercambiables: (recetaIngredienteId: number) => Promise<RecetaIngredienteIntercambiable[]>;
  createRecetaIngredienteIntercambiable: (data: Partial<RecetaIngredienteIntercambiable>) => Promise<RecetaIngredienteIntercambiable>;
  updateRecetaIngredienteIntercambiable: (id: number, data: Partial<RecetaIngredienteIntercambiable>) => Promise<any>;
  deleteRecetaIngredienteIntercambiable: (id: number) => Promise<any>;

  // --- Productos Repository Methods ---

  // Familia methods
  getFamilias: () => Promise<Familia[]>;
  getFamilia: (familiaId: number) => Promise<Familia>;
  createFamilia: (familiaData: any) => Promise<Familia>;
  updateFamilia: (familiaId: number, familiaData: any) => Promise<any>;
  deleteFamilia: (familiaId: number) => Promise<any>;
  // Subfamilia methods
  getSubfamilias: () => Promise<Subfamilia[]>;
  getSubfamiliasByFamilia: (familiaId: number) => Promise<Subfamilia[]>;
  getSubfamilia: (subfamiliaId: number) => Promise<Subfamilia>;
  createSubfamilia: (subfamiliaData: any) => Promise<Subfamilia>;
  updateSubfamilia: (subfamiliaId: number, subfamiliaData: any) => Promise<any>;
  deleteSubfamilia: (subfamiliaId: number) => Promise<any>;
  // Producto methods
  getProductos: () => Promise<Producto[]>;
  getProductosWithFilters: (filters: {
    search?: string;
    tipo?: string;
    activo?: string;
    esVendible?: string;
    esComprable?: string;
    controlaStock?: string;
    esIngrediente?: string;
    page?: number;
    pageSize?: number;
  }) => Promise<{items: Producto[], total: number}>;
  getProducto: (productoId: number) => Promise<Producto>;
  createProducto: (productoData: any) => Promise<Producto>;
  updateProducto: (productoId: number, productoData: any) => Promise<any>;
  deleteProducto: (productoId: number) => Promise<any>;
  // Pedidos online (bandeja PdV)
  getPedidosOnlineAdmin: (filtros?: any) => Promise<any[]>;
  contarPedidosOnlinePendientes: () => Promise<any>;
  aceptarPedidoOnline: (pedidoId: number, data?: any) => Promise<any>;
  rechazarPedidoOnline: (pedidoId: number, motivo: string, decisionPago?: DecisionPagoPayload) => Promise<any>;
  resolverCancelacionPedidoOnline: (pedidoId: number, aprobar: boolean, respuesta?: string, decisionPago?: DecisionPagoPayload) => Promise<any>;
  avanzarEstadoPedidoOnline: (pedidoId: number, nuevoEstado: string) => Promise<any>;
  vincularVentaPedidoOnline: (pedidoId: number, ventaId: number) => Promise<any>;
  getDetalleVariacionItems: (itemIds: number[]) => Promise<any>;
  getTiendaOnlineConfig: () => Promise<any>;
  updateTiendaOnlineConfig: (data: any) => Promise<any>;
  probarTiendaWhatsapp: (data: { telefono: string }) => Promise<any>;
  probarTiendaUpay: () => Promise<any>;
  probarTiendaPago: (proveedorId?: string) => Promise<any>;
  marcarPagoDevueltoPedidoOnline: (pedidoId: number) => Promise<any>;
  getFormasPagoOnline: () => Promise<any>;
  guardarFormaPagoOnline: (data: any) => Promise<any>;
  eliminarFormaPagoOnline: (id: number) => Promise<any>;
  moverFormaPagoOnline: (id: number, direccion: number) => Promise<any>;
  probarFormaPagoOnline: (id: number) => Promise<any>;
  getCuentasTienda: (filtros?: any) => Promise<any>;
  getVinculosCuentaTienda: (cuentaId: number) => Promise<any>;
  vincularCuentaTienda: (cuentaId: number, clienteId: number, motivo?: string) => Promise<any>;
  desvincularCuentaTienda: (cuentaId: number, motivo: string) => Promise<any>;
  getCuentaTiendaDeCliente: (clienteId: number) => Promise<any>;
  resolverPagoPedidoOnline: (pedidoId: number, decisionPago: DecisionPagoPayload) => Promise<any>;
  pedidosOnlinePagadosDeVenta: (ventaId: number) => Promise<any>;
  getZonasDeliveryAdmin: () => Promise<any[]>;
  getDashboardZonasDelivery: (params?: { rango?: string }) => Promise<any>;
  guardarZonaDelivery: (data: any) => Promise<any>;
  eliminarZonaDelivery: (zonaId: number) => Promise<any>;
  getTiendaCategoriasAdmin: () => Promise<any[]>;
  guardarTiendaCategoria: (data: any) => Promise<any>;
  eliminarTiendaCategoria: (categoriaId: number) => Promise<any>;
  reordenarTiendaCategorias: (ids: number[]) => Promise<any>;
  crearProduccion: (data: any) => Promise<any>;
  getProducciones: (filtros?: any) => Promise<any[]>;
  // Presentacion methods
  getPresentaciones: () => Promise<Presentacion[]>;
  getPresentacionesByProducto: (productoId: number, page?: number, pageSize?: number, filtroActivo?: string) => Promise<any>;
  getPresentacion: (presentacionId: number) => Promise<any>;
  createPresentacion: (presentacionData: any) => Promise<Presentacion>;
  updatePresentacion: (presentacionId: number, presentacionData: any) => Promise<any>;
  deletePresentacion: (presentacionId: number) => Promise<any>;
  setPresentacionPrincipal: (presentacionId: number) => Promise<any>;
  togglePresentacionActivo: (presentacionId: number) => Promise<any>;
  // CodigoBarra methods
  createCodigoBarra: (codigoBarraData: any) => Promise<CodigoBarra>;
  updateCodigoBarra: (codigoBarraId: number, codigoBarraData: any) => Promise<any>;
  deleteCodigoBarra: (codigoBarraId: number) => Promise<any>;
  getCodigosBarraByPresentacion: (presentacionId: number) => Promise<CodigoBarra[]>;
  searchProductosByCodigo: (codigo: string) => Promise<any>;
  // PrecioVenta methods
  getPreciosVenta: () => Promise<PrecioVenta[]>;
  getPreciosVentaByPresentacion: (presentacionId: number, activo: boolean | null) => Promise<PrecioVenta[]>;
  getPreciosVentaByReceta: (recetaId: number, activo: boolean | null) => Promise<PrecioVenta[]>;
  getPreciosVentaByProducto: (productoId: number, activo: boolean | null) => Promise<PrecioVenta[]>;
  createPrecioVenta: (precioVentaData: any) => Promise<PrecioVenta>;
  updatePrecioVenta: (precioVentaId: number, precioVentaData: any) => Promise<any>;
  deletePrecioVenta: (precioVentaId: number) => Promise<any>;
  // PrecioCosto methods
  getPreciosCosto: () => Promise<PrecioCosto[]>;
  getPreciosCostoByProducto: (productoId: number) => Promise<PrecioCosto[]>;
  createPrecioCosto: (precioCostoData: any) => Promise<PrecioCosto>;
  updatePrecioCosto: (precioCostoId: number, precioCostoData: any) => Promise<any>;
  deletePrecioCosto: (precioCostoId: number) => Promise<any>;
  // Receta methods
  getRecetas: () => Promise<Receta[]>;
  getRecetasWithFilters: (filters: {
    search?: string;
    activo?: boolean | null;
    page?: number;
    pageSize?: number;
  }) => Promise<{items: Receta[], total: number, page: number, pageSize: number}>;
  checkRecetaDependencies: (recetaId: number) => Promise<{
    receta: { id: number; nombre: string };
    productosVinculados: Array<{ id: number; nombre: string; tipo: string; activo: boolean }>;
  }>;
  getRecetasAsignables: (params: {
    productoId?: number | null;
    search?: string;
    activo?: boolean | null;
    page?: number;
    pageSize?: number;
  }) => Promise<{items: Receta[], total: number, page: number, pageSize: number}>;
  vincularRecetaAProducto: (productoId: number, recetaId: number) => Promise<any>;
  desvincularRecetaDeProducto: (productoId: number) => Promise<any>;
  getReceta: (recetaId: number) => Promise<Receta>;
  createReceta: (recetaData: any) => Promise<Receta>;
  updateReceta: (recetaId: number, recetaData: any) => Promise<any>;
  deleteReceta: (recetaId: number) => Promise<any>;
  // Receta additional methods
  getRecetasByEstado: (activo: boolean | null) => Promise<Receta[]>;
  searchRecetasByNombre: (nombre: string) => Promise<Receta[]>;
  getRecetasWithIngredientes: () => Promise<Receta[]>;
  calcularCostoReceta: (recetaId: number) => Promise<number>;
  actualizarCostoReceta: (recetaId: number) => Promise<any>;

  // ✅ NUEVOS MÉTODOS PARA ARQUITECTURA CON VARIACIONES
  // Sabor methods
  getSaboresByProducto: (productoId: number) => Promise<any[]>;
  getAllSabores: (filtros?: { productoId?: number | null; categoria?: string | null; activo?: boolean | null; texto?: string | null; }) => Promise<any[]>;
  repararRecetasCompartidas: () => Promise<{ recetasCompartidas: number; variacionesReparadas: number }>;
  createSabor: (saborData: {
    nombre: string;
    categoria: string;
    descripcion?: string;
    productoId: number;
    imageUrl?: string | null;
  }) => Promise<{ sabor: any; receta: any; mensaje: string }>;
  updateSabor: (saborId: number, saborData: Partial<any>) => Promise<any>;
  deleteSabor: (saborId: number) => Promise<{ success: boolean; mensaje: string }>;
  getSaboresEstadisticas: (productoId: number) => Promise<{
    totalSabores: number;
    saboresActivos: number;
    totalRecetas: number;
    totalVariaciones: number;
  }>;

  // RecetaPresentacion methods
  getVariacionesByProducto: (productoId: number) => Promise<any[]>;
  getVariacionesByProductoAndPresentacion: (productoId: number, presentacionId: number) => Promise<any[]>;
  getVariacionesByReceta: (recetaId: number) => Promise<any[]>;
  createRecetaPresentacion: (variacionData: {
    recetaId: number;
    presentacionId: number;
    saborId: number;
    nombre_generado?: string;
    sku?: string;
    precio_ajuste?: number;
  }) => Promise<any>;
  updateRecetaPresentacion: (variacionId: number, variacionData: Partial<any>) => Promise<any>;
  deleteRecetaPresentacion: (variacionId: number) => Promise<{ success: boolean; mensaje: string }>;
  bulkUpdateVariaciones: (updates: Array<{
    variacionId: number;
    precio_ajuste?: number;
    activo?: boolean;
  }>) => Promise<{ success: boolean; actualizadas: number }>;
  recalcularCostoVariacion: (variacionId: number) => Promise<{
    success: boolean;
    costoAnterior: number;
    costoNuevo: number;
    mensaje: string;
  }>;
  generateVariacionesFaltantes: (productoId: number) => Promise<{
    success: boolean;
    variacionesGeneradas: number;
    variaciones: any[];
  }>;
  // RecetaIngrediente methods
  getRecetaIngredientes: (recetaId: number) => Promise<RecetaIngrediente[]>;
  createRecetaIngrediente: (recetaIngredienteData: any) => Promise<RecetaIngrediente>;
  updateRecetaIngrediente: (recetaIngredienteId: number, recetaIngredienteData: any) => Promise<any>;
  deleteRecetaIngrediente: (recetaIngredienteId: number) => Promise<any>;
  deleteRecetaIngredienteMultiplesVariaciones: (data: {
    recetaIngredienteId: number;
    eliminarDeOtrasVariaciones: boolean;
  }) => Promise<any>;
  agregarIngredienteMultiplesVariaciones: (data: {
    recetaIngredienteId: number;
    variaciones: Array<{ variacionId: number; cantidad: number }>;
  }) => Promise<any>;
  getRecetasConIngrediente: (data: {
    recetaIds: number[];
    ingredienteId?: number | null;
    descripcion?: string | null;
  }) => Promise<number[]>;
  // RecetaIngrediente additional methods
  getRecetaIngredientesActivos: (recetaId: number) => Promise<RecetaIngrediente[]>;
  calcularCostoIngrediente: (recetaIngredienteId: number) => Promise<number>;
  validarStockIngrediente: (recetaIngredienteId: number) => Promise<boolean>;
  // Stock Movimiento methods
  getStockMovimientos: () => Promise<StockMovimiento[]>;
  getStockMovimientosByProducto: (productoId: number) => Promise<StockMovimiento[]>;
  createStockMovimiento: (stockMovimientoData: any) => Promise<StockMovimiento>;
  updateStockMovimiento: (stockMovimientoId: number, stockMovimientoData: any) => Promise<any>;
  deleteStockMovimiento: (stockMovimientoId: number) => Promise<any>;
  procesarStockVenta: (ventaId: number) => Promise<any>;
  revertirStockVenta: (ventaId: number) => Promise<any>;
  getEstadoCobroVenta: (ventaId: number) => Promise<any>;
  getVentaRapidaAbierta: (cajaId: number) => Promise<any>;
  registrarCobroParcial: (ventaId: number, payload: any) => Promise<any>;
  anularCobroParcial: (cobroParcialId: number) => Promise<any>;
  // Additional helper methods
  searchProductosByNombre: (nombre: string, mode?: 'venta' | 'compra') => Promise<Producto[]>;
  getProductosByTipo: (tipo: string) => Promise<Producto[]>;
  getProductosWithStock: () => Promise<Producto[]>;
  // Conversion Moneda methods
  getConversionesMoneda: () => Promise<ConversionMoneda[]>;
  createConversionMoneda: (conversionData: any) => Promise<ConversionMoneda>;
  updateConversionMoneda: (conversionId: number, conversionData: any) => Promise<any>;
  deleteConversionMoneda: (conversionId: number) => Promise<any>;
  // Configuracion Monetaria methods
  getConfiguracionMonetaria: () => Promise<ConfiguracionMonetaria>;
  createConfiguracionMonetaria: (configData: any) => Promise<ConfiguracionMonetaria>;
  updateConfiguracionMonetaria: (configId: number, configData: any) => Promise<any>;
  // ✅ NUEVO: Métodos para gestión de costos de recetas
  recalculateRecipeCost: (recetaId: number) => Promise<{ success: boolean; costoCalculado: number }>;
  recalculateAllRecipeCosts: () => Promise<any[]>;
  getPreciosCostoReceta: (recetaId: number) => Promise<PrecioCosto[]>;
  // Receta fases / materiales
  getRecetaFases: (recetaId: number) => Promise<any[]>;
  createRecetaFase: (data: any) => Promise<any>;
  updateRecetaFase: (faseId: number, data: any) => Promise<any>;
  deleteRecetaFase: (faseId: number) => Promise<any>;
  reorderRecetaFases: (recetaId: number, ordenIds: number[]) => Promise<any>;
  setRecetaFaseIngredientes: (faseId: number, recetaIngredienteIds: number[]) => Promise<any>;
  getRecetaMateriales: (recetaId: number) => Promise<any[]>;
  createRecetaMaterial: (data: any) => Promise<any>;
  updateRecetaMaterial: (materialId: number, data: any) => Promise<any>;
  deleteRecetaMaterial: (materialId: number) => Promise<any>;
  exportRecetaPdf: (recetaId: number) => Promise<any>;
  // Sabor methods
  getSabores: () => Promise<string[]>;
  createOrUpdateSabor: (saborData: any) => Promise<{ success: boolean, message: string }>;
  getSaborDetails: (categoria: string) => Promise<any>;

  // ✅ NUEVO: Endpoint para el asistente de ingredientes
  getRecetasIdsPorVariacionIds: (variacionIds: number[]) => Promise<{ [variacionId: number]: number }>;

  // PdvAtajoGrupo
  getPdvAtajoGrupos: () => Promise<any[]>;
  getPdvAtajoGrupo: (id: number) => Promise<any>;
  createPdvAtajoGrupo: (data: any) => Promise<any>;
  updatePdvAtajoGrupo: (id: number, data: any) => Promise<any>;
  deletePdvAtajoGrupo: (id: number) => Promise<any>;
  reorderPdvAtajoGrupos: (orderedIds: number[]) => Promise<any>;
  // PdvAtajoItem
  getPdvAtajoItems: () => Promise<any[]>;
  getPdvAtajoItem: (id: number) => Promise<any>;
  getPdvAtajoItemsByGrupo: (grupoId: number) => Promise<any[]>;
  createPdvAtajoItem: (data: any) => Promise<any>;
  updatePdvAtajoItem: (id: number, data: any) => Promise<any>;
  deletePdvAtajoItem: (id: number) => Promise<any>;
  // PdvAtajoGrupoItem (join)
  assignAtajoItemToGrupo: (grupoId: number, itemId: number, posicion: number) => Promise<any>;
  removeAtajoItemFromGrupo: (grupoId: number, itemId: number) => Promise<any>;
  reorderAtajoItemsInGrupo: (grupoId: number, orderedItemIds: number[]) => Promise<any>;
  // PdvAtajoItemProducto (join)
  getPdvAtajoItemProductos: (atajoItemId: number) => Promise<any[]>;
  assignProductoToAtajoItem: (atajoItemId: number, productoId: number, data?: any) => Promise<any>;
  removeProductoFromAtajoItem: (id: number) => Promise<any>;
  reorderProductosInAtajoItem: (atajoItemId: number, orderedIds: number[]) => Promise<any>;

  // Caja Mayor
  getCajasMayor: () => Promise<any[]>;
  getCajaMayor: (id: number) => Promise<any>;
  createCajaMayor: (data: any) => Promise<any>;
  updateCajaMayor: (id: number, data: any) => Promise<any>;
  cerrarCajaMayor: (id: number) => Promise<any>;
  getCajaMayorSaldos: (cajaMayorId: number) => Promise<any[]>;
  recalcularSaldos: (cajaMayorId: number) => Promise<any>;
  getCajaMayorMovimientos: (cajaMayorId: number, filtros?: any) => Promise<any>;
  getCajaMayorMovimientosConsolidados: (cajaMayorId: number, filtros?: any) => Promise<any>;
  createCajaMayorMovimiento: (data: any) => Promise<any>;
  anularCajaMayorMovimiento: (id: number, motivo: string) => Promise<any>;
  getCajaMayorConfiguracion: (cajaMayorId: number) => Promise<any>;
  saveCajaMayorConfiguracion: (
    cajaMayorId: number,
    data: {
      formaPagoIds?: number[];
      cuentaBancariaIds: number[];
      mostrarCuentasPorPagar?: boolean;
      mostrarCuentasPorCobrar?: boolean;
      /** Tope de descuento al cobrar CPC, en % del cobro. null = sin tope. */
      descuentoCpcMaxPorcentaje?: number | null;
    }
  ) => Promise<any>;
  getCuentaBancariaResumen: (cuentaBancariaId: number) => Promise<any>;
  getCuentasBancariasResumenes: (ids: number[]) => Promise<any[]>;
  getCajaMayorCppResumen: () => Promise<any[]>;
  getCajaMayorCpcResumen: () => Promise<any[]>;
  getGastoCategorias: () => Promise<any[]>;
  getGastoCategoria: (id: number) => Promise<any>;
  createGastoCategoria: (data: any) => Promise<any>;
  updateGastoCategoria: (id: number, data: any) => Promise<any>;
  deleteGastoCategoria: (id: number) => Promise<any>;
  getGastos: (filtros?: any) => Promise<any[]>;
  getGasto: (id: number) => Promise<any>;
  createGasto: (data: any) => Promise<any>;
  anularGasto: (id: number, motivo: string) => Promise<any>;
  editGasto: (gastoId: number, data: any) => Promise<any>;
  createPagoJornal: (data: any) => Promise<any[]>;
  solBandeja: (filtros?: any) => Promise<any>;
  solConsultar: (id: number, texto: string) => Promise<any>;
  solRechazar: (id: number, motivo: string) => Promise<any>;
  solAprobar: (id: number, comentario?: string) => Promise<any>;
  fichaGet: (funcionarioId: number) => Promise<any>;
  fichaGuardar: (funcionarioId: number, data: any) => Promise<any>;
  fichaVerificar: (funcionarioId: number) => Promise<any>;
  getJornalerosPdv: () => Promise<any>;
  getReporteJornales: (filtros?: any) => Promise<any>;
  createGastoCaja: (data: any) => Promise<any>;
  getGastosCaja: (cajaId: number, incluirAnulados?: boolean) => Promise<any[]>;
  getGastoCaja: (gastoId: number) => Promise<any>;
  editGastoCaja: (gastoId: number, data: any) => Promise<any>;
  anularGastoCaja: (gastoId: number, motivo?: string, opts?: { ajuste?: { motivo?: string } }) => Promise<any>;
  crearValeCaja: (data: any) => Promise<any>;
  pagarValeCaja: (data: any) => Promise<any>;
  crearCompraSimplificadaCaja: (data: any) => Promise<any>;
  pagarCompraCuotaCaja: (data: any) => Promise<any>;
  anularEgresoCaja: (egresoId: number, motivo?: string) => Promise<any>;
  getEgresosCaja: (cajaId: number, incluirAnulados?: boolean) => Promise<any[]>;
  getValesPendientesFuncionario: (funcionarioId: number) => Promise<any[]>;
  buscarGlobal: (termino: string) => Promise<any>;
  getMenuConfig: () => Promise<any[]>;
  saveMenuConfig: (items: any[]) => Promise<any>;
  editCajaMayorMovimiento: (movId: number, data: any) => Promise<any>;
  getGastosProgramados: () => Promise<any[]>;
  getRetirosCaja: (filtros?: any) => Promise<any[]>;
  getRetiroCaja: (id: number) => Promise<any>;
  createRetiroCaja: (data: any) => Promise<any>;
  ingresarRetiroCaja: (retiroId: number, cajaMayorId: number) => Promise<any>;
  generarRetiroCierreCaja: (cajaId: number) => Promise<any>;
  puedeAjustarCaja: (cajaId: number) => Promise<any>;
  finalizarAjusteCaja: (cajaId: number, motivo?: string) => Promise<any>;
  egresoCajaInicial: (data: any) => Promise<any>;
  abrirCajaDesdeConteo: (conteoId: number, dispositivoId: number) => Promise<any>;

  // Banking - CuentasBancarias
  getCuentasBancarias: () => Promise<any[]>;
  getCuentaBancaria: (id: number) => Promise<any>;
  createCuentaBancaria: (data: any) => Promise<any>;
  updateCuentaBancaria: (id: number, data: any) => Promise<any>;
  deleteCuentaBancaria: (id: number) => Promise<any>;

  // Banking - MaquinasPos
  getMaquinasPos: () => Promise<any[]>;
  getMaquinaPos: (id: number) => Promise<any>;
  createMaquinaPos: (data: any) => Promise<any>;
  updateMaquinaPos: (id: number, data: any) => Promise<any>;
  deleteMaquinaPos: (id: number) => Promise<any>;

  // Banking - AcreditacionesPos
  getAcreditacionesPos: (filtros?: any) => Promise<any>;
  getAcreditacionPos: (id: number) => Promise<any>;
  createAcreditacionPos: (data: any) => Promise<any>;
  getMaquinaPosReglas: (maquinaPosId: number) => Promise<any>;
  saveMaquinaPosRegla: (data: any) => Promise<any>;
  deleteMaquinaPosRegla: (id: number) => Promise<any>;
  cargarReglasObservadasPos: (maquinaPosId: number, proveedor: string) => Promise<any>;
  sugerirConciliacionPos: (params: any) => Promise<any>;
  conciliarAcreditacionesPos: (params: any) => Promise<any>;
  deshacerConciliacionPos: (id: number) => Promise<any>;
  getConciliacionesPos: (cuentaBancariaId?: number) => Promise<any>;
  getResumenAcreditacionesPos: (params: any) => Promise<any>;
  procesarAcreditacionesAuto: () => Promise<any>;
  verificarAcreditacionPos: (id: number, montoAcreditado: number) => Promise<any>;
  getAcreditacionesPendientes: () => Promise<any[]>;
  acreditarTransferenciaBancaria: (payload: any) => Promise<any>;

  // Compra Categorias (Fase 3)
  getCompraItemClases: (opts?: any) => Promise<any[]>;
  createCompraItemClase: (data: any) => Promise<any>;
  updateCompraItemClase: (id: number, data: any) => Promise<any>;
  getAliasProductosProveedor: (proveedorId: number, opts?: any) => Promise<any[]>;
  upsertAliasProducto: (data: any) => Promise<any>;
  getReporteComprasPorClase: (params: any) => Promise<any>;
  getCompraCategorias: () => Promise<any[]>;
  createCompraCategoria: (data: any) => Promise<any>;
  updateCompraCategoria: (id: number, data: any) => Promise<any>;
  deleteCompraCategoria: (id: number) => Promise<any>;

  // Compra Cuotas
  getCompraCuotas: (compraId: number) => Promise<any[]>;
  setCompraCuotas: (compraId: number, cuotas: any[]) => Promise<any[]>;
  pagarCompraCuota: (payload: any) => Promise<any>;

  // Cuentas Por Pagar
  getCuentasPorPagar: (filtros?: any) => Promise<any>;
  getCuentaPorPagar: (id: number) => Promise<any>;
  createCuentaPorPagar: (data: any) => Promise<any>;
  updateCuentaPorPagar: (id: number, data: any) => Promise<any>;
  cancelarCuentaPorPagar: (id: number) => Promise<any>;
  getCuentaPorPagarCuotas: (cppId: number) => Promise<any[]>;
  pagarCppCuota: (payload: any) => Promise<any>;
  pagarCppCuotaMixto: (payload: any) => Promise<any>;
  anularPagoMixtoCuota: (payload: any) => Promise<any>;
  getCuotasConPagoMixto: (cuentaPorPagarId: number) => Promise<any>;
  pagarCuotasComprasLote: (payload: any) => Promise<any>;
  getObligacionesPendientes: (concepto: string, filtros?: any) => Promise<any>;
  registrarPagoConsolidado: (payload: any) => Promise<any>;
  getPagoConsolidadoDetalle: (pagoId: number) => Promise<any>;
  anularPagoConsolidado: (pagoId: number, motivo?: string) => Promise<any>;
  getCuotasPendientesCompras: (filtros?: any) => Promise<any[]>;
  cancelarCppCuota: (payload: any) => Promise<any>;

  // Dashboard Shortcuts
  getDashboardShortcuts: (dashboardKey?: string) => Promise<any[]>;
  createDashboardShortcut: (data: any) => Promise<any>;
  updateDashboardShortcut: (id: number, data: any) => Promise<any>;
  deleteDashboardShortcut: (id: number) => Promise<any>;

  // Onboarding tasks
  getOnboardingStatus: () => Promise<any>;
  markOnboardingTask: (payload: { taskKey: string; action: 'MANUAL' | 'SKIPPED' | 'RESET' }) => Promise<any>;

  // Empresa (singleton)
  getEmpresa: () => Promise<any>;
  updateEmpresa: (data: any) => Promise<any>;

  // Cotizaciones de mercado (scraping on-demand)
  getCotizacionMercado: () => Promise<any>;

  // Fase 4: Entradas Varias
  getEntradaVariaCategorias: () => Promise<any[]>;
  getEntradaVariaCategoria: (id: number) => Promise<any>;
  createEntradaVariaCategoria: (data: any) => Promise<any>;
  updateEntradaVariaCategoria: (id: number, data: any) => Promise<any>;
  deleteEntradaVariaCategoria: (id: number) => Promise<any>;
  getEntradasVarias: (filtros?: any) => Promise<any>;
  getEntradaVaria: (id: number) => Promise<any>;
  createEntradaVaria: (data: any) => Promise<any>;
  anularEntradaVaria: (id: number, motivo: string) => Promise<any>;

  // Fase 4: Operaciones Financieras
  getOperacionFinancieraCategorias: () => Promise<any[]>;
  getOperacionFinancieraCategoria: (id: number) => Promise<any>;
  createOperacionFinancieraCategoria: (data: any) => Promise<any>;
  updateOperacionFinancieraCategoria: (id: number, data: any) => Promise<any>;
  deleteOperacionFinancieraCategoria: (id: number) => Promise<any>;
  getOperacionesFinancieras: (filtros?: any) => Promise<any>;
  getOperacionFinanciera: (id: number) => Promise<any>;
  createOperacionFinanciera: (data: any) => Promise<any>;
  anularOperacionFinanciera: (id: number, motivo: string) => Promise<any>;

  // Movimientos bancarios (historico unificado + manuales)
  getMovimientosCuentaBancaria: (cuentaBancariaId: number, filtros?: any) => Promise<any>;
  createMovimientoBancario: (data: any) => Promise<any>;

  // Fase 4: Chequeras + Cheques
  getChequeras: () => Promise<any[]>;
  getChequera: (id: number) => Promise<any>;
  createChequera: (data: any) => Promise<any>;
  updateChequera: (id: number, data: any) => Promise<any>;
  deleteChequera: (id: number) => Promise<any>;
  getCheques: (filtros?: any) => Promise<any>;
  getCheque: (id: number) => Promise<any>;
  emitirCheque: (data: any) => Promise<any>;
  cobrarCheque: (id: number, data?: any) => Promise<any>;
  anularCheque: (id: number, motivo: string) => Promise<any>;

  // RRHH - Permisos
  getPermissions: (modulo?: string) => Promise<any[]>;
  getAllPermissions: () => Promise<any[]>;
  createPermission: (data: any) => Promise<any>;
  updatePermission: (id: number, data: any) => Promise<any>;
  deletePermission: (id: number) => Promise<any>;
  getRolePermissions: (roleId: number) => Promise<any[]>;
  setRolePermissions: (roleId: number, permissionIds: number[]) => Promise<any>;
  getPermissionsByUser: (userId: number) => Promise<any[]>;
  seedPermissions: () => Promise<any>;

  // RRHH - Configuracion
  getConfiguracionesRrhh: () => Promise<any[]>;
  getConfiguracionRrhh: (clave: string) => Promise<any>;
  createConfiguracionRrhh: (data: any) => Promise<any>;
  updateConfiguracionRrhh: (id: number, data: any) => Promise<any>;
  deleteConfiguracionRrhh: (id: number) => Promise<any>;
  seedConfiguracionRrhh: () => Promise<any>;

  // RRHH - Cargos
  getCargos: () => Promise<any[]>;
  getCargo: (id: number) => Promise<any>;
  createCargo: (data: any) => Promise<any>;
  updateCargo: (id: number, data: any) => Promise<any>;
  deleteCargo: (id: number) => Promise<any>;

  // RRHH - Funcionarios
  getFuncionarios: (filtros?: any) => Promise<any[]>;
  getFuncionario: (id: number) => Promise<any>;
  createFuncionario: (data: any) => Promise<any>;
  updateFuncionario: (id: number, data: any) => Promise<any>;
  cambiarCargoFuncionario: (id: number, data: any) => Promise<any>;
  cambiarSalarioFuncionario: (id: number, data: any) => Promise<any>;
  egresarFuncionario: (id: number, data: any) => Promise<any>;
  getHistoricoCargos: (funcionarioId: number) => Promise<any[]>;
  getHistoricoSalarios: (funcionarioId: number) => Promise<any[]>;
  getFuncionarioResumenFinanciero: (funcionarioId: number) => Promise<any>;
  getFuncionarioDeCliente: (clienteId: number) => Promise<any>;

  // RRHH - Documentos
  getFuncionarioDocumentos: (funcionarioId: number) => Promise<any[]>;
  uploadFuncionarioDocumento: (payload: any) => Promise<any>;
  deleteFuncionarioDocumento: (id: number) => Promise<any>;
  getFuncionarioDocumentoBase64: (id: number) => Promise<any>;
  updateFuncionarioDocumento: (id: number, data: any) => Promise<any>;

  // RRHH - Turnos
  getTurnos: () => Promise<any[]>;
  getTurno: (id: number) => Promise<any>;
  createTurno: (data: any) => Promise<any>;
  updateTurno: (id: number, data: any) => Promise<any>;
  deleteTurno: (id: number) => Promise<any>;
  asignarTurnoFuncionario: (data: any) => Promise<any>;
  cerrarFuncionarioTurno: (id: number, fechaHasta?: Date) => Promise<any>;
  updateFuncionarioTurno: (id: number, data: any) => Promise<any>;
  getFuncionarioTurnos: (funcionarioId: number) => Promise<any[]>;

  // RRHH - Asistencias
  getAsistencias: (filtros?: any) => Promise<any[]>;
  getAsistencia: (id: number) => Promise<any>;
  createAsistencia: (data: any) => Promise<any>;
  updateAsistencia: (id: number, data: any) => Promise<any>;
  justificarAsistencia: (id: number, data: any) => Promise<any>;
  marcarAsistenciaMasiva: (payload: any) => Promise<any>;

  // RRHH - Reconocimiento facial
  enrolarRostro: (data: any) => Promise<any>;
  getRostrosFuncionario: (funcionarioId: number) => Promise<any[]>;
  eliminarRostro: (id: number) => Promise<any>;
  ficharFacial: (payload: any) => Promise<any>;
  getFaceModelsStatus: () => Promise<any>;
  downloadFaceModels: () => Promise<any>;
  getFaceModelsBaseUrl: () => Promise<any>;

  // RRHH - Penalizaciones
  getPenalizaciones: (filtros?: any) => Promise<any[]>;
  createPenalizacion: (data: any) => Promise<any>;
  updatePenalizacion: (data: any) => Promise<any>;
  anularPenalizacion: (id: number) => Promise<any>;

  // RRHH - Feriados
  getFeriados: (anio?: number) => Promise<any[]>;
  createFeriado: (data: any) => Promise<any>;
  updateFeriado: (id: number, data: any) => Promise<any>;
  deleteFeriado: (id: number) => Promise<any>;

  // RRHH - Horas extra
  getHorasExtra: (filtros?: any) => Promise<any[]>;
  createHoraExtra: (data: any) => Promise<any>;
  anularHoraExtra: (id: number) => Promise<any>;

  // RRHH - Vales + Motivos
  getMotivosVale: () => Promise<any[]>;
  createMotivoVale: (data: any) => Promise<any>;
  updateMotivoVale: (id: number, data: any) => Promise<any>;
  deleteMotivoVale: (id: number) => Promise<any>;
  getVales: (filtros?: any) => Promise<any[]>;
  getValesPendientesDescuento: (funcionarioId: number) => Promise<any[]>;
  createVale: (data: any) => Promise<any>;
  crearValeConfirmado: (data: any) => Promise<any>;
  confirmarVale: (id: number, payload: any) => Promise<any>;
  anularVale: (id: number, motivo: string) => Promise<any>;
  marcarValeDescontado: (id: number, liquidacionId: number) => Promise<any>;

  // RRHH - Liquidacion conceptos
  getLiquidacionConceptos: () => Promise<any[]>;
  seedLiquidacionConceptos: () => Promise<any>;
  updateLiquidacionConcepto: (id: number, data: any) => Promise<any>;

  // RRHH - Liquidaciones de sueldo
  getLiquidacionesSueldo: (filtros?: any) => Promise<any[]>;
  getLiquidacionSueldo: (id: number) => Promise<any>;
  generarLiquidacionBorrador: (payload: any) => Promise<any>;
  agregarItemLiquidacion: (liquidacionId: number, data: any) => Promise<any>;
  getCpcCuotasAbiertasFuncionario: (funcionarioId: number, liquidacionId?: number) => Promise<any>;
  cobrarCpcPorLiquidacion: (payload: any) => Promise<any>;
  revertirCobroCpcPorLiquidacion: (payload: any) => Promise<any>;
  eliminarItemLiquidacion: (itemId: number) => Promise<any>;
  aprobarLiquidacionSueldo: (id: number) => Promise<any>;
  volverBorradorLiquidacionSueldo: (id: number) => Promise<any>;
  marcarRevisadoLiquidacion: (id: number) => Promise<any>;
  quitarRevisadoLiquidacion: (id: number) => Promise<any>;
  ejecutarAprobacionAutomaticaLiquidaciones: (payload: any) => Promise<any>;
  pagarLiquidacionSueldo: (id: number, payload: any) => Promise<any>;
  anularLiquidacionSueldo: (id: number, motivo: string) => Promise<any>;

  // RRHH - Bonos
  getBonos: (filtros?: any) => Promise<any[]>;
  createBono: (data: any) => Promise<any>;
  anularBono: (id: number) => Promise<any>;

  // RRHH - Aguinaldos
  getAguinaldos: (filtros?: any) => Promise<any[]>;
  calcularAguinaldosAnio: (anio: number) => Promise<any>;
  aprobarAguinaldo: (id: number) => Promise<any>;
  volverCalculadoAguinaldo: (id: number) => Promise<any>;
  pagarAguinaldo: (id: number, payload: any) => Promise<any>;
  anularPagoAguinaldo: (id: number, motivo?: string | { pagoId?: number; motivo?: string }) => Promise<any>;
  fijarMontoAguinaldo: (id: number, payload: { monto: number | null; motivo?: string }) => Promise<any>;
  crearAguinaldoManual: (payload: { funcionarioId: number; anio: number; monto: number; motivo: string }) => Promise<any>;
  getMovimientosAguinaldoSinEnlazar: (filtros?: any) => Promise<any[]>;
  marcarAguinaldoPagadoExterno: (id: number, payload: any) => Promise<any>;

  // RRHH - Vacaciones
  getVacaciones: (filtros?: any) => Promise<any[]>;
  getVacacion: (id: number) => Promise<any>;
  generarVacacionesFuncionario: (funcionarioId: number) => Promise<any>;
  programarVacacionPeriodo: (payload: any) => Promise<any>;
  marcarPeriodoGozado: (periodoId: number) => Promise<any>;
  cancelarVacacionPeriodo: (periodoId: number) => Promise<any>;
  venderDiasVacacion: (payload: any) => Promise<any>;
  anularVentaVacacion: (ventaId: number) => Promise<any>;

  // RRHH - Liquidacion final
  getLiquidacionesFinal: (filtros?: any) => Promise<any[]>;
  getLiquidacionFinal: (id: number) => Promise<any>;
  generarLiquidacionFinal: (payload: any) => Promise<any>;
  aprobarLiquidacionFinal: (id: number) => Promise<any>;
  pagarLiquidacionFinal: (id: number, payload: any) => Promise<any>;

  // Comisiones - Reglas
  getReglasComision: (filtros?: any) => Promise<any[]>;
  getReglaComision: (id: number) => Promise<any>;
  createReglaComision: (data: any) => Promise<any>;
  updateReglaComision: (id: number, data: any) => Promise<any>;
  deleteReglaComision: (id: number) => Promise<any>;
  getFuncionariosRegla: (reglaId: number) => Promise<any[]>;
  asignarFuncionarioRegla: (data: any) => Promise<any>;
  desasignarFuncionarioRegla: (asignacionId: number) => Promise<any>;

  // Comisiones - Liquidaciones
  getLiquidacionesComision: (filtros?: any) => Promise<any[]>;
  getLiquidacionComision: (id: number) => Promise<any>;
  generarLiquidacionComision: (payload: any) => Promise<any>;
  generarLiquidacionesComisionMes: (periodo: string) => Promise<any>;
  aprobarLiquidacionComision: (id: number) => Promise<any>;
  agregarItemManualLiquidacionComision: (payload: any) => Promise<any>;
  eliminarItemLiquidacionComision: (itemId: number) => Promise<any>;
  anularLiquidacionComision: (id: number) => Promise<any>;

  // Comisiones - Equipos
  getEquiposComision: (filtros?: any) => Promise<any[]>;
  getEquipoComision: (id: number) => Promise<any>;
  createEquipoComision: (data: any) => Promise<any>;
  updateEquipoComision: (id: number, data: any) => Promise<any>;
  deleteEquipoComision: (id: number) => Promise<any>;
  agregarMiembroEquipo: (payload: any) => Promise<any>;
  eliminarMiembroEquipo: (miembroId: number) => Promise<any>;
  actualizarPorcentajeMiembro: (payload: any) => Promise<any>;
  asignarReglaEquipo: (payload: any) => Promise<any>;
  desasignarReglaEquipo: (asignacionId: number) => Promise<any>;
  evaluarEquipoPeriodo: (payload: any) => Promise<any>;

  // Cuentas por Cobrar (Fase 7)
  getCuentasPorCobrar: (filtros?: any) => Promise<any>;
  getCuentaPorCobrar: (id: number) => Promise<any>;
  createCuentaPorCobrar: (data: any) => Promise<any>;
  updateCuentaPorCobrar: (id: number, data: any) => Promise<any>;
  cancelarCuentaPorCobrar: (payload: any) => Promise<any>;
  reactivarCuentaPorCobrar: (payload: any) => Promise<any>;
  getCuentaPorCobrarCuotas: (cpcId: number) => Promise<any[]>;
  cobrarCpcCuota: (payload: any) => Promise<any>;
  anularCobroCpcCuota: (payload: any) => Promise<any>;
  recalcularSaldoCliente: (clienteId: number) => Promise<any>;
  getConvenios: (filtros?: any) => Promise<any[]>;
  getConvenio: (id: number) => Promise<any>;
  createConvenio: (data: any) => Promise<any>;
  updateConvenio: (id: number, data: any) => Promise<any>;
  deleteConvenio: (id: number) => Promise<any>;
  setConvenioClientes: (payload: any) => Promise<any>;
  getCobroConsolidadoPreview: (convenioId: number) => Promise<any>;
  registrarCobroConsolidado: (payload: any) => Promise<any>;
  getCobrosConsolidados: (filtros?: any) => Promise<any[]>;
  getCobroConsolidado: (id: number) => Promise<any>;
  exportCobroConsolidadoPreviewPdf: (convenioId: number) => Promise<any>;
  exportReciboCobroConsolidadoPdf: (cobroConsolidadoId: number) => Promise<any>;
  getClienteEstadoCuenta: (clienteId: number) => Promise<any>;
  getMovimientosClienteStats: (clienteId: number) => Promise<any>;
  cobrarVentaCredito: (payload: any) => Promise<any>;

  // Movimientos Cliente (Fase 7)
  getMovimientosCliente: (clienteId: number, filtros?: any) => Promise<any>;
  getSaldoCliente: (clienteId: number) => Promise<any>;

  // Notificaciones RRHH (Fase 8)
  getNotificacionesRrhh: (filtros?: any) => Promise<any[]>;
  marcarNotificacionLeida: (id: number) => Promise<any>;
  marcarTodasNotificacionesLeidas: (usuarioId?: number) => Promise<any>;
  generarNotificacionesRrhh: () => Promise<any>;
  countNotificacionesNoLeidas: (usuarioId?: number) => Promise<any>;

  // Dashboard RRHH (Fase 8)
  getDashboardRrhhKpis: (periodo: string) => Promise<any>;

  // Dashboards por dominio
  getCajasSelector: (params?: any) => Promise<any>;
  getDashboardVentasKpis: (param?: any) => Promise<any>;
  getDashboardComprasKpis: (rango?: string) => Promise<any>;
  getDashboardProductosKpis: (rango?: string) => Promise<any>;
  getDashboardFinancieroKpis: () => Promise<any>;
  getDashboardCajaMayorKpis: (rango?: string) => Promise<any>;
  getReporteVentasCierre: (params: any) => Promise<any>;
  getReporteFinanzasCierre: (params: any) => Promise<any>;
  enviarReporteWhatsapp: (params: { base64: string; caption?: string; fileName?: string; destino?: string }) => Promise<any>;

  // Reportes RRHH (Fase 8)
  getReporteLiquidacionesMesData: (periodo: string) => Promise<any>;
  exportReporteLiquidacionesMesExcel: (periodo: string) => Promise<any>;
  exportReporteLiquidacionesMesPdf: (periodo: string) => Promise<any>;
  getReporteAsistenciaMesData: (periodo: string, funcionarioId?: number) => Promise<any>;
  exportReporteAsistenciaMesExcel: (periodo: string, funcionarioId?: number) => Promise<any>;
  getReporteValesMesData: (periodo: string) => Promise<any>;
  exportReporteValesMesExcel: (periodo: string) => Promise<any>;
  getReportePrestamosActivosData: () => Promise<any>;
  exportReportePrestamosActivosExcel: () => Promise<any>;
  getReporteComisionesMesData: (periodo: string) => Promise<any>;
  exportReporteComisionesMesExcel: (periodo: string) => Promise<any>;
  exportReciboLiquidacionPdf: (liquidacionId: number) => Promise<any>;
  exportReciboAguinaldoPdf: (aguinaldoId: number) => Promise<any>;
  getReporteAguinaldoAnualData: (anio: number) => Promise<any>;
  exportReporteAguinaldoAnualExcel: (anio: number) => Promise<any>;
  exportReporteAguinaldoAnualPdf: (anio: number) => Promise<any>;
  getReporteResumenIpsData: (periodo: string) => Promise<any>;
  exportReporteResumenIpsExcel: (periodo: string) => Promise<any>;
}


/**
 * Implementación del repositorio usando Electron IPC.
 *
 * F2: por DI, los componentes inyectan `RepositoryService` (abstract) y
 * la factory en `app.module.ts` decide entre esta clase (modo standalone
 * o server) y `RepositoryHttpService` (modo cliente).
 *
 * `providedIn: 'root'` se mantiene para que Angular pueda crear instancias
 * cuando un provider lo requiera. La factory en app.module también puede
 * inyectarla via `deps: [RepositoryIpcService]` si necesita ambas para
 * decidir.
 */
@Injectable({
  providedIn: 'root'
})
export class RepositoryIpcService extends RepositoryService {
  private api: ElectronAPI;
  private currentUserSubject = new BehaviorSubject<Usuario | null>(null);

  constructor() {
    super();
    // Use type assertion to cast window.api to our interface
    this.api = (window as any).api as ElectronAPI;

    // Check for stored user on init and set up periodic refresh
    this.loadCurrentUser();

    // Set up a periodic refresh to ensure current user state stays in sync
    setInterval(() => this.loadCurrentUser(), 60000); // Refresh every minute
  }

  // Method to load the current user from main process
  private async loadCurrentUser(): Promise<void> {
    try {
      const usuario = await this.api.getCurrentUser();
      if (usuario) {
        this.currentUserSubject.next(usuario);
      } else if (this.currentUserSubject.value) {
        this.currentUserSubject.next(null);
      }
    } catch (error) {
      console.error('Error loading current user:', error);
      this.currentUserSubject.next(null);
    }
  }

  // Get the current user
  getCurrentUser(): Observable<Usuario | null> {
    return this.currentUserSubject.asObservable();
  }

  // Get current user ID
  getCurrentUserId(): number | undefined {
    return this.currentUserSubject.value?.id;
  }

  // Set the current user (Angular state local).
  // P0-2: ya no toca el main process; el currentUser del main se setea
  // en el handler `login` (post-verify password) y se limpia en `logout`.
  // Para recuperar la sesion tras un reload, usar `restoreSession(...)`.
  setCurrentUser(usuario: Usuario | null): void {
    this.currentUserSubject.next(usuario);
  }

  // Pedir al main que restaure la sesion: el main verifica JWT + sesion
  // activa en BD y setea el currentUser desde la fila de BD (no desde
  // el payload del cliente).
  restoreSession(sessionId: number, token: string): Observable<{ success: boolean; usuario?: Usuario; message?: string }> {
    return from(this.api.restoreSession(sessionId, token));
  }

  // Persona methods
  getPersonas(): Observable<Persona[]> {
    return from(this.api.getPersonas());
  }

  getPersona(personaId: number): Observable<Persona> {
    return from(this.api.getPersona(personaId));
  }

  createPersona(personaData: Partial<Persona>): Observable<Persona> {
    const currentUserId = this.getCurrentUserId();
    return from(this.api.createPersona(personaData, currentUserId));
  }

  updatePersona(personaId: number, personaData: Partial<Persona>): Observable<any> {
    const currentUserId = this.getCurrentUserId();
    return from(this.api.updatePersona(personaId, personaData, currentUserId));
  }

  deletePersona(personaId: number): Observable<any> {
    const currentUserId = this.getCurrentUserId();
    return from(this.api.deletePersona(personaId, currentUserId));
  }

  // Usuario methods
  getUsuarios(): Observable<Usuario[]> {
    return from(this.api.getUsuarios());
  }

  getUsuario(usuarioId: number): Observable<Usuario> {
    return from(this.api.getUsuario(usuarioId));
  }

  createUsuario(usuarioData: Partial<Usuario>): Observable<Usuario> {
    return from(this.api.createUsuario(usuarioData));
  }

  updateUsuario(usuarioId: number, usuarioData: Partial<Usuario>): Observable<any> {
    return from(this.api.updateUsuario(usuarioId, usuarioData));
  }

  deleteUsuario(usuarioId: number): Observable<any> {
    return from(this.api.deleteUsuario(usuarioId));
  }

  changePassword(usuarioId: number, currentPassword: string, newPassword: string): Observable<{ success: boolean; usuario?: Usuario; message?: string }> {
    return from(this.api.changePassword(usuarioId, currentPassword, newPassword));
  }

  // Role methods
  getRoles(): Observable<Role[]> {
    return from(this.api.getRoles());
  }

  getRole(roleId: number): Observable<Role> {
    return from(this.api.getRole(roleId));
  }

  createRole(roleData: Partial<Role>): Observable<Role> {
    return from(this.api.createRole(roleData));
  }

  updateRole(roleId: number, roleData: Partial<Role>): Observable<any> {
    return from(this.api.updateRole(roleId, roleData));
  }

  deleteRole(roleId: number): Observable<any> {
    return from(this.api.deleteRole(roleId));
  }

  // Usuario-Role methods
  getUsuarioRoles(usuarioId: number): Observable<UsuarioRole[]> {
    return from(this.api.getUsuarioRoles(usuarioId));
  }

  assignRoleToUsuario(usuarioId: number, roleId: number): Observable<any> {
    return from(this.api.assignRoleToUsuario(usuarioId, roleId));
  }

  removeRoleFromUsuario(usuarioRoleId: number): Observable<any> {
    return from(this.api.removeRoleFromUsuario(usuarioRoleId));
  }

  // TipoCliente methods
  getTipoClientes(): Observable<TipoCliente[]> {
    return from(this.api.getTipoClientes());
  }

  getTipoCliente(tipoClienteId: number): Observable<TipoCliente> {
    return from(this.api.getTipoCliente(tipoClienteId));
  }

  createTipoCliente(tipoClienteData: Partial<TipoCliente>): Observable<TipoCliente> {
    return from(this.api.createTipoCliente(tipoClienteData));
  }

  updateTipoCliente(tipoClienteId: number, tipoClienteData: Partial<TipoCliente>): Observable<any> {
    return from(this.api.updateTipoCliente(tipoClienteId, tipoClienteData));
  }

  deleteTipoCliente(tipoClienteId: number): Observable<any> {
    return from(this.api.deleteTipoCliente(tipoClienteId));
  }

  // Cliente methods
  getClientes(filters?: ClienteFilters): Observable<Cliente[]> {
    return from(this.api.getClientes(filters));
  }

  getClientesPaginated(params?: ClientesPaginatedParams): Observable<ClientesPaginatedResult> {
    return from(this.api.getClientesPaginated(params));
  }

  getCliente(clienteId: number): Observable<Cliente> {
    return from(this.api.getCliente(clienteId));
  }

  createCliente(clienteData: Partial<Cliente>): Observable<Cliente> {
    return from(this.api.createCliente(clienteData));
  }

  updateCliente(clienteId: number, clienteData: Partial<Cliente>): Observable<any> {
    return from(this.api.updateCliente(clienteId, clienteData));
  }

  deleteCliente(clienteId: number): Observable<any> {
    return from(this.api.deleteCliente(clienteId));
  }

  // Printer methods
  getPrinters(): Observable<any[]> {
    return from(this.api.getPrinters());
  }
  listSystemPrinters(): Observable<any[]> {
    return from(this.api.listSystemPrinters());
  }

  addPrinter(printer: any): Observable<any> {
    return from(this.api.addPrinter(printer));
  }

  updatePrinter(printerId: number, printer: any): Observable<any> {
    return from(this.api.updatePrinter(printerId, printer));
  }

  deletePrinter(printerId: number): Observable<any> {
    return from(this.api.deletePrinter(printerId));
  }

  printReceipt(orderId: number, printerId: number): Observable<any> {
    return from(this.api.printReceipt(orderId, printerId));
  }

  printTestPage(printerId: number): Observable<any> {
    return from(this.api.printTestPage(printerId));
  }

  getUsuariosPaginated(page: number, pageSize: number, filters?: { nickname?: string; nombrePersona?: string; activo?: string | boolean }): Observable<{items: Usuario[], total: number}> {
    return from(this.api.getUsuariosPaginated(page, pageSize, filters));
  }

  // Auth methods
  login(loginData: {nickname: string, password: string, deviceInfo: DeviceInfo}): Observable<LoginResult> {
    return from(this.api.login(loginData)).pipe(
      map(result => {
        if (result.success && result.usuario) {
          this.currentUserSubject.next(result.usuario);
        }
        return result;
      })
    );
  }

  validateCredentials(data: { nickname: string, password: string }): Observable<any> {
    return from(this.api.validateCredentials(data));
  }

  logout(sessionId: number): Observable<boolean> {
    return from(this.api.logout(sessionId)).pipe(
      map(result => {
        if (result) {
          this.currentUserSubject.next(null);
        }
        return result;
      })
    );
  }

  updateSessionActivity(sessionId: number): Observable<boolean> {
    return from(this.api.updateSessionActivity(sessionId));
  }

  getLoginSessions(usuarioId: number): Observable<LoginSession[]> {
    return from(this.api.getLoginSessions(usuarioId));
  }

  /**
   * Upload an image and return the URL
   * @param formData FormData containing the image file
   * @returns Observable with the uploaded image URL
   */
  uploadImage(formData: FormData): Observable<{ imageUrl: string }> {
    return new Observable<{ imageUrl: string }>(observer => {
      try {
        // Get the file from the FormData
        const file = formData.get('file') as File;

        if (!file) {
          observer.error(new Error('No file found in the form data'));
          return;
        }

        // Generate a unique filename with original extension
        const fileExtension = file.name.split('.').pop() || 'jpg';
        const fileName = `profile_${Date.now()}_${Math.floor(Math.random() * 10000)}.${fileExtension}`;

        // Read the file as a data URL/base64
        const reader = new FileReader();

        reader.onload = async () => {
          try {
            // Get base64 data
            const base64Data = reader.result as string;

            // Save via Electron API
            const result = await this.api.saveProfileImage(base64Data, fileName);

            // Return the result
            observer.next(result);
            observer.complete();
          } catch (error) {
            console.error('Error saving profile image:', error);
            observer.error(error);
          }
        };

        reader.onerror = () => {
          observer.error(new Error('Error reading file'));
        };

        // Read the file as a data URL
        reader.readAsDataURL(file);
      } catch (error) {
        console.error('Error in uploadImage:', error);
        observer.error(error);
      }
    });
  }

  /**
   * Delete a profile image
   * @param imageUrl URL of the image to delete
   * @returns Observable with the deletion result
   */
  deleteProfileImage(imageUrl: string): Observable<boolean> {
    return from(this.api.deleteProfileImage(imageUrl));
  }

  // ===================== GENERIC FILES API =====================
  saveFile(input: { carpeta: string; base64: string; fileName: string; generateThumbnails?: boolean }): Observable<{ url: string; fileName: string; mimeType: string; tamanoBytes: number; thumbUrl?: string; mediumUrl?: string }> {
    return from(this.api.saveFile(input));
  }
  deleteFile(url: string): Observable<{ ok: boolean }> {
    return from(this.api.deleteFile(url));
  }
  readFileBase64(url: string): Observable<{ base64: string; mimeType: string }> {
    return from(this.api.readFileBase64(url));
  }
  openFileWithSystem(url: string): Observable<{ ok: boolean; error?: string }> {
    return from(this.api.openFileWithSystem(url));
  }
  openBase64File(base64: string, fileName: string): Observable<{ ok: boolean; error?: string }> {
    return from(this.api.openBase64File(base64, fileName));
  }

  // ===================== SUBIDA POR QR =====================
  qrUploadCreateSession(input: { carpeta: string; accept?: string; maxSizeMB?: number }): Observable<any> {
    return from(this.api.qrUploadCreateSession(input));
  }
  qrUploadEnableRemote(sessionId: string): Observable<any> {
    return from(this.api.qrUploadEnableRemote(sessionId));
  }
  qrUploadPoll(sessionId: string): Observable<any> {
    return from(this.api.qrUploadPoll(sessionId));
  }
  qrUploadClose(sessionId: string): Observable<any> {
    return from(this.api.qrUploadClose(sessionId));
  }

  // ===================== ADJUNTOS POLIMORFICOS =====================
  getAdjuntos(params: { entidadTipo: string; entidadId: number; tipo?: string }): Observable<any[]> {
    return from(this.api.getAdjuntos(params));
  }
  getAdjuntoById(id: number): Observable<any> {
    return from(this.api.getAdjuntoById(id));
  }
  createAdjunto(data: { entidadTipo: string; entidadId: number; tipo?: string; archivoUrl: string; nombreArchivo: string; mimeType?: string; tamanoBytes?: number; observacion?: string }): Observable<any> {
    return from(this.api.createAdjunto(data));
  }
  updateAdjunto(id: number, data: { tipo?: string; observacion?: string }): Observable<any> {
    return from(this.api.updateAdjunto(id, data));
  }
  deleteAdjunto(id: number): Observable<{ success: boolean; message?: string }> {
    return from(this.api.deleteAdjunto(id));
  }


  // Moneda methods
  getMonedas(): Observable<Moneda[]> {
    return from(this.api.getMonedas());
  }

  getMoneda(monedaId: number): Observable<Moneda> {
    return from(this.api.getMoneda(monedaId));
  }

  getMonedaPrincipal(): Observable<Moneda> {
    return from(this.api.getMonedaPrincipal());
  }

  createMoneda(monedaData: Partial<Moneda>): Observable<Moneda> {
    return from(this.api.createMoneda(monedaData));
  }

  updateMoneda(monedaId: number, monedaData: Partial<Moneda>): Observable<any> {
    return from(this.api.updateMoneda(monedaId, monedaData));
  }

  deleteMoneda(monedaId: number): Observable<any> {
    return from(this.api.deleteMoneda(monedaId));
  }


  // MonedaBillete methods
  getMonedasBilletes(): Observable<MonedaBillete[]> {
    return from(this.api.getMonedasBilletes());
  }

  getMonedaBillete(monedaBilleteId: number): Observable<MonedaBillete> {
    return from(this.api.getMonedaBillete(monedaBilleteId));
  }

  createMonedaBillete(monedaBilleteData: Partial<MonedaBillete>): Observable<MonedaBillete> {
    return from(this.api.createMonedaBillete(monedaBilleteData));
  }

  updateMonedaBillete(monedaBilleteId: number, monedaBilleteData: Partial<MonedaBillete>): Observable<any> {
    return from(this.api.updateMonedaBillete(monedaBilleteId, monedaBilleteData));
  }

  deleteMonedaBillete(monedaBilleteId: number): Observable<any> {
    return from(this.api.deleteMonedaBillete(monedaBilleteId));
  }

  // Conteo methods
  getConteos(): Observable<Conteo[]> {
    return from(this.api.getConteos());
  }

  getConteo(conteoId: number): Observable<Conteo> {
    return from(this.api.getConteo(conteoId));
  }

  createConteo(conteoData: Partial<Conteo>): Observable<Conteo> {
    return from(this.api.createConteo(conteoData));
  }

  updateConteo(conteoId: number, conteoData: Partial<Conteo>): Observable<any> {
    return from(this.api.updateConteo(conteoId, conteoData));
  }

  deleteConteo(conteoId: number): Observable<any> {
    return from(this.api.deleteConteo(conteoId));
  }

  // ConteoDetalle methods
  getConteoDetalles(conteoId: number): Observable<ConteoDetalle[]> {
    return from(this.api.getConteoDetalles(conteoId));
  }

  getConteoDetalle(conteoDetalleId: number): Observable<ConteoDetalle> {
    return from(this.api.getConteoDetalle(conteoDetalleId));
  }

  createConteoDetalle(conteoDetalleData: Partial<ConteoDetalle>): Observable<ConteoDetalle> {
    return from(this.api.createConteoDetalle(conteoDetalleData));
  }

  updateConteoDetalle(conteoDetalleId: number, conteoDetalleData: Partial<ConteoDetalle>): Observable<any> {
    return from(this.api.updateConteoDetalle(conteoDetalleId, conteoDetalleData));
  }

  deleteConteoDetalle(conteoDetalleId: number): Observable<any> {
    return from(this.api.deleteConteoDetalle(conteoDetalleId));
  }

  // Dispositivo methods
  getDispositivos(): Observable<Dispositivo[]> {
    return from(this.api.getDispositivos());
  }

  getDispositivo(dispositivoId: number): Observable<Dispositivo> {
    return from(this.api.getDispositivo(dispositivoId));
  }

  createDispositivo(dispositivoData: Partial<Dispositivo>): Observable<Dispositivo> {
    return from(this.api.createDispositivo(dispositivoData));
  }

  updateDispositivo(dispositivoId: number, dispositivoData: Partial<Dispositivo>): Observable<any> {
    return from(this.api.updateDispositivo(dispositivoId, dispositivoData));
  }

  deleteDispositivo(dispositivoId: number): Observable<any> {
    return from(this.api.deleteDispositivo(dispositivoId));
  }

  // Caja methods
  getCajas(): Observable<Caja[]> {
    return from(this.api.getCajas());
  }

  getCajaAbiertaByUsuario(usuarioId: number): Observable<Caja> {
    return from(this.api.getCajaAbiertaByUsuario(usuarioId));
  }

  getCajasAbiertas(): Observable<Caja[]> {
    return from(this.api.getCajasAbiertas());
  }

  getCaja(cajaId: number): Observable<Caja> {
    return from(this.api.getCaja(cajaId));
  }

  createCaja(cajaData: Partial<Caja>): Observable<Caja> {
    return from(this.api.createCaja(cajaData));
  }

  updateCaja(cajaId: number, cajaData: Partial<Caja>): Observable<any> {
    return from(this.api.updateCaja(cajaId, cajaData));
  }

  deleteCaja(cajaId: number): Observable<any> {
    return from(this.api.deleteCaja(cajaId));
  }

  getCajaByDispositivo(dispositivoId: number): Observable<Caja[]> {
    return from(this.api.getCajaByDispositivo(dispositivoId));
  }

  // CajaMoneda methods
  getCajasMonedas(): Observable<CajaMoneda[]> {
    return from(this.api.getCajasMonedas());
  }

  getCajaMoneda(cajaMonedaId: number): Observable<CajaMoneda> {
    return from(this.api.getCajaMoneda(cajaMonedaId));
  }

  createCajaMoneda(cajaMonedaData: Partial<CajaMoneda>): Observable<CajaMoneda> {
    return from(this.api.createCajaMoneda(cajaMonedaData));
  }

  updateCajaMoneda(cajaMonedaId: number, cajaMonedaData: Partial<CajaMoneda>): Observable<any> {
    return from(this.api.updateCajaMoneda(cajaMonedaId, cajaMonedaData));
  }

  deleteCajaMoneda(cajaMonedaId: number): Observable<any> {
    return from(this.api.deleteCajaMoneda(cajaMonedaId));
  }

  saveCajasMonedas(updates: any[]): Observable<any> {
    return from(this.api.saveCajasMonedas(updates));
  }

  // MonedaCambio methods
  getMonedasCambio(): Observable<MonedaCambio[]> {
    return from(this.api.getMonedasCambio());
  }

  getMonedasCambioByMonedaOrigen(monedaOrigenId: number): Observable<MonedaCambio[]> {
    return from(this.api.getMonedasCambioByMonedaOrigen(monedaOrigenId));
  }

  getMonedaCambio(monedaCambioId: number): Observable<MonedaCambio> {
    return from(this.api.getMonedaCambio(monedaCambioId));
  }

  getValorEnMonedaPrincipal(monedaId: number, valor: number): Observable<number> {
    return from(this.api.getValorEnMonedaPrincipal(monedaId, valor));
  }

  createMonedaCambio(monedaCambioData: Partial<MonedaCambio>): Observable<MonedaCambio> {
    return from(this.api.createMonedaCambio(monedaCambioData));
  }

  updateMonedaCambio(monedaCambioId: number, monedaCambioData: Partial<MonedaCambio>): Observable<any> {
    return from(this.api.updateMonedaCambio(monedaCambioId, monedaCambioData));
  }

  deleteMonedaCambio(monedaCambioId: number): Observable<any> {
    return from(this.api.deleteMonedaCambio(monedaCambioId));
  }

  getMonedaCambioByMonedaPrincipal(): Observable<MonedaCambio> {
    return from(this.api.getMonedaCambioByMonedaPrincipal());
  }

  // Proveedor methods
  getProveedores(): Observable<Proveedor[]> {
    return from(this.api.getProveedores());
  }

  getProveedor(proveedorId: number): Observable<Proveedor> {
    return from(this.api.getProveedor(proveedorId));
  }

  createProveedor(proveedorData: Partial<Proveedor>): Observable<Proveedor> {
    return from(this.api.createProveedor(proveedorData));
  }

  updateProveedor(proveedorId: number, proveedorData: Partial<Proveedor>): Observable<any> {
    return from(this.api.updateProveedor(proveedorId, proveedorData));
  }

  deleteProveedor(proveedorId: number): Observable<any> {
    return from(this.api.deleteProveedor(proveedorId));
  }

  // New method to search providers by text
  searchProveedoresByText(searchText: string): Observable<Proveedor[]> {
    // Since we don't have a dedicated API endpoint, we'll use the getProveedores method
    // and filter the results on the client side
    return this.getProveedores().pipe(
      map(proveedores => {
        const query = searchText.toLowerCase();
        return proveedores.filter(p =>
          p.nombre.toLowerCase().includes(query) ||
          (p.ruc && p.ruc.toLowerCase().includes(query))
        ).slice(0, 10); // Limit to 10 results
      })
    );
  }

  // Compra methods
  getCompras(): Observable<Compra[]> {
    return from(this.api.getCompras());
  }

  getCompra(compraId: number): Observable<Compra> {
    return from(this.api.getCompra(compraId));
  }

  createCompra(compraData: Partial<Compra>): Observable<Compra> {
    return from(this.api.createCompra(compraData));
  }

  updateCompra(compraId: number, compraData: Partial<Compra>): Observable<any> {
    return from(this.api.updateCompra(compraId, compraData));
  }

  deleteCompra(compraId: number): Observable<any> {
    return from(this.api.deleteCompra(compraId));
  }

  // Compra workflow
  getComprasPaginado(params: any): Observable<{ items: Compra[]; total: number; page: number; pageSize: number }> {
    return from(this.api.getComprasPaginado(params));
  }

  createCompraBorrador(data: any): Observable<Compra> {
    return from(this.api.createCompraBorrador(data));
  }

  updateCompraBorrador(id: number, data: any): Observable<Compra> {
    return from(this.api.updateCompraBorrador(id, data));
  }

  finalizarCompra(id: number, payload: any): Observable<Compra> {
    return from(this.api.finalizarCompra(id, payload));
  }

  crearCompraSimplificada(payload: any): Observable<Compra> {
    return from(this.api.crearCompraSimplificada(payload));
  }

  anularCompra(id: number, motivo: string): Observable<{ success: boolean; costos?: any[] }> {
    return from(this.api.anularCompra(id, motivo));
  }

  // CompraDetalle methods
  getCompraDetalles(compraId: number): Observable<CompraDetalle[]> {
    return from(this.api.getCompraDetalles(compraId));
  }

  getCompraDetalle(compraDetalleId: number): Observable<CompraDetalle> {
    return from(this.api.getCompraDetalle(compraDetalleId));
  }

  createCompraDetalle(compraDetalleData: Partial<CompraDetalle>): Observable<CompraDetalle> {
    return from(this.api.createCompraDetalle(compraDetalleData));
  }

  updateCompraDetalle(compraDetalleId: number, compraDetalleData: Partial<CompraDetalle>): Observable<any> {
    return from(this.api.updateCompraDetalle(compraDetalleId, compraDetalleData));
  }

  deleteCompraDetalle(compraDetalleId: number): Observable<any> {
    return from(this.api.deleteCompraDetalle(compraDetalleId));
  }

  // Pago methods
  getPagos(): Observable<Pago[]> {
    return from(this.api.getPagos());
  }

  getPago(pagoId: number): Observable<Pago> {
    return from(this.api.getPago(pagoId));
  }

  getPagosByCompra(compraId: number): Observable<Pago[]> {
    return from(this.api.getPagosByCompra(compraId));
  }

  createPago(pagoData: Partial<Pago>): Observable<Pago> {
    return from(this.api.createPago(pagoData));
  }

  updatePago(pagoId: number, pagoData: Partial<Pago>): Observable<any> {
    return from(this.api.updatePago(pagoId, pagoData));
  }

  deletePago(pagoId: number): Observable<any> {
    return from(this.api.deletePago(pagoId));
  }

  // PagoDetalle methods
  getPagoDetalles(pagoId: number): Observable<PagoDetalle[]> {
    return from(this.api.getPagoDetalles(pagoId));
  }

  getPagoDetalle(pagoDetalleId: number): Observable<PagoDetalle> {
    return from(this.api.getPagoDetalle(pagoDetalleId));
  }

  createPagoDetalle(pagoDetalleData: Partial<PagoDetalle>): Observable<PagoDetalle> {
    return from(this.api.createPagoDetalle(pagoDetalleData));
  }

  updatePagoDetalle(pagoDetalleId: number, pagoDetalleData: Partial<PagoDetalle>): Observable<any> {
    return from(this.api.updatePagoDetalle(pagoDetalleId, pagoDetalleData));
  }

  deletePagoDetalle(pagoDetalleId: number): Observable<any> {
    return from(this.api.deletePagoDetalle(pagoDetalleId));
  }

  // ProveedorProducto methods
  getProveedorProductos(): Observable<ProveedorProducto[]> {
    return from(this.api.getProveedorProductos());
  }

  getProveedorProductosByProveedor(proveedorId: number): Observable<ProveedorProducto[]> {
    return from(this.api.getProveedorProductosByProveedor(proveedorId));
  }

  getProveedorProducto(proveedorProductoId: number): Observable<ProveedorProducto> {
    return from(this.api.getProveedorProducto(proveedorProductoId));
  }

  createProveedorProducto(proveedorProductoData: Partial<ProveedorProducto>): Observable<ProveedorProducto> {
    return from(this.api.createProveedorProducto(proveedorProductoData));
  }

  updateProveedorProducto(proveedorProductoId: number, proveedorProductoData: Partial<ProveedorProducto>): Observable<any> {
    return from(this.api.updateProveedorProducto(proveedorProductoId, proveedorProductoData));
  }

  deleteProveedorProducto(proveedorProductoId: number): Observable<any> {
    return from(this.api.deleteProveedorProducto(proveedorProductoId));
  }

  getProveedorProductosPaginado(params: { proveedorId: number; search?: string; page?: number; pageSize?: number }): Observable<{ items: any[]; total: number; page: number; pageSize: number }> {
    return from(this.api.getProveedorProductosPaginado(params));
  }

  getUltimasComprasProducto(params: { productoId: number; page?: number; pageSize?: number }): Observable<{ items: any[]; total: number; page: number; pageSize: number }> {
    return from(this.api.getUltimasComprasProducto(params));
  }

  getUltimoCostoProducto(params: { productoId: number; proveedorId?: number | null }): Observable<{ ultimoCosto: number | null; fuente: 'PROVEEDOR_PRODUCTO' | 'COMPRA_DETALLE' | null; fecha: string | Date | null }> {
    return from(this.api.getUltimoCostoProducto(params));
  }

  // FormasPago methods
  getFormasPago(): Observable<FormasPago[]> {
    return from(this.api.getFormasPago());
  }

  getFormaPago(formaPagoId: number): Observable<FormasPago> {
    return from(this.api.getFormaPago(formaPagoId));
  }

  createFormaPago(formaPagoData: Partial<FormasPago>): Observable<FormasPago> {
    return from(this.api.createFormaPago(formaPagoData));
  }

  updateFormaPago(formaPagoId: number, formaPagoData: Partial<FormasPago>): Observable<any> {
    return from(this.api.updateFormaPago(formaPagoId, formaPagoData));
  }

  deleteFormaPago(formaPagoId: number): Observable<any> {
    return from(this.api.deleteFormaPago(formaPagoId));
  }

  // Method to update the order of multiple FormasPago entries at once
  updateFormasPagoOrder(updates: { id: number, orden: number }[]): Observable<any> {
    // This is a temporary solution - ideally create a batch update endpoint in the API
    // For now, we'll chain all the update operations using Promise.all
    const updatePromises = updates.map(update =>
      this.api.updateFormaPago(update.id, { orden: update.orden })
    );

    return from(Promise.all(updatePromises));
  }

  // PrecioDelivery methods
  getPreciosDelivery(): Observable<PrecioDelivery[]> {
    return from(this.api.getPreciosDelivery());
  }

  getPrecioDelivery(precioDeliveryId: number): Observable<PrecioDelivery> {
    return from(this.api.getPrecioDelivery(precioDeliveryId));
  }

  createPrecioDelivery(precioDeliveryData: Partial<PrecioDelivery>): Observable<PrecioDelivery> {
    return from(this.api.createPrecioDelivery(precioDeliveryData));
  }

  updatePrecioDelivery(precioDeliveryId: number, precioDeliveryData: Partial<PrecioDelivery>): Observable<any> {
    return from(this.api.updatePrecioDelivery(precioDeliveryId, precioDeliveryData));
  }

  deletePrecioDelivery(precioDeliveryId: number): Observable<any> {
    return from(this.api.deletePrecioDelivery(precioDeliveryId));
  }

  // Delivery methods
  getDeliveries(): Observable<Delivery[]> {
    return from(this.api.getDeliveries());
  }

  getDeliveriesByEstado(estado: DeliveryEstado): Observable<Delivery[]> {
    return from(this.api.getDeliveriesByEstado(estado));
  }

  getDelivery(deliveryId: number): Observable<Delivery> {
    return from(this.api.getDelivery(deliveryId));
  }

  createDelivery(deliveryData: Partial<Delivery>): Observable<Delivery> {
    return from(this.api.createDelivery(deliveryData));
  }

  updateDelivery(deliveryId: number, deliveryData: Partial<Delivery>): Observable<any> {
    return from(this.api.updateDelivery(deliveryId, deliveryData));
  }

  deleteDelivery(deliveryId: number): Observable<any> {
    return from(this.api.deleteDelivery(deliveryId));
  }

  comandaItemsListos(params: { ventaId: number; ventaItemIds: number[] }): Observable<any> {
    return from(this.api.comandaItemsListos(params));
  }

  reimprimirComandaItemModificado(params: { ventaId: number; ventaItemIds: number[] }): Observable<any> {
    return from(this.api.reimprimirComandaItemModificado(params));
  }

  deliveryListarPdv(cajaId: number, filtros?: any): Observable<{ data: any[], total: number }> {
    return from(this.api.deliveryListarPdv(cajaId, filtros));
  }

  deliveryListarRepartidores(): Observable<{ id: number; nombre: string; cargo: string | null }[]> {
    return from(this.api.deliveryListarRepartidores());
  }

  deliveryCrear(payload: any): Observable<{ delivery: any; venta: any }> {
    return from(this.api.deliveryCrear(payload));
  }

  deliveryActualizarDatos(deliveryId: number, payload: any): Observable<any> {
    return from(this.api.deliveryActualizarDatos(deliveryId, payload));
  }

  deliveryCambiarEstado(deliveryId: number, nuevoEstado: DeliveryEstado, opts?: { funcionarioId?: number }): Observable<any> {
    return from(this.api.deliveryCambiarEstado(deliveryId, nuevoEstado, opts));
  }

  deliveryAsignarRepartidor(deliveryId: number, funcionarioId: number | null): Observable<any> {
    return from(this.api.deliveryAsignarRepartidor(deliveryId, funcionarioId));
  }

  deliveryCancelar(deliveryId: number, motivo: string, decisionPago?: DecisionPagoPayload): Observable<any> {
    return from(this.api.deliveryCancelar(deliveryId, motivo, decisionPago));
  }

  deliveryConvertirModo(deliveryId: number, payload: ConvertirModoDeliveryPayload): Observable<any> {
    return from(this.api.deliveryConvertirModo(deliveryId, payload));
  }

  deliveryImprimirTicket(deliveryId: number, printerId?: number): Observable<any> {
    return from(this.api.deliveryImprimirTicket(deliveryId, printerId));
  }

  getDeliveriesByCaja(cajaId: number, filtros?: any): Observable<{ data: any[], total: number }> {
    return from(this.api.getDeliveriesByCaja(cajaId, filtros));
  }

  buscarClientePorTelefono(telefono: string): Observable<any> {
    return from(this.api.buscarClientePorTelefono(telefono));
  }

  buscarClientesPorTelefono(telefono: string): Observable<any[]> {
    return from(this.api.buscarClientesPorTelefono(telefono));
  }

  crearClienteRapido(data: { telefono: string; nombre?: string; direccion?: string }): Observable<any> {
    return from(this.api.crearClienteRapido(data));
  }

  cerrarVentasAbiertasMesa(mesaId: number, estado: string, opts?: { validarDispositivoCaja?: boolean }): Observable<number> {
    return from(this.api.cerrarVentasAbiertasMesa(mesaId, estado, opts));
  }

  // Venta methods
  getVentas(): Observable<Venta[]> {
    return from(this.api.getVentas());
  }

  getVentasByDateRange(desde: string, hasta: string, filtros?: any): Observable<{ data: Venta[], total: number }> {
    return from(this.api.getVentasByDateRange(desde, hasta, filtros));
  }

  getBuffetMetricas(filtros?: any): Observable<any> {
    return from(this.api.getBuffetMetricas(filtros));
  }

  getVentasByEstado(estado: VentaEstado): Observable<Venta[]> {
    return from(this.api.getVentasByEstado(estado));
  }

  getVentasByCaja(cajaId: number): Observable<Venta[]> {
    return from(this.api.getVentasByCaja(cajaId));
  }

  getResumenCaja(cajaId: number): Observable<any> {
    return from(this.api.getResumenCaja(cajaId));
  }

  getVentasTotalByCaja(cajaId: number): Observable<any[]> {
    return from(this.api.getVentasTotalByCaja(cajaId));
  }

  getVenta(ventaId: number): Observable<Venta> {
    return from(this.api.getVenta(ventaId));
  }

  createVenta(ventaData: Partial<Venta>): Observable<Venta> {
    return from(this.api.createVenta(ventaData));
  }

  updateVenta(ventaId: number, ventaData: Partial<Venta>): Observable<any> {
    return from(this.api.updateVenta(ventaId, ventaData));
  }

  deleteVenta(ventaId: number): Observable<any> {
    return from(this.api.deleteVenta(ventaId));
  }

  // VentaItem methods
  getVentaItems(ventaId: number): Observable<VentaItem[]> {
    return from(this.api.getVentaItems(ventaId));
  }

  getVentaItem(ventaItemId: number): Observable<VentaItem> {
    return from(this.api.getVentaItem(ventaItemId));
  }

  createVentaItem(ventaItemData: Partial<VentaItem>): Observable<VentaItem> {
    return from(this.api.createVentaItem(ventaItemData));
  }

  updateVentaItem(ventaItemId: number, ventaItemData: Partial<VentaItem>): Observable<any> {
    return from(this.api.updateVentaItem(ventaItemId, ventaItemData));
  }

  deleteVentaItem(ventaItemId: number): Observable<boolean> {
    return from(this.api.deleteVentaItem(ventaItemId));
  }

  // VentaItemObservacion
  getObservacionesByVentaItem(ventaItemId: number): Observable<any[]> {
    return from(this.api.getObservacionesByVentaItem(ventaItemId));
  }

  createVentaItemObservacion(data: any): Observable<any> {
    return from(this.api.createVentaItemObservacion(data));
  }

  deleteVentaItemObservacion(id: number): Observable<boolean> {
    return from(this.api.deleteVentaItemObservacion(id));
  }

  // VentaItemAdicional
  getEstadoDeudaVenta(ventaId: number): Observable<{ bloqueada: boolean; codigo?: string }> {
    return from(this.api.callIpc('venta-deuda-estado', ventaId));
  }

  getVentaItemAdicionales(ventaItemId: number): Observable<any[]> {
    return from(this.api.getVentaItemAdicionales(ventaItemId));
  }

  createVentaItemAdicional(data: any): Observable<any> {
    return from(this.api.createVentaItemAdicional(data));
  }

  deleteVentaItemAdicional(id: number): Observable<boolean> {
    return from(this.api.deleteVentaItemAdicional(id));
  }

  // VentaItemIngredienteModificacion
  getVentaItemIngredienteModificaciones(ventaItemId: number): Observable<any[]> {
    return from(this.api.getVentaItemIngredienteModificaciones(ventaItemId));
  }

  createVentaItemIngredienteModificacion(data: any): Observable<any> {
    return from(this.api.createVentaItemIngredienteModificacion(data));
  }

  // VentaItemSabor (multi-sabor / variaciones)
  createVentaItemSabor(data: any): Observable<any> {
    return from(this.api.createVentaItemSabor(data));
  }

  getVentaItemSabores(ventaItemId: number): Observable<any[]> {
    return from(this.api.getVentaItemSabores(ventaItemId));
  }

  deleteVentaItemSaboresByItem(ventaItemId: number): Observable<any> {
    return from(this.api.deleteVentaItemSaboresByItem(ventaItemId));
  }

  deleteVentaItemIngredienteModificacion(id: number): Observable<boolean> {
    return from(this.api.deleteVentaItemIngredienteModificacion(id));
  }

  // Comanda (tarjetas de cuenta individual)
  getComandas(): Observable<any[]> {
    return from(this.api.getComandas());
  }

  getComandasActivas(): Observable<any[]> {
    return from(this.api.getComandasActivas());
  }

  getComandasByMesa(mesaId: number): Observable<any[]> {
    return from(this.api.getComandasByMesa(mesaId));
  }

  getComanda(id: number): Observable<any> {
    return from(this.api.getComanda(id));
  }

  createComanda(data: any): Observable<any> {
    return from(this.api.createComanda(data));
  }

  updateComanda(id: number, data: any): Observable<any> {
    return from(this.api.updateComanda(id, data));
  }

  deleteComanda(id: number): Observable<boolean> {
    return from(this.api.deleteComanda(id));
  }

  getComandasDisponibles(): Observable<any[]> {
    return from(this.api.getComandasDisponibles());
  }

  getComandasOcupadas(): Observable<any[]> {
    return from(this.api.getComandasOcupadas());
  }

  getComandasBySector(sectorId: number): Observable<any[]> {
    return from(this.api.getComandasBySector(sectorId));
  }

  abrirComanda(comandaId: number, data: { mesaId?: number, sectorId?: number, observacion?: string }): Observable<any> {
    return from(this.api.abrirComanda(comandaId, data));
  }

  cerrarComanda(comandaId: number): Observable<any> {
    return from(this.api.cerrarComanda(comandaId));
  }

  createBatchComandas(batchData: any[]): Observable<any[]> {
    return from(this.api.createBatchComandas(batchData));
  }

  getComandaWithVenta(comandaId: number): Observable<any> {
    return from(this.api.getComandaWithVenta(comandaId));
  }

  // PDV Grupo Categoria
  getPdvGrupoCategorias(): Observable<PdvGrupoCategoria[]> {
    return from(this.api.getPdvGrupoCategorias());
  }

  getPdvGrupoCategoria(id: number): Observable<PdvGrupoCategoria> {
    return from(this.api.getPdvGrupoCategoria(id));
  }

  createPdvGrupoCategoria(data: Partial<PdvGrupoCategoria>): Observable<PdvGrupoCategoria> {
    return from(this.api.createPdvGrupoCategoria(data));
  }

  updatePdvGrupoCategoria(id: number, data: Partial<PdvGrupoCategoria>): Observable<PdvGrupoCategoria> {
    return from(this.api.updatePdvGrupoCategoria(id, data));
  }

  deletePdvGrupoCategoria(id: number): Observable<PdvGrupoCategoria> {
    return from(this.api.deletePdvGrupoCategoria(id));
  }

  // PDV Categoria
  getPdvCategorias(): Observable<PdvCategoria[]> {
    return from(this.api.getPdvCategorias());
  }

  getPdvCategoriasByGrupo(grupoId: number): Observable<PdvCategoria[]> {
    return from(this.api.getPdvCategoriasByGrupo(grupoId));
  }

  getPdvCategoria(id: number): Observable<PdvCategoria> {
    return from(this.api.getPdvCategoria(id));
  }

  createPdvCategoria(data: Partial<PdvCategoria>): Observable<PdvCategoria> {
    return from(this.api.createPdvCategoria(data));
  }

  updatePdvCategoria(id: number, data: Partial<PdvCategoria>): Observable<PdvCategoria> {
    return from(this.api.updatePdvCategoria(id, data));
  }

  deletePdvCategoria(id: number): Observable<PdvCategoria> {
    return from(this.api.deletePdvCategoria(id));
  }

  // PDV Categoria Item
  getPdvCategoriaItems(): Observable<PdvCategoriaItem[]> {
    return from(this.api.getPdvCategoriaItems());
  }

  getPdvCategoriaItemsByCategoria(categoriaId: number): Observable<PdvCategoriaItem[]> {
    return from(this.api.getPdvCategoriaItemsByCategoria(categoriaId));
  }

  getPdvCategoriaItem(id: number): Observable<PdvCategoriaItem> {
    return from(this.api.getPdvCategoriaItem(id));
  }

  createPdvCategoriaItem(data: Partial<PdvCategoriaItem>): Observable<PdvCategoriaItem> {
    return from(this.api.createPdvCategoriaItem(data));
  }

  updatePdvCategoriaItem(id: number, data: Partial<PdvCategoriaItem>): Observable<PdvCategoriaItem> {
    return from(this.api.updatePdvCategoriaItem(id, data));
  }

  deletePdvCategoriaItem(id: number): Observable<PdvCategoriaItem> {
    return from(this.api.deletePdvCategoriaItem(id));
  }

  // PDV Item Producto
  getPdvItemProductos(): Observable<PdvItemProducto[]> {
    return from(this.api.getPdvItemProductos());
  }

  getPdvItemProductosByItem(itemId: number): Observable<PdvItemProducto[]> {
    return from(this.api.getPdvItemProductosByItem(itemId));
  }

  getPdvItemProducto(id: number): Observable<PdvItemProducto> {
    return from(this.api.getPdvItemProducto(id));
  }

  createPdvItemProducto(data: Partial<PdvItemProducto>): Observable<PdvItemProducto> {
    return from(this.api.createPdvItemProducto(data));
  }

  updatePdvItemProducto(id: number, data: Partial<PdvItemProducto>): Observable<PdvItemProducto> {
    return from(this.api.updatePdvItemProducto(id, data));
  }

  deletePdvItemProducto(id: number): Observable<PdvItemProducto> {
    return from(this.api.deletePdvItemProducto(id));
  }

  // PDV Config
  getPdvConfig(): Observable<PdvConfig> {
    return from(this.api.getPdvConfig());
  }

  createPdvConfig(data: Partial<PdvConfig>): Observable<PdvConfig> {
    return from(this.api.createPdvConfig(data));
  }

  updatePdvConfig(id: number, data: Partial<PdvConfig>): Observable<PdvConfig> {
    return from(this.api.updatePdvConfig(id, data));
  }

  // PdvMesa methods
  getPdvMesas(): Observable<PdvMesa[]> {
    return from(this.api.getPdvMesas());
  }

  getPdvMesasActivas(): Observable<PdvMesa[]> {
    return from(this.api.getPdvMesasActivas());
  }

  getPdvMesasDisponibles(): Observable<PdvMesa[]> {
    return from(this.api.getPdvMesasDisponibles());
  }

  getPdvMesasBySector(sectorId: number): Observable<PdvMesa[]> {
    return from(this.api.getPdvMesasBySector(sectorId));
  }

  getPdvMesa(id: number): Observable<PdvMesa> {
    return from(this.api.getPdvMesa(id));
  }

  createPdvMesa(data: Partial<PdvMesa>): Observable<PdvMesa> {
    return from(this.api.createPdvMesa(data));
  }

  createBatchPdvMesas(batchData: Partial<PdvMesa>[]): Observable<PdvMesa[]> {
    return from(this.api.createBatchPdvMesas(batchData));
  }

  updatePdvMesa(id: number, data: Partial<PdvMesa>): Observable<PdvMesa> {
    return from(this.api.updatePdvMesa(id, data));
  }

  setPdvMesaEstado(mesaId: number, estado: string): Observable<any> {
    return from(this.api.setPdvMesaEstado(mesaId, estado));
  }

  transferirVentaPdv(payload: any): Observable<any> {
    return from(this.api.transferirVentaPdv(payload));
  }

  deletePdvMesa(id: number): Observable<boolean> {
    return from(this.api.deletePdvMesa(id));
  }

  // Sector methods
  getSectores(tipo?: string): Observable<Sector[]> {
    return from(this.api.getSectores(tipo));
  }

  getSectoresActivos(tipo?: string): Observable<Sector[]> {
    return from(this.api.getSectoresActivos(tipo));
  }

  getSector(id: number): Observable<Sector> {
    return from(this.api.getSector(id));
  }

  createSector(data: Partial<Sector>): Observable<Sector> {
    return from(this.api.createSector(data));
  }

  updateSector(id: number, data: Partial<Sector>): Observable<Sector> {
    return from(this.api.updateSector(id, data));
  }

  deleteSector(id: number): Observable<boolean> {
    return from(this.api.deleteSector(id));
  }

  // Observacion methods
  getObservaciones(): Observable<Observacion[]> {
    return from(this.api.getObservaciones());
  }

  searchObservaciones(search: string): Observable<Observacion[]> {
    return from(this.api.searchObservaciones(search));
  }

  getObservacion(id: number): Observable<Observacion> {
    return from(this.api.getObservacion(id));
  }

  createObservacion(data: Partial<Observacion>): Observable<Observacion> {
    return from(this.api.createObservacion(data));
  }

  updateObservacion(id: number, data: Partial<Observacion>): Observable<any> {
    return from(this.api.updateObservacion(id, data));
  }

  deleteObservacion(id: number): Observable<any> {
    return from(this.api.deleteObservacion(id));
  }

  getObservacionesByProducto(productoId: number): Observable<ProductoObservacion[]> {
    return from(this.api.getObservacionesByProducto(productoId));
  }

  createProductoObservacion(data: Partial<ProductoObservacion>): Observable<ProductoObservacion> {
    return from(this.api.createProductoObservacion(data));
  }

  deleteProductoObservacion(id: number): Observable<any> {
    return from(this.api.deleteProductoObservacion(id));
  }

  // Combo methods
  getComboByProducto(productoId: number): Observable<any> {
    return from(this.api.getComboByProducto(productoId));
  }

  createCombo(data: any): Observable<any> {
    return from(this.api.createCombo(data));
  }

  updateCombo(id: number, data: any): Observable<any> {
    return from(this.api.updateCombo(id, data));
  }

  deleteCombo(id: number): Observable<any> {
    return from(this.api.deleteCombo(id));
  }

  getComboProductos(comboId: number): Observable<any[]> {
    return from(this.api.getComboProductos(comboId));
  }

  createComboProducto(data: any): Observable<any> {
    return from(this.api.createComboProducto(data));
  }

  updateComboProducto(id: number, data: any): Observable<any> {
    return from(this.api.updateComboProducto(id, data));
  }

  deleteComboProducto(id: number): Observable<any> {
    return from(this.api.deleteComboProducto(id));
  }

  // Adicional methods (Nueva Arquitectura)
  getAdicionales(): Observable<Adicional[]> {
    return from(this.api.getAdicionales());
  }

  getAdicionalesWithFilters(filters: {
    search?: string;
    activo?: boolean | null;
    categoria?: string;
    page?: number;
    pageSize?: number;
  }): Observable<{items: Adicional[], total: number, page: number, pageSize: number}> {
    return from(this.api.getAdicionalesWithFilters(filters));
  }

  getAdicional(adicionalId: number): Observable<Adicional> {
    return from(this.api.getAdicional(adicionalId));
  }

  createAdicional(data: Partial<Adicional>): Observable<Adicional> {
    return from(this.api.createAdicional(data));
  }

  updateAdicional(id: number, data: Partial<Adicional>): Observable<any> {
    return from(this.api.updateAdicional(id, data));
  }

  deleteAdicional(id: number): Observable<any> {
    return from(this.api.deleteAdicional(id));
  }

  // ✅ NUEVOS MÉTODOS: Para gestión de recetas de adicionales
  getAdicionalWithReceta(adicionalId: number): Observable<Adicional> {
    return from(this.api.getAdicionalWithReceta(adicionalId));
  }

  createRecetaForAdicional(adicionalId: number, recetaData: any): Observable<Receta> {
    return from(this.api.createRecetaForAdicional(adicionalId, recetaData));
  }

  updateRecetaForAdicional(adicionalId: number, recetaData: any): Observable<any> {
    return from(this.api.updateRecetaForAdicional(adicionalId, recetaData));
  }

  deleteRecetaForAdicional(adicionalId: number): Observable<any> {
    return from(this.api.deleteRecetaForAdicional(adicionalId));
  }

  // RecetaAdicionalVinculacion methods (Nueva Arquitectura)
  getRecetaAdicionalVinculaciones(recetaId: number): Observable<RecetaAdicionalVinculacion[]> {
    return from(this.api.getRecetaAdicionalVinculaciones(recetaId));
  }

  getRecetaAdicionalVinculacion(vinculacionId: number): Observable<RecetaAdicionalVinculacion> {
    return from(this.api.getRecetaAdicionalVinculacion(vinculacionId));
  }

  createRecetaAdicionalVinculacion(data: Partial<RecetaAdicionalVinculacion>): Observable<RecetaAdicionalVinculacion> {
    return from(this.api.createRecetaAdicionalVinculacion(data));
  }

  updateRecetaAdicionalVinculacion(id: number, data: Partial<RecetaAdicionalVinculacion>): Observable<any> {
    return from(this.api.updateRecetaAdicionalVinculacion(id, data));
  }

  deleteRecetaAdicionalVinculacion(id: number): Observable<any> {
    return from(this.api.deleteRecetaAdicionalVinculacion(id));
  }

  // RecetaIngredienteIntercambiable methods
  getRecetaIngredientesIntercambiables(recetaIngredienteId: number): Observable<RecetaIngredienteIntercambiable[]> {
    return from(this.api.getRecetaIngredientesIntercambiables(recetaIngredienteId));
  }

  createRecetaIngredienteIntercambiable(data: Partial<RecetaIngredienteIntercambiable>): Observable<RecetaIngredienteIntercambiable> {
    return from(this.api.createRecetaIngredienteIntercambiable(data));
  }

  updateRecetaIngredienteIntercambiable(id: number, data: Partial<RecetaIngredienteIntercambiable>): Observable<any> {
    return from(this.api.updateRecetaIngredienteIntercambiable(id, data));
  }

  deleteRecetaIngredienteIntercambiable(id: number): Observable<any> {
    return from(this.api.deleteRecetaIngredienteIntercambiable(id));
  }

  // === productoS REPOSITORY METHODS ===

  // Familia methods
  getFamilias(): Observable<Familia[]> {
    return from(this.api.getFamilias());
  }

  getFamilia(familiaId: number): Observable<Familia> {
    return from(this.api.getFamilia(familiaId));
  }

  createFamilia(familiaData: Partial<Familia>): Observable<Familia> {
    return from(this.api.createFamilia(familiaData));
  }

  updateFamilia(familiaId: number, familiaData: Partial<Familia>): Observable<any> {
    return from(this.api.updateFamilia(familiaId, familiaData));
  }

  deleteFamilia(familiaId: number): Observable<any> {
    return from(this.api.deleteFamilia(familiaId));
  }

  // Subfamilia methods
  getSubfamilias(): Observable<Subfamilia[]> {
    return from(this.api.getSubfamilias());
  }

  getSubfamiliasByFamilia(familiaId: number): Observable<Subfamilia[]> {
    return from(this.api.getSubfamiliasByFamilia(familiaId));
  }

  getSubfamilia(subfamiliaId: number): Observable<Subfamilia> {
    return from(this.api.getSubfamilia(subfamiliaId));
  }

  createSubfamilia(subfamiliaData: Partial<Subfamilia>): Observable<Subfamilia> {
    return from(this.api.createSubfamilia(subfamiliaData));
  }

  updateSubfamilia(subfamiliaId: number, subfamiliaData: Partial<Subfamilia>): Observable<any> {
    return from(this.api.updateSubfamilia(subfamiliaId, subfamiliaData));
  }

  deleteSubfamilia(subfamiliaId: number): Observable<any> {
    return from(this.api.deleteSubfamilia(subfamiliaId));
  }

  // producto methods
  getProductos(): Observable<Producto[]> {
    return from(this.api.getProductos());
  }

  getProductosWithFilters(filters: {
    search?: string;
    tipo?: string;
    activo?: string;
    esVendible?: string;
    esComprable?: string;
    controlaStock?: string;
    esIngrediente?: string;
    page?: number;
    pageSize?: number;
  }): Observable<{items: Producto[], total: number}> {
    return from(this.api.getProductosWithFilters(filters));
  }

  getProducto(productoId: number): Observable<Producto> {
    return from(this.api.getProducto(productoId));
  }

  createProducto(productoData: Partial<Producto>): Observable<Producto> {
    return from(this.api.createProducto(productoData));
  }

  updateProducto(productoId: number, productoData: Partial<Producto>): Observable<any> {
    return from(this.api.updateProducto(productoId, productoData));
  }

  deleteProducto(productoId: number): Observable<any> {
    return from(this.api.deleteProducto(productoId));
  }

  // ===== Pedidos online (bandeja PdV) =====
  getPedidosOnlineAdmin(filtros: any = {}): Observable<any[]> {
    return from(this.api.getPedidosOnlineAdmin(filtros));
  }
  contarPedidosOnlinePendientes(): Observable<any> {
    return from(this.api.contarPedidosOnlinePendientes());
  }
  aceptarPedidoOnline(pedidoId: number, data?: any): Observable<any> {
    return from(this.api.aceptarPedidoOnline(pedidoId, data));
  }
  rechazarPedidoOnline(pedidoId: number, motivo: string, decisionPago?: DecisionPagoPayload): Observable<any> {
    return from(this.api.rechazarPedidoOnline(pedidoId, motivo, decisionPago));
  }

  resolverCancelacionPedidoOnline(pedidoId: number, aprobar: boolean, respuesta?: string, decisionPago?: DecisionPagoPayload): Observable<any> {
    return from(this.api.resolverCancelacionPedidoOnline(pedidoId, aprobar, respuesta, decisionPago));
  }
  avanzarEstadoPedidoOnline(pedidoId: number, nuevoEstado: string): Observable<any> {
    return from(this.api.avanzarEstadoPedidoOnline(pedidoId, nuevoEstado));
  }
  vincularVentaPedidoOnline(pedidoId: number, ventaId: number): Observable<any> {
    return from(this.api.vincularVentaPedidoOnline(pedidoId, ventaId));
  }
  getDetalleVariacionItems(itemIds: number[]): Observable<any> {
    return from(this.api.getDetalleVariacionItems(itemIds));
  }
  getTiendaOnlineConfig(): Observable<any> {
    return from(this.api.getTiendaOnlineConfig());
  }
  updateTiendaOnlineConfig(data: any): Observable<any> {
    return from(this.api.updateTiendaOnlineConfig(data));
  }
  probarTiendaWhatsapp(data: { telefono: string }): Observable<any> {
    return from(this.api.probarTiendaWhatsapp(data));
  }
  probarTiendaUpay(): Observable<any> {
    return from(this.api.probarTiendaUpay());
  }

  probarTiendaPago(proveedorId?: string): Observable<any> {
    return from(this.api.probarTiendaPago(proveedorId));
  }
  marcarPagoDevueltoPedidoOnline(pedidoId: number): Observable<any> {
    return from(this.api.marcarPagoDevueltoPedidoOnline(pedidoId));
  }

  getFormasPagoOnline(): Observable<any> {
    return from(this.api.getFormasPagoOnline());
  }

  guardarFormaPagoOnline(data: any): Observable<any> {
    return from(this.api.guardarFormaPagoOnline(data));
  }

  eliminarFormaPagoOnline(id: number): Observable<any> {
    return from(this.api.eliminarFormaPagoOnline(id));
  }

  moverFormaPagoOnline(id: number, direccion: number): Observable<any> {
    return from(this.api.moverFormaPagoOnline(id, direccion));
  }

  probarFormaPagoOnline(id: number): Observable<any> {
    return from(this.api.probarFormaPagoOnline(id));
  }

  getCuentasTienda(filtros?: any): Observable<any> {
    return from(this.api.getCuentasTienda(filtros));
  }
  getVinculosCuentaTienda(cuentaId: number): Observable<any> {
    return from(this.api.getVinculosCuentaTienda(cuentaId));
  }
  vincularCuentaTienda(cuentaId: number, clienteId: number, motivo?: string): Observable<any> {
    return from(this.api.vincularCuentaTienda(cuentaId, clienteId, motivo));
  }
  desvincularCuentaTienda(cuentaId: number, motivo: string): Observable<any> {
    return from(this.api.desvincularCuentaTienda(cuentaId, motivo));
  }
  getCuentaTiendaDeCliente(clienteId: number): Observable<any> {
    return from(this.api.getCuentaTiendaDeCliente(clienteId));
  }
  resolverPagoPedidoOnline(pedidoId: number, decisionPago: DecisionPagoPayload): Observable<any> {
    return from(this.api.resolverPagoPedidoOnline(pedidoId, decisionPago));
  }

  pedidosOnlinePagadosDeVenta(ventaId: number): Observable<any> {
    return from(this.api.pedidosOnlinePagadosDeVenta(ventaId));
  }
  getZonasDeliveryAdmin(): Observable<any[]> {
    return from(this.api.getZonasDeliveryAdmin());
  }
  getDashboardZonasDelivery(params?: { rango?: string }): Observable<any> {
    return from(this.api.getDashboardZonasDelivery(params));
  }
  guardarZonaDelivery(data: any): Observable<any> {
    return from(this.api.guardarZonaDelivery(data));
  }
  eliminarZonaDelivery(zonaId: number): Observable<any> {
    return from(this.api.eliminarZonaDelivery(zonaId));
  }
  getTiendaCategoriasAdmin(): Observable<any[]> {
    return from(this.api.getTiendaCategoriasAdmin());
  }
  guardarTiendaCategoria(data: any): Observable<any> {
    return from(this.api.guardarTiendaCategoria(data));
  }
  eliminarTiendaCategoria(categoriaId: number): Observable<any> {
    return from(this.api.eliminarTiendaCategoria(categoriaId));
  }
  reordenarTiendaCategorias(ids: number[]): Observable<any> {
    return from(this.api.reordenarTiendaCategorias(ids));
  }

  crearProduccion(data: any): Observable<any> {
    return from(this.api.crearProduccion(data));
  }

  getProducciones(filtros?: any): Observable<any[]> {
    return from(this.api.getProducciones(filtros));
  }

  // Presentacion methods
  getPresentaciones(): Observable<Presentacion[]> {
    return from(this.api.getPresentaciones());
  }

  getPresentacionesByProducto(productoId: number, page = 0, pageSize = 10, filtroActivo = 'activos'): Observable<any> {
    return from(this.api.getPresentacionesByProducto(productoId, page, pageSize, filtroActivo));
  }

  getPresentacion(presentacionId: number): Observable<any> {
    return from(this.api.getPresentacion(presentacionId));
  }

  createPresentacion(presentacionData: Partial<Presentacion>): Observable<Presentacion> {
    return from(this.api.createPresentacion(presentacionData));
  }

  updatePresentacion(presentacionId: number, presentacionData: Partial<Presentacion>): Observable<any> {
    return from(this.api.updatePresentacion(presentacionId, presentacionData));
  }

  deletePresentacion(presentacionId: number): Observable<any> {
    return from(this.api.deletePresentacion(presentacionId));
  }

  setPresentacionPrincipal(presentacionId: number): Observable<any> {
    return from(this.api.setPresentacionPrincipal(presentacionId));
  }

  togglePresentacionActivo(presentacionId: number): Observable<any> {
    return from(this.api.togglePresentacionActivo(presentacionId));
  }

  // CodigoBarra methods
  createCodigoBarra(codigoBarraData: Partial<CodigoBarra>): Observable<CodigoBarra> {
    return from(this.api.createCodigoBarra(codigoBarraData));
  }

  updateCodigoBarra(codigoBarraId: number, codigoBarraData: Partial<CodigoBarra>): Observable<any> {
    return from(this.api.updateCodigoBarra(codigoBarraId, codigoBarraData));
  }

  deleteCodigoBarra(codigoBarraId: number): Observable<any> {
    return from(this.api.deleteCodigoBarra(codigoBarraId));
  }

  getCodigosBarraByPresentacion(presentacionId: number): Observable<CodigoBarra[]> {
    return from(this.api.getCodigosBarraByPresentacion(presentacionId));
  }

  searchProductosByCodigo(codigo: string): Observable<any> {
    return from(this.api.searchProductosByCodigo(codigo));
  }

  // PrecioVenta methods
  getPreciosVenta(): Observable<PrecioVenta[]> {
    return from(this.api.getPreciosVenta());
  }

  getPreciosVentaByPresentacion(presentacionId: number, activo: boolean | null): Observable<PrecioVenta[]> {
    return from(this.api.getPreciosVentaByPresentacion(presentacionId, activo));
  }

  getPreciosVentaByReceta(recetaId: number, activo: boolean | null): Observable<PrecioVenta[]> {
    return from(this.api.getPreciosVentaByReceta(recetaId, activo));
  }

  getPreciosVentaByProducto(productoId: number, activo: boolean | null): Observable<PrecioVenta[]> {
    return from(this.api.getPreciosVentaByProducto(productoId, activo));
  }

  createPrecioVenta(precioVentaData: Partial<PrecioVenta>): Observable<PrecioVenta> {
    return from(this.api.createPrecioVenta(precioVentaData));
  }

  updatePrecioVenta(precioVentaId: number, precioVentaData: Partial<PrecioVenta>): Observable<any> {
    return from(this.api.updatePrecioVenta(precioVentaId, precioVentaData));
  }

  deletePrecioVenta(precioVentaId: number): Observable<any> {
    return from(this.api.deletePrecioVenta(precioVentaId));
  }

  // PrecioCosto methods
  getPreciosCosto(): Observable<PrecioCosto[]> {
    return from(this.api.getPreciosCosto());
  }

  getPreciosCostoByProducto(productoId: number): Observable<PrecioCosto[]> {
    return from(this.api.getPreciosCostoByProducto(productoId));
  }

  createPrecioCosto(precioCostoData: Partial<PrecioCosto>): Observable<PrecioCosto> {
    return from(this.api.createPrecioCosto(precioCostoData));
  }

  updatePrecioCosto(precioCostoId: number, precioCostoData: Partial<PrecioCosto>): Observable<any> {
    return from(this.api.updatePrecioCosto(precioCostoId, precioCostoData));
  }

  deletePrecioCosto(precioCostoId: number): Observable<any> {
    return from(this.api.deletePrecioCosto(precioCostoId));
  }

  // Receta methods
  getRecetas(): Observable<Receta[]> {
    return from(this.api.getRecetas());
  }

  getRecetasWithFilters(filters: {
    search?: string;
    activo?: boolean | null;
    page?: number;
    pageSize?: number;
  }): Observable<{items: Receta[], total: number, page: number, pageSize: number}> {
    return from(this.api.getRecetasWithFilters(filters));
  }

  getRecetasAsignables(params: {
    productoId?: number | null;
    search?: string;
    activo?: boolean | null;
    page?: number;
    pageSize?: number;
  }): Observable<{items: Receta[], total: number, page: number, pageSize: number}> {
    return from(this.api.getRecetasAsignables(params));
  }

  vincularRecetaAProducto(productoId: number, recetaId: number): Observable<any> {
    return from(this.api.vincularRecetaAProducto(productoId, recetaId));
  }

  desvincularRecetaDeProducto(productoId: number): Observable<any> {
    return from(this.api.desvincularRecetaDeProducto(productoId));
  }

  getReceta(recetaId: number): Observable<Receta> {
    return from(this.api.getReceta(recetaId));
  }

  createReceta(recetaData: Partial<Receta>): Observable<Receta> {
    return from(this.api.createReceta(recetaData));
  }

  updateReceta(recetaId: number, recetaData: Partial<Receta>): Observable<any> {
    return from(this.api.updateReceta(recetaId, recetaData));
  }

  checkRecetaDependencies(recetaId: number): Observable<{
    receta: { id: number; nombre: string };
    productosVinculados: Array<{ id: number; nombre: string; tipo: string; activo: boolean }>;
  }> {
    return from(this.api.checkRecetaDependencies(recetaId));
  }

  deleteReceta(recetaId: number): Observable<any> {
    return from(this.api.deleteReceta(recetaId));
  }

  // Receta additional methods
  getRecetasByEstado(activo: boolean | null): Observable<Receta[]> {
    return from(this.api.getRecetasByEstado(activo));
  }

  searchRecetasByNombre(nombre: string): Observable<Receta[]> {
    return from(this.api.searchRecetasByNombre(nombre));
  }

  getRecetasWithIngredientes(): Observable<Receta[]> {
    return from(this.api.getRecetasWithIngredientes());
  }

  calcularCostoReceta(recetaId: number): Observable<number> {
    return from(this.api.calcularCostoReceta(recetaId));
  }

  actualizarCostoReceta(recetaId: number): Observable<any> {
    return from(this.api.actualizarCostoReceta(recetaId));
  }

  // RecetaIngrediente methods
  getRecetaIngredientes(recetaId: number): Observable<RecetaIngrediente[]> {
    return from(this.api.getRecetaIngredientes(recetaId));
  }

  createRecetaIngrediente(recetaIngredienteData: Partial<RecetaIngrediente>): Observable<RecetaIngrediente> {
    return from(this.api.createRecetaIngrediente(recetaIngredienteData));
  }

  updateRecetaIngrediente(recetaIngredienteId: number, recetaIngredienteData: Partial<RecetaIngrediente>): Observable<any> {
    return from(this.api.updateRecetaIngrediente(recetaIngredienteId, recetaIngredienteData));
  }

  deleteRecetaIngrediente(recetaIngredienteId: number): Observable<any> {
    return from(this.api.deleteRecetaIngrediente(recetaIngredienteId));
  }

  deleteRecetaIngredienteMultiplesVariaciones(data: {
    recetaIngredienteId: number;
    eliminarDeOtrasVariaciones: boolean;
  }): Observable<any> {
    return from(this.api.deleteRecetaIngredienteMultiplesVariaciones(data));
  }

  agregarIngredienteMultiplesVariaciones(data: {
    recetaIngredienteId: number;
    variaciones: Array<{ variacionId: number; cantidad: number }>;
  }): Observable<any> {
    return from(this.api.agregarIngredienteMultiplesVariaciones(data));
  }

  getRecetasConIngrediente(data: {
    recetaIds: number[];
    ingredienteId?: number | null;
    descripcion?: string | null;
  }): Observable<number[]> {
    return from(this.api.getRecetasConIngrediente(data));
  }

  // RecetaIngrediente additional methods
  getRecetaIngredientesActivos(recetaId: number): Observable<RecetaIngrediente[]> {
    return from(this.api.getRecetaIngredientesActivos(recetaId));
  }

  calcularCostoIngrediente(recetaIngredienteId: number): Observable<number> {
    return from(this.api.calcularCostoIngrediente(recetaIngredienteId));
  }

  validarStockIngrediente(recetaIngredienteId: number): Observable<boolean> {
    return from(this.api.validarStockIngrediente(recetaIngredienteId));
  }

  // ✅ NUEVOS MÉTODOS PARA ARQUITECTURA CON VARIACIONES

  // Sabor methods
  getSaboresByProducto(productoId: number): Observable<any[]> {
    return from(this.api.getSaboresByProducto(productoId));
  }

  getAllSabores(filtros?: { productoId?: number | null; categoria?: string | null; activo?: boolean | null; texto?: string | null; }): Observable<any[]> {
    return from(this.api.getAllSabores(filtros));
  }

  repararRecetasCompartidas(): Observable<{ recetasCompartidas: number; variacionesReparadas: number }> {
    return from(this.api.repararRecetasCompartidas());
  }

  createSabor(saborData: {
    nombre: string;
    categoria: string;
    descripcion?: string;
    productoId: number;
    imageUrl?: string | null;
  }): Observable<{ sabor: any; receta: any; mensaje: string }> {
    return from(this.api.createSabor(saborData));
  }

  updateSabor(saborId: number, saborData: Partial<any>): Observable<any> {
    return from(this.api.updateSabor(saborId, saborData));
  }

  deleteSabor(saborId: number): Observable<{ success: boolean; mensaje: string }> {
    return from(this.api.deleteSabor(saborId));
  }

  getSaboresEstadisticas(productoId: number): Observable<{
    totalSabores: number;
    saboresActivos: number;
    totalRecetas: number;
    totalVariaciones: number;
  }> {
    return from(this.api.getSaboresEstadisticas(productoId));
  }

  // RecetaPresentacion methods
  getVariacionesByProducto(productoId: number): Observable<any[]> {
    return from(this.api.getVariacionesByProducto(productoId));
  }

  getVariacionesByProductoAndPresentacion(productoId: number, presentacionId: number): Observable<any[]> {
    return from(this.api.getVariacionesByProductoAndPresentacion(productoId, presentacionId));
  }

  getVariacionesByReceta(recetaId: number): Observable<any[]> {
    return from(this.api.getVariacionesByReceta(recetaId));
  }

  createRecetaPresentacion(variacionData: {
    recetaId: number;
    presentacionId: number;
    saborId: number;
    nombre_generado?: string;
    sku?: string;
    precio_ajuste?: number;
  }): Observable<any> {
    return from(this.api.createRecetaPresentacion(variacionData));
  }

  updateRecetaPresentacion(variacionId: number, variacionData: Partial<any>): Observable<any> {
    return from(this.api.updateRecetaPresentacion(variacionId, variacionData));
  }

  deleteRecetaPresentacion(variacionId: number): Observable<{ success: boolean; mensaje: string }> {
    return from(this.api.deleteRecetaPresentacion(variacionId));
  }

  // bulkUpdateVariaciones(updates: Array<{ variacionId: number; precio_ajuste?: number; activo?: boolean; }>): Observable<{ success: boolean; actualizadas: number }> {
  //   return from(this.api.bulkUpdateVariaciones(updates));
  // }

  bulkUpdateVariaciones(updates: Array<{
    variacionId: number;
    precio_ajuste?: number;
    activo?: boolean;
  }>): Observable<{ success: boolean; actualizadas: number }> {
    return from(this.api.bulkUpdateVariaciones(updates));
  }

  recalcularCostoVariacion(variacionId: number): Observable<{
    success: boolean;
    costoAnterior: number;
    costoNuevo: number;
    mensaje: string;
  }> {
    return from(this.api.recalcularCostoVariacion(variacionId));
  }

  generateVariacionesFaltantes(productoId: number): Observable<{
    success: boolean;
    variacionesGeneradas: number;
    variaciones: any[];
  }> {
    return from(this.api.generateVariacionesFaltantes(productoId));
  }

  // Stock Movimiento methods
  getStockMovimientos(): Observable<StockMovimiento[]> {
    return from(this.api.getStockMovimientos());
  }

  getStockMovimientosByProducto(productoId: number): Observable<StockMovimiento[]> {
    return from(this.api.getStockMovimientosByProducto(productoId));
  }

  createStockMovimiento(stockMovimientoData: Partial<StockMovimiento>): Observable<StockMovimiento> {
    return from(this.api.createStockMovimiento(stockMovimientoData));
  }

  updateStockMovimiento(stockMovimientoId: number, stockMovimientoData: Partial<StockMovimiento>): Observable<any> {
    return from(this.api.updateStockMovimiento(stockMovimientoId, stockMovimientoData));
  }

  deleteStockMovimiento(stockMovimientoId: number): Observable<any> {
    return from(this.api.deleteStockMovimiento(stockMovimientoId));
  }

  procesarStockVenta(ventaId: number): Observable<any> {
    return from(this.api.procesarStockVenta(ventaId));
  }

  revertirStockVenta(ventaId: number): Observable<any> {
    return from(this.api.revertirStockVenta(ventaId));
  }

  getVentaRapidaAbierta(cajaId: number): Observable<any> {
    return from(this.api.getVentaRapidaAbierta(cajaId));
  }

  getEstadoCobroVenta(ventaId: number): Observable<any> {
    return from(this.api.getEstadoCobroVenta(ventaId));
  }

  registrarCobroParcial(ventaId: number, payload: any): Observable<any> {
    return from(this.api.registrarCobroParcial(ventaId, payload));
  }

  anularCobroParcial(cobroParcialId: number): Observable<any> {
    return from(this.api.anularCobroParcial(cobroParcialId));
  }

  // Additional helper methods
  searchProductosByNombre(nombre: string, mode: 'venta' | 'compra' = 'venta'): Observable<Producto[]> {
    return from(this.api.searchProductosByNombre(nombre, mode));
  }

  getProductosByTipo(tipo: string): Observable<Producto[]> {
    return from(this.api.getProductosByTipo(tipo));
  }

  getProductosWithStock(): Observable<Producto[]> {
    return from(this.api.getProductosWithStock());
  }

  // Conversion Moneda methods
  getConversionesMoneda(): Observable<ConversionMoneda[]> {
    return from(this.api.getConversionesMoneda());
  }

  createConversionMoneda(conversionData: Partial<ConversionMoneda>): Observable<ConversionMoneda> {
    return from(this.api.createConversionMoneda(conversionData));
  }

  updateConversionMoneda(conversionId: number, conversionData: Partial<ConversionMoneda>): Observable<any> {
    return from(this.api.updateConversionMoneda(conversionId, conversionData));
  }

  deleteConversionMoneda(conversionId: number): Observable<any> {
    return from(this.api.deleteConversionMoneda(conversionId));
  }

  // Configuracion Monetaria methods
  getConfiguracionMonetaria(): Observable<ConfiguracionMonetaria> {
    return from(this.api.getConfiguracionMonetaria());
  }

  createConfiguracionMonetaria(configData: Partial<ConfiguracionMonetaria>): Observable<ConfiguracionMonetaria> {
    return from(this.api.createConfiguracionMonetaria(configData));
  }

  updateConfiguracionMonetaria(configId: number, configData: Partial<ConfiguracionMonetaria>): Observable<any> {
    return from(this.api.updateConfiguracionMonetaria(configId, configData));
  }

  // TipoPrecio methods
  getTiposPrecio(): Observable<TipoPrecio[]> {
    return from(this.api.getTiposPrecio());
  }

  getTipoPrecio(tipoPrecioId: number): Observable<TipoPrecio> {
    return from(this.api.getTipoPrecio(tipoPrecioId));
  }

  createTipoPrecio(tipoPrecioData: Partial<TipoPrecio>): Observable<TipoPrecio> {
    return from(this.api.createTipoPrecio(tipoPrecioData));
  }

  updateTipoPrecio(tipoPrecioId: number, tipoPrecioData: Partial<TipoPrecio>): Observable<any> {
    return from(this.api.updateTipoPrecio(tipoPrecioId, tipoPrecioData));
  }

  deleteTipoPrecio(tipoPrecioId: number): Observable<any> {
    return from(this.api.deleteTipoPrecio(tipoPrecioId));
  }

  recalculateAllRecipeCosts(): Observable<any[]> {
    return from(this.api.recalculateAllRecipeCosts());
  }

  recalculateRecipeCost(recetaId: number): Observable<any> {
    return from(this.api.recalculateRecipeCost(recetaId));
  }
  getRecetaFases(recetaId: number): Observable<any[]> {
    return from(this.api.getRecetaFases(recetaId));
  }
  createRecetaFase(data: any): Observable<any> {
    return from(this.api.createRecetaFase(data));
  }
  updateRecetaFase(faseId: number, data: any): Observable<any> {
    return from(this.api.updateRecetaFase(faseId, data));
  }
  deleteRecetaFase(faseId: number): Observable<any> {
    return from(this.api.deleteRecetaFase(faseId));
  }
  reorderRecetaFases(recetaId: number, ordenIds: number[]): Observable<any> {
    return from(this.api.reorderRecetaFases(recetaId, ordenIds));
  }
  setRecetaFaseIngredientes(faseId: number, recetaIngredienteIds: number[]): Observable<any> {
    return from(this.api.setRecetaFaseIngredientes(faseId, recetaIngredienteIds));
  }
  getRecetaMateriales(recetaId: number): Observable<any[]> {
    return from(this.api.getRecetaMateriales(recetaId));
  }
  createRecetaMaterial(data: any): Observable<any> {
    return from(this.api.createRecetaMaterial(data));
  }
  updateRecetaMaterial(materialId: number, data: any): Observable<any> {
    return from(this.api.updateRecetaMaterial(materialId, data));
  }
  deleteRecetaMaterial(materialId: number): Observable<any> {
    return from(this.api.deleteRecetaMaterial(materialId));
  }
  exportRecetaPdf(recetaId: number): Observable<any> {
    return from(this.api.exportRecetaPdf(recetaId));
  }

  // Sabor methods
  getSabores(): Observable<string[]> {
    return from(this.api.getSabores());
  }

  createOrUpdateSabor(saborData: any): Observable<{ success: boolean, message: string }> {
    return from(this.api.createOrUpdateSabor(saborData));
  }

  getSaborDetails(categoria: string): Observable<any> {
    return from(this.api.getSaborDetails(categoria));
  }

  // ✅ NUEVO: Método para obtener un mapeo de variacionId -> recetaId
  getRecetasIdsPorVariacionIds(variacionIds: number[]): Observable<{ [variacionId: number]: number }> {
    return from(this.api.getRecetasIdsPorVariacionIds(variacionIds));
  }

  // =============================================
  // PdvAtajoGrupo
  // =============================================
  getPdvAtajoGrupos(): Observable<any[]> {
    return from(this.api.getPdvAtajoGrupos());
  }
  getPdvAtajoGrupo(id: number): Observable<any> {
    return from(this.api.getPdvAtajoGrupo(id));
  }
  createPdvAtajoGrupo(data: any): Observable<any> {
    return from(this.api.createPdvAtajoGrupo(data));
  }
  updatePdvAtajoGrupo(id: number, data: any): Observable<any> {
    return from(this.api.updatePdvAtajoGrupo(id, data));
  }
  deletePdvAtajoGrupo(id: number): Observable<any> {
    return from(this.api.deletePdvAtajoGrupo(id));
  }
  reorderPdvAtajoGrupos(orderedIds: number[]): Observable<any> {
    return from(this.api.reorderPdvAtajoGrupos(orderedIds));
  }

  // =============================================
  // PdvAtajoItem
  // =============================================
  getPdvAtajoItems(): Observable<any[]> {
    return from(this.api.getPdvAtajoItems());
  }
  getPdvAtajoItem(id: number): Observable<any> {
    return from(this.api.getPdvAtajoItem(id));
  }
  getPdvAtajoItemsByGrupo(grupoId: number): Observable<any[]> {
    return from(this.api.getPdvAtajoItemsByGrupo(grupoId));
  }
  createPdvAtajoItem(data: any): Observable<any> {
    return from(this.api.createPdvAtajoItem(data));
  }
  updatePdvAtajoItem(id: number, data: any): Observable<any> {
    return from(this.api.updatePdvAtajoItem(id, data));
  }
  deletePdvAtajoItem(id: number): Observable<any> {
    return from(this.api.deletePdvAtajoItem(id));
  }

  // =============================================
  // PdvAtajoGrupoItem (join)
  // =============================================
  assignAtajoItemToGrupo(grupoId: number, itemId: number, posicion: number): Observable<any> {
    return from(this.api.assignAtajoItemToGrupo(grupoId, itemId, posicion));
  }
  removeAtajoItemFromGrupo(grupoId: number, itemId: number): Observable<any> {
    return from(this.api.removeAtajoItemFromGrupo(grupoId, itemId));
  }
  reorderAtajoItemsInGrupo(grupoId: number, orderedItemIds: number[]): Observable<any> {
    return from(this.api.reorderAtajoItemsInGrupo(grupoId, orderedItemIds));
  }

  // =============================================
  // PdvAtajoItemProducto (join)
  // =============================================
  getPdvAtajoItemProductos(atajoItemId: number): Observable<any[]> {
    return from(this.api.getPdvAtajoItemProductos(atajoItemId));
  }
  assignProductoToAtajoItem(atajoItemId: number, productoId: number, data?: any): Observable<any> {
    return from(this.api.assignProductoToAtajoItem(atajoItemId, productoId, data));
  }
  removeProductoFromAtajoItem(id: number): Observable<any> {
    return from(this.api.removeProductoFromAtajoItem(id));
  }
  reorderProductosInAtajoItem(atajoItemId: number, orderedIds: number[]): Observable<any> {
    return from(this.api.reorderProductosInAtajoItem(atajoItemId, orderedIds));
  }

  // =============================================
  // Caja Mayor
  // =============================================
  getCajasMayor(): Observable<any[]> {
    return from(this.api.getCajasMayor());
  }
  getCajaMayor(id: number): Observable<any> {
    return from(this.api.getCajaMayor(id));
  }
  createCajaMayor(data: any): Observable<any> {
    return from(this.api.createCajaMayor(data));
  }
  updateCajaMayor(id: number, data: any): Observable<any> {
    return from(this.api.updateCajaMayor(id, data));
  }
  cerrarCajaMayor(id: number): Observable<any> {
    return from(this.api.cerrarCajaMayor(id));
  }

  // Caja Mayor Saldos
  getCajaMayorSaldos(cajaMayorId: number): Observable<any[]> {
    return from(this.api.getCajaMayorSaldos(cajaMayorId));
  }
  recalcularSaldos(cajaMayorId: number): Observable<any> {
    return from(this.api.recalcularSaldos(cajaMayorId));
  }

  // Caja Mayor Movimientos
  getCajaMayorMovimientos(cajaMayorId: number, filtros?: any): Observable<any> {
    return from(this.api.getCajaMayorMovimientos(cajaMayorId, filtros));
  }

  getCajaMayorMovimientosConsolidados(cajaMayorId: number, filtros?: any): Observable<any> {
    return from(this.api.getCajaMayorMovimientosConsolidados(cajaMayorId, filtros));
  }
  createCajaMayorMovimiento(data: any): Observable<any> {
    return from(this.api.createCajaMayorMovimiento(data));
  }
  anularCajaMayorMovimiento(id: number, motivo: string): Observable<any> {
    return from(this.api.anularCajaMayorMovimiento(id, motivo));
  }
  getCajaMayorConfiguracion(cajaMayorId: number): Observable<any> {
    return from(this.api.getCajaMayorConfiguracion(cajaMayorId));
  }
  saveCajaMayorConfiguracion(
    cajaMayorId: number,
    data: {
      formaPagoIds?: number[];
      cuentaBancariaIds: number[];
      mostrarCuentasPorPagar?: boolean;
      mostrarCuentasPorCobrar?: boolean;
      /** Tope de descuento al cobrar CPC, en % del cobro. null = sin tope. */
      descuentoCpcMaxPorcentaje?: number | null;
    }
  ): Observable<any> {
    return from(this.api.saveCajaMayorConfiguracion(cajaMayorId, data));
  }
  getCuentaBancariaResumen(cuentaBancariaId: number): Observable<any> {
    return from(this.api.getCuentaBancariaResumen(cuentaBancariaId));
  }
  getCuentasBancariasResumenes(ids: number[]): Observable<any[]> {
    return from(this.api.getCuentasBancariasResumenes(ids));
  }
  getCajaMayorCppResumen(): Observable<any[]> {
    return from(this.api.getCajaMayorCppResumen());
  }
  getCajaMayorCpcResumen(): Observable<any[]> {
    return from(this.api.getCajaMayorCpcResumen());
  }

  // Gasto Categorias
  getGastoCategorias(): Observable<any[]> {
    return from(this.api.getGastoCategorias());
  }
  getGastoCategoria(id: number): Observable<any> {
    return from(this.api.getGastoCategoria(id));
  }
  createGastoCategoria(data: any): Observable<any> {
    return from(this.api.createGastoCategoria(data));
  }
  updateGastoCategoria(id: number, data: any): Observable<any> {
    return from(this.api.updateGastoCategoria(id, data));
  }
  deleteGastoCategoria(id: number): Observable<any> {
    return from(this.api.deleteGastoCategoria(id));
  }

  // Gastos
  getGastos(filtros?: any): Observable<any[]> {
    return from(this.api.getGastos(filtros));
  }
  getGasto(id: number): Observable<any> {
    return from(this.api.getGasto(id));
  }
  createGasto(data: any): Observable<any> {
    return from(this.api.createGasto(data));
  }
  anularGasto(id: number, motivo: string): Observable<any> {
    return from(this.api.anularGasto(id, motivo));
  }
  createPagoJornal(data: any): Observable<any[]> {
    return from(this.api.createPagoJornal(data));
  }
  solBandeja(filtros?: any): Observable<any> {
    return from(this.api.solBandeja(filtros));
  }
  solConsultar(id: number, texto: string): Observable<any> {
    return from(this.api.solConsultar(id, texto));
  }
  solRechazar(id: number, motivo: string): Observable<any> {
    return from(this.api.solRechazar(id, motivo));
  }
  solAprobar(id: number, comentario?: string): Observable<any> {
    return from(this.api.solAprobar(id, comentario));
  }
  fichaGet(funcionarioId: number): Observable<any> {
    return from(this.api.fichaGet(funcionarioId));
  }
  fichaGuardar(funcionarioId: number, data: any): Observable<any> {
    return from(this.api.fichaGuardar(funcionarioId, data));
  }
  fichaVerificar(funcionarioId: number): Observable<any> {
    return from(this.api.fichaVerificar(funcionarioId));
  }
  getJornalerosPdv(): Observable<any> {
    return from(this.api.getJornalerosPdv());
  }
  getReporteJornales(filtros?: any): Observable<any> {
    return from(this.api.getReporteJornales(filtros));
  }
  createGastoCaja(data: any): Observable<any> {
    return from(this.api.createGastoCaja(data));
  }
  getGastosCaja(cajaId: number, incluirAnulados?: boolean): Observable<any[]> {
    return from(this.api.getGastosCaja(cajaId, incluirAnulados));
  }
  getGastoCaja(gastoId: number): Observable<any> {
    return from(this.api.getGastoCaja(gastoId));
  }
  editGastoCaja(gastoId: number, data: any): Observable<any> {
    return from(this.api.editGastoCaja(gastoId, data));
  }
  anularGastoCaja(gastoId: number, motivo?: string, opts?: { ajuste?: { motivo?: string } }): Observable<any> {
    return from(this.api.anularGastoCaja(gastoId, motivo, opts));
  }
  crearValeCaja(data: any): Observable<any> {
    return from(this.api.crearValeCaja(data));
  }
  pagarValeCaja(data: any): Observable<any> {
    return from(this.api.pagarValeCaja(data));
  }
  crearCompraSimplificadaCaja(data: any): Observable<any> {
    return from(this.api.crearCompraSimplificadaCaja(data));
  }
  pagarCompraCuotaCaja(data: any): Observable<any> {
    return from(this.api.pagarCompraCuotaCaja(data));
  }
  anularEgresoCaja(egresoId: number, motivo?: string): Observable<any> {
    return from(this.api.anularEgresoCaja(egresoId, motivo));
  }
  getEgresosCaja(cajaId: number, incluirAnulados?: boolean): Observable<any[]> {
    return from(this.api.getEgresosCaja(cajaId, incluirAnulados));
  }
  getValesPendientesFuncionario(funcionarioId: number): Observable<any[]> {
    return from(this.api.getValesPendientesFuncionario(funcionarioId));
  }
  buscarGlobal(termino: string): Observable<any> {
    return from(this.api.buscarGlobal(termino));
  }
  getMenuConfig(): Observable<any[]> {
    return from(this.api.getMenuConfig());
  }
  saveMenuConfig(items: any[]): Observable<any> {
    return from(this.api.saveMenuConfig(items));
  }
  editGasto(gastoId: number, data: any): Observable<any> {
    return from(this.api.editGasto(gastoId, data));
  }
  editCajaMayorMovimiento(movId: number, data: any): Observable<any> {
    return from(this.api.editCajaMayorMovimiento(movId, data));
  }
  getGastosProgramados(): Observable<any[]> {
    return from(this.api.getGastosProgramados());
  }

  // Retiros de Caja
  getRetirosCaja(filtros?: any): Observable<any[]> {
    return from(this.api.getRetirosCaja(filtros));
  }
  getRetiroCaja(id: number): Observable<any> {
    return from(this.api.getRetiroCaja(id));
  }
  createRetiroCaja(data: any): Observable<any> {
    return from(this.api.createRetiroCaja(data));
  }
  ingresarRetiroCaja(retiroId: number, cajaMayorId: number): Observable<any> {
    return from(this.api.ingresarRetiroCaja(retiroId, cajaMayorId));
  }
  generarRetiroCierreCaja(cajaId: number): Observable<any> {
    return from(this.api.generarRetiroCierreCaja(cajaId));
  }
  puedeAjustarCaja(cajaId: number): Observable<{ editable: boolean; motivoBloqueo?: string }> {
    return from(this.api.puedeAjustarCaja(cajaId));
  }
  finalizarAjusteCaja(cajaId: number, motivo?: string): Observable<any> {
    return from(this.api.finalizarAjusteCaja(cajaId, motivo));
  }
  enviarResumenCierreWhatsapp(cajaId: number, opts?: { forzar?: boolean; destino?: string }): Observable<any> {
    return from(this.api.callIpc('enviar-resumen-cierre-whatsapp', { cajaId, ...(opts || {}) }));
  }
  egresoCajaInicial(data: any): Observable<any> {
    return from(this.api.egresoCajaInicial(data));
  }
  abrirCajaDesdeConteo(conteoId: number, dispositivoId: number): Observable<any> {
    return from(this.api.abrirCajaDesdeConteo(conteoId, dispositivoId));
  }

  // ===================== BANKING =====================
  getCuentasBancarias(): Observable<any[]> {
    return from(this.api.getCuentasBancarias());
  }
  getCuentaBancaria(id: number): Observable<any> {
    return from(this.api.getCuentaBancaria(id));
  }
  createCuentaBancaria(data: any): Observable<any> {
    return from(this.api.createCuentaBancaria(data));
  }
  updateCuentaBancaria(id: number, data: any): Observable<any> {
    return from(this.api.updateCuentaBancaria(id, data));
  }
  deleteCuentaBancaria(id: number): Observable<any> {
    return from(this.api.deleteCuentaBancaria(id));
  }

  getCuentasBancariasDestinoByPersona(personaId: number, incluirInactivas: boolean): Observable<any[]> {
    return from(this.api.callIpc('get-cuentas-bancarias-destino-by-persona', { personaId, incluirInactivas }));
  }
  getCuentaBancariaDestino(id: number): Observable<any> {
    return from(this.api.callIpc('get-cuenta-bancaria-destino', id));
  }
  createCuentaBancariaDestino(data: any): Observable<any> {
    return from(this.api.callIpc('create-cuenta-bancaria-destino', data));
  }
  updateCuentaBancariaDestino(id: number, data: any): Observable<any> {
    return from(this.api.callIpc('update-cuenta-bancaria-destino', id, data));
  }
  deleteCuentaBancariaDestino(id: number): Observable<any> {
    return from(this.api.callIpc('delete-cuenta-bancaria-destino', id));
  }

  getMaquinasPos(): Observable<any[]> {
    return from(this.api.getMaquinasPos());
  }
  getMaquinaPos(id: number): Observable<any> {
    return from(this.api.getMaquinaPos(id));
  }
  createMaquinaPos(data: any): Observable<any> {
    return from(this.api.createMaquinaPos(data));
  }
  updateMaquinaPos(id: number, data: any): Observable<any> {
    return from(this.api.updateMaquinaPos(id, data));
  }
  deleteMaquinaPos(id: number): Observable<any> {
    return from(this.api.deleteMaquinaPos(id));
  }

  getAcreditacionesPos(filtros?: any): Observable<any> {
    return from(this.api.getAcreditacionesPos(filtros));
  }
  getAcreditacionPos(id: number): Observable<any> {
    return from(this.api.getAcreditacionPos(id));
  }
  createAcreditacionPos(data: any): Observable<any> {
    return from(this.api.createAcreditacionPos(data));
  }

  getMaquinaPosReglas(maquinaPosId: number): Observable<any> {
    return from(this.api.getMaquinaPosReglas(maquinaPosId));
  }

  saveMaquinaPosRegla(data: any): Observable<any> {
    return from(this.api.saveMaquinaPosRegla(data));
  }

  deleteMaquinaPosRegla(id: number): Observable<any> {
    return from(this.api.deleteMaquinaPosRegla(id));
  }

  cargarReglasObservadasPos(maquinaPosId: number, proveedor: string): Observable<any> {
    return from(this.api.cargarReglasObservadasPos(maquinaPosId, proveedor));
  }

  sugerirConciliacionPos(params: any): Observable<any> {
    return from(this.api.sugerirConciliacionPos(params));
  }

  conciliarAcreditacionesPos(params: any): Observable<any> {
    return from(this.api.conciliarAcreditacionesPos(params));
  }

  deshacerConciliacionPos(id: number): Observable<any> {
    return from(this.api.deshacerConciliacionPos(id));
  }

  getConciliacionesPos(cuentaBancariaId?: number): Observable<any> {
    return from(this.api.getConciliacionesPos(cuentaBancariaId));
  }

  getResumenAcreditacionesPos(params: any): Observable<any> {
    return from(this.api.getResumenAcreditacionesPos(params));
  }
  procesarAcreditacionesAuto(): Observable<any> {
    return from(this.api.procesarAcreditacionesAuto());
  }
  verificarAcreditacionPos(id: number, montoAcreditado: number): Observable<any> {
    return from(this.api.verificarAcreditacionPos(id, montoAcreditado));
  }
  getAcreditacionesPendientes(): Observable<any[]> {
    return from(this.api.getAcreditacionesPendientes());
  }
  acreditarTransferenciaBancaria(payload: any): Observable<any> {
    return from(this.api.acreditarTransferenciaBancaria(payload));
  }

  // ===================== CUENTAS POR PAGAR (FASE 3) =====================
  getCompraItemClases(opts?: { incluirInactivas?: boolean }): Observable<any[]> {
    return from(this.api.getCompraItemClases(opts));
  }
  createCompraItemClase(data: any): Observable<any> {
    return from(this.api.createCompraItemClase(data));
  }
  updateCompraItemClase(id: number, data: any): Observable<any> {
    return from(this.api.updateCompraItemClase(id, data));
  }
  getAliasProductosProveedor(proveedorId: number, opts?: { incluirInactivos?: boolean }): Observable<any[]> {
    return from(this.api.getAliasProductosProveedor(proveedorId, opts));
  }
  upsertAliasProducto(data: any): Observable<any> {
    return from(this.api.upsertAliasProducto(data));
  }
  getReporteComprasPorClase(params: { desde: string; hasta: string; monedaId?: number }): Observable<any> {
    return from(this.api.getReporteComprasPorClase(params));
  }
  getCompraCategorias(): Observable<any[]> {
    return from(this.api.getCompraCategorias());
  }
  createCompraCategoria(data: any): Observable<any> {
    return from(this.api.createCompraCategoria(data));
  }
  updateCompraCategoria(id: number, data: any): Observable<any> {
    return from(this.api.updateCompraCategoria(id, data));
  }
  deleteCompraCategoria(id: number): Observable<any> {
    return from(this.api.deleteCompraCategoria(id));
  }

  getCompraCuotas(compraId: number): Observable<any[]> {
    return from(this.api.getCompraCuotas(compraId));
  }
  setCompraCuotas(compraId: number, cuotas: any[]): Observable<any[]> {
    return from(this.api.setCompraCuotas(compraId, cuotas));
  }
  pagarCompraCuota(payload: any): Observable<any> {
    return from(this.api.pagarCompraCuota(payload));
  }

  getCuentasPorPagar(filtros?: any): Observable<any> {
    return from(this.api.getCuentasPorPagar(filtros));
  }
  getCuentaPorPagar(id: number): Observable<any> {
    return from(this.api.getCuentaPorPagar(id));
  }
  createCuentaPorPagar(data: any): Observable<any> {
    return from(this.api.createCuentaPorPagar(data));
  }
  updateCuentaPorPagar(id: number, data: any): Observable<any> {
    return from(this.api.updateCuentaPorPagar(id, data));
  }
  cancelarCuentaPorPagar(id: number): Observable<any> {
    return from(this.api.cancelarCuentaPorPagar(id));
  }
  getCuentaPorPagarCuotas(cppId: number): Observable<any[]> {
    return from(this.api.getCuentaPorPagarCuotas(cppId));
  }
  pagarCppCuota(payload: any): Observable<any> {
    return from(this.api.pagarCppCuota(payload));
  }
  pagarCppCuotaMixto(payload: any): Observable<any> {
    return from(this.api.pagarCppCuotaMixto(payload));
  }
  anularPagoMixtoCuota(payload: any): Observable<any> {
    return from(this.api.anularPagoMixtoCuota(payload));
  }
  getCuotasConPagoMixto(cuentaPorPagarId: number): Observable<any> {
    return from(this.api.getCuotasConPagoMixto(cuentaPorPagarId));
  }
  pagarCuotasComprasLote(payload: any): Observable<any> {
    return from(this.api.pagarCuotasComprasLote(payload));
  }

  getObligacionesPendientes(concepto: string, filtros?: any): Observable<any> {
    return from(this.api.getObligacionesPendientes(concepto, filtros));
  }

  registrarPagoConsolidado(payload: any): Observable<any> {
    return from(this.api.registrarPagoConsolidado(payload));
  }

  getPagoConsolidadoDetalle(pagoId: number): Observable<any> {
    return from(this.api.getPagoConsolidadoDetalle(pagoId));
  }

  anularPagoConsolidado(pagoId: number, motivo?: string): Observable<any> {
    return from(this.api.anularPagoConsolidado(pagoId, motivo));
  }
  getCuotasPendientesCompras(filtros?: any): Observable<any[]> {
    return from(this.api.getCuotasPendientesCompras(filtros));
  }
  cancelarCppCuota(payload: any): Observable<any> {
    return from(this.api.cancelarCppCuota(payload));
  }

  // ===================== DASHBOARD SHORTCUTS =====================
  getDashboardShortcuts(dashboardKey?: string): Observable<any[]> {
    return from(this.api.getDashboardShortcuts(dashboardKey));
  }
  createDashboardShortcut(data: any): Observable<any> {
    return from(this.api.createDashboardShortcut(data));
  }
  updateDashboardShortcut(id: number, data: any): Observable<any> {
    return from(this.api.updateDashboardShortcut(id, data));
  }
  deleteDashboardShortcut(id: number): Observable<any> {
    return from(this.api.deleteDashboardShortcut(id));
  }

  // ===================== ONBOARDING TASKS =====================
  getOnboardingStatus(): Observable<any> {
    return from(this.api.getOnboardingStatus());
  }
  markOnboardingTask(payload: { taskKey: string; action: 'MANUAL' | 'SKIPPED' | 'RESET' }): Observable<any> {
    return from(this.api.markOnboardingTask(payload));
  }
  getCotizacionMercado(): Observable<any> {
    return from(this.api.getCotizacionMercado());
  }
  // ===================== EMPRESA (singleton) =====================
  getEmpresa(): Observable<any> {
    return from(this.api.getEmpresa());
  }
  updateEmpresa(data: any): Observable<any> {
    return from(this.api.updateEmpresa(data));
  }

  // ===================== FASE 4: ENTRADAS VARIAS =====================
  getEntradaVariaCategorias(): Observable<any[]> {
    return from(this.api.getEntradaVariaCategorias());
  }
  getEntradaVariaCategoria(id: number): Observable<any> {
    return from(this.api.getEntradaVariaCategoria(id));
  }
  createEntradaVariaCategoria(data: any): Observable<any> {
    return from(this.api.createEntradaVariaCategoria(data));
  }
  updateEntradaVariaCategoria(id: number, data: any): Observable<any> {
    return from(this.api.updateEntradaVariaCategoria(id, data));
  }
  deleteEntradaVariaCategoria(id: number): Observable<any> {
    return from(this.api.deleteEntradaVariaCategoria(id));
  }
  getEntradasVarias(filtros?: any): Observable<any> {
    return from(this.api.getEntradasVarias(filtros));
  }
  getEntradaVaria(id: number): Observable<any> {
    return from(this.api.getEntradaVaria(id));
  }
  createEntradaVaria(data: any): Observable<any> {
    return from(this.api.createEntradaVaria(data));
  }
  anularEntradaVaria(id: number, motivo: string): Observable<any> {
    return from(this.api.anularEntradaVaria(id, motivo));
  }

  // ===================== FASE 4: OPERACIONES FINANCIERAS =====================
  getOperacionFinancieraCategorias(): Observable<any[]> {
    return from(this.api.getOperacionFinancieraCategorias());
  }
  getOperacionFinancieraCategoria(id: number): Observable<any> {
    return from(this.api.getOperacionFinancieraCategoria(id));
  }
  createOperacionFinancieraCategoria(data: any): Observable<any> {
    return from(this.api.createOperacionFinancieraCategoria(data));
  }
  updateOperacionFinancieraCategoria(id: number, data: any): Observable<any> {
    return from(this.api.updateOperacionFinancieraCategoria(id, data));
  }
  deleteOperacionFinancieraCategoria(id: number): Observable<any> {
    return from(this.api.deleteOperacionFinancieraCategoria(id));
  }
  getOperacionesFinancieras(filtros?: any): Observable<any> {
    return from(this.api.getOperacionesFinancieras(filtros));
  }
  getOperacionFinanciera(id: number): Observable<any> {
    return from(this.api.getOperacionFinanciera(id));
  }
  createOperacionFinanciera(data: any): Observable<any> {
    return from(this.api.createOperacionFinanciera(data));
  }
  anularOperacionFinanciera(id: number, motivo: string): Observable<any> {
    return from(this.api.anularOperacionFinanciera(id, motivo));
  }

  // ===================== MOVIMIENTOS CUENTA BANCARIA =====================
  getMovimientosCuentaBancaria(cuentaBancariaId: number, filtros?: any): Observable<any> {
    return from(this.api.getMovimientosCuentaBancaria(cuentaBancariaId, filtros));
  }
  createMovimientoBancario(data: any): Observable<any> {
    return from(this.api.createMovimientoBancario(data));
  }

  // ===================== FASE 4: CHEQUERAS + CHEQUES =====================
  getChequeras(): Observable<any[]> {
    return from(this.api.getChequeras());
  }
  getChequera(id: number): Observable<any> {
    return from(this.api.getChequera(id));
  }
  createChequera(data: any): Observable<any> {
    return from(this.api.createChequera(data));
  }
  updateChequera(id: number, data: any): Observable<any> {
    return from(this.api.updateChequera(id, data));
  }
  deleteChequera(id: number): Observable<any> {
    return from(this.api.deleteChequera(id));
  }
  getCheques(filtros?: any): Observable<any> {
    return from(this.api.getCheques(filtros));
  }
  getCheque(id: number): Observable<any> {
    return from(this.api.getCheque(id));
  }
  emitirCheque(data: any): Observable<any> {
    return from(this.api.emitirCheque(data));
  }
  cobrarCheque(id: number, data?: any): Observable<any> {
    return from(this.api.cobrarCheque(id, data));
  }
  anularCheque(id: number, motivo: string): Observable<any> {
    return from(this.api.anularCheque(id, motivo));
  }

  // ===================== RRHH: PERMISOS =====================
  getPermissions(modulo?: string): Observable<any[]> {
    return from(this.api.getPermissions(modulo));
  }
  getAllPermissions(): Observable<any[]> {
    return from(this.api.getAllPermissions());
  }
  createPermission(data: any): Observable<any> {
    return from(this.api.createPermission(data));
  }
  updatePermission(id: number, data: any): Observable<any> {
    return from(this.api.updatePermission(id, data));
  }
  deletePermission(id: number): Observable<any> {
    return from(this.api.deletePermission(id));
  }
  getRolePermissions(roleId: number): Observable<any[]> {
    return from(this.api.getRolePermissions(roleId));
  }
  setRolePermissions(roleId: number, permissionIds: number[]): Observable<any> {
    return from(this.api.setRolePermissions(roleId, permissionIds));
  }
  getPermissionsByUser(userId: number): Observable<any[]> {
    return from(this.api.getPermissionsByUser(userId));
  }
  seedPermissions(): Observable<any> {
    return from(this.api.seedPermissions());
  }

  // ===================== RRHH: CONFIGURACION =====================
  getConfiguracionesRrhh(): Observable<any[]> {
    return from(this.api.getConfiguracionesRrhh());
  }
  getConfiguracionRrhh(clave: string): Observable<any> {
    return from(this.api.getConfiguracionRrhh(clave));
  }
  createConfiguracionRrhh(data: any): Observable<any> {
    return from(this.api.createConfiguracionRrhh(data));
  }
  updateConfiguracionRrhh(id: number, data: any): Observable<any> {
    return from(this.api.updateConfiguracionRrhh(id, data));
  }
  deleteConfiguracionRrhh(id: number): Observable<any> {
    return from(this.api.deleteConfiguracionRrhh(id));
  }
  seedConfiguracionRrhh(): Observable<any> {
    return from(this.api.seedConfiguracionRrhh());
  }

  // ===================== RRHH: CARGOS =====================
  getCargos(): Observable<any[]> {
    return from(this.api.getCargos());
  }
  getCargo(id: number): Observable<any> {
    return from(this.api.getCargo(id));
  }
  createCargo(data: any): Observable<any> {
    return from(this.api.createCargo(data));
  }
  updateCargo(id: number, data: any): Observable<any> {
    return from(this.api.updateCargo(id, data));
  }
  deleteCargo(id: number): Observable<any> {
    return from(this.api.deleteCargo(id));
  }

  // ===================== RRHH: FUNCIONARIOS =====================
  getFuncionarios(filtros?: any): Observable<any[]> {
    return from(this.api.getFuncionarios(filtros));
  }
  getFuncionario(id: number): Observable<any> {
    return from(this.api.getFuncionario(id));
  }
  createFuncionario(data: any): Observable<any> {
    return from(this.api.createFuncionario(data));
  }
  updateFuncionario(id: number, data: any): Observable<any> {
    return from(this.api.updateFuncionario(id, data));
  }
  cambiarCargoFuncionario(id: number, data: any): Observable<any> {
    return from(this.api.cambiarCargoFuncionario(id, data));
  }
  cambiarSalarioFuncionario(id: number, data: any): Observable<any> {
    return from(this.api.cambiarSalarioFuncionario(id, data));
  }
  egresarFuncionario(id: number, data: any): Observable<any> {
    return from(this.api.egresarFuncionario(id, data));
  }
  getHistoricoCargos(funcionarioId: number): Observable<any[]> {
    return from(this.api.getHistoricoCargos(funcionarioId));
  }
  getHistoricoSalarios(funcionarioId: number): Observable<any[]> {
    return from(this.api.getHistoricoSalarios(funcionarioId));
  }
  getFuncionarioResumenFinanciero(funcionarioId: number): Observable<any> {
    return from(this.api.getFuncionarioResumenFinanciero(funcionarioId));
  }
  getFuncionarioDeCliente(clienteId: number): Observable<any> {
    return from(this.api.getFuncionarioDeCliente(clienteId));
  }

  // ===================== RRHH: DOCUMENTOS =====================
  getFuncionarioDocumentos(funcionarioId: number): Observable<any[]> {
    return from(this.api.getFuncionarioDocumentos(funcionarioId));
  }
  uploadFuncionarioDocumento(payload: any): Observable<any> {
    return from(this.api.uploadFuncionarioDocumento(payload));
  }
  deleteFuncionarioDocumento(id: number): Observable<any> {
    return from(this.api.deleteFuncionarioDocumento(id));
  }
  getFuncionarioDocumentoBase64(id: number): Observable<any> {
    return from(this.api.getFuncionarioDocumentoBase64(id));
  }
  updateFuncionarioDocumento(id: number, data: any): Observable<any> {
    return from(this.api.updateFuncionarioDocumento(id, data));
  }

  // ===================== RRHH: TURNOS =====================
  getTurnos(): Observable<any[]> {
    return from(this.api.getTurnos());
  }
  getTurno(id: number): Observable<any> {
    return from(this.api.getTurno(id));
  }
  createTurno(data: any): Observable<any> {
    return from(this.api.createTurno(data));
  }
  updateTurno(id: number, data: any): Observable<any> {
    return from(this.api.updateTurno(id, data));
  }
  deleteTurno(id: number): Observable<any> {
    return from(this.api.deleteTurno(id));
  }
  asignarTurnoFuncionario(data: any): Observable<any> {
    return from(this.api.asignarTurnoFuncionario(data));
  }
  cerrarFuncionarioTurno(id: number, fechaHasta?: Date): Observable<any> {
    return from(this.api.cerrarFuncionarioTurno(id, fechaHasta));
  }
  updateFuncionarioTurno(id: number, data: any): Observable<any> {
    return from(this.api.updateFuncionarioTurno(id, data));
  }
  getFuncionarioTurnos(funcionarioId: number): Observable<any[]> {
    return from(this.api.getFuncionarioTurnos(funcionarioId));
  }

  // ===================== RRHH: ASISTENCIAS =====================
  getAsistencias(filtros?: any): Observable<any[]> {
    return from(this.api.getAsistencias(filtros));
  }
  getAsistencia(id: number): Observable<any> {
    return from(this.api.getAsistencia(id));
  }
  createAsistencia(data: any): Observable<any> {
    return from(this.api.createAsistencia(data));
  }
  updateAsistencia(id: number, data: any): Observable<any> {
    return from(this.api.updateAsistencia(id, data));
  }
  justificarAsistencia(id: number, data: any): Observable<any> {
    return from(this.api.justificarAsistencia(id, data));
  }
  marcarAsistenciaMasiva(payload: any): Observable<any> {
    return from(this.api.marcarAsistenciaMasiva(payload));
  }

  // ===================== RRHH: RECONOCIMIENTO FACIAL =====================
  enrolarRostro(data: any): Observable<any> {
    return from(this.api.enrolarRostro(data));
  }
  getRostrosFuncionario(funcionarioId: number): Observable<any[]> {
    return from(this.api.getRostrosFuncionario(funcionarioId));
  }
  eliminarRostro(id: number): Observable<any> {
    return from(this.api.eliminarRostro(id));
  }
  ficharFacial(payload: any): Observable<any> {
    return from(this.api.ficharFacial(payload));
  }
  getFaceModelsStatus(): Observable<any> {
    return from(this.api.getFaceModelsStatus());
  }
  downloadFaceModels(): Observable<any> {
    return from(this.api.downloadFaceModels());
  }
  getFaceModelsBaseUrl(): Observable<any> {
    return from(this.api.getFaceModelsBaseUrl());
  }

  // ===================== RRHH: PENALIZACIONES =====================
  getPenalizaciones(filtros?: any): Observable<any[]> {
    return from(this.api.getPenalizaciones(filtros));
  }
  createPenalizacion(data: any): Observable<any> {
    return from(this.api.createPenalizacion(data));
  }
  updatePenalizacion(data: any): Observable<any> {
    return from(this.api.updatePenalizacion(data));
  }
  anularPenalizacion(id: number): Observable<any> {
    return from(this.api.anularPenalizacion(id));
  }

  // ===================== RRHH: FERIADOS =====================
  getFeriados(anio?: number): Observable<any[]> {
    return from(this.api.getFeriados(anio));
  }
  createFeriado(data: any): Observable<any> {
    return from(this.api.createFeriado(data));
  }
  updateFeriado(id: number, data: any): Observable<any> {
    return from(this.api.updateFeriado(id, data));
  }
  deleteFeriado(id: number): Observable<any> {
    return from(this.api.deleteFeriado(id));
  }

  // ===================== RRHH: HORAS EXTRA =====================
  getHorasExtra(filtros?: any): Observable<any[]> {
    return from(this.api.getHorasExtra(filtros));
  }
  createHoraExtra(data: any): Observable<any> {
    return from(this.api.createHoraExtra(data));
  }
  anularHoraExtra(id: number): Observable<any> {
    return from(this.api.anularHoraExtra(id));
  }

  // ===================== RRHH: VALES =====================
  getMotivosVale(): Observable<any[]> {
    return from(this.api.getMotivosVale());
  }
  createMotivoVale(data: any): Observable<any> {
    return from(this.api.createMotivoVale(data));
  }
  updateMotivoVale(id: number, data: any): Observable<any> {
    return from(this.api.updateMotivoVale(id, data));
  }
  deleteMotivoVale(id: number): Observable<any> {
    return from(this.api.deleteMotivoVale(id));
  }
  getVale(id: number): Observable<any> {
    return from(this.api.callIpc('get-vale', id));
  }
  getVales(filtros?: any): Observable<any[]> {
    return from(this.api.getVales(filtros));
  }
  getValesPendientesDescuento(funcionarioId: number): Observable<any[]> {
    return from(this.api.getValesPendientesDescuento(funcionarioId));
  }
  createVale(data: any): Observable<any> {
    return from(this.api.createVale(data));
  }
  crearValeConfirmado(data: any): Observable<any> {
    return from(this.api.crearValeConfirmado(data));
  }
  confirmarVale(id: number, payload: any): Observable<any> {
    return from(this.api.confirmarVale(id, payload));
  }
  anularVale(id: number, motivo: string): Observable<any> {
    return from(this.api.anularVale(id, motivo));
  }
  marcarValeDescontado(id: number, liquidacionId: number): Observable<any> {
    return from(this.api.marcarValeDescontado(id, liquidacionId));
  }

  // ===================== RRHH: LIQUIDACION CONCEPTOS =====================
  getLiquidacionConceptos(): Observable<any[]> {
    return from(this.api.getLiquidacionConceptos());
  }
  seedLiquidacionConceptos(): Observable<any> {
    return from(this.api.seedLiquidacionConceptos());
  }
  updateLiquidacionConcepto(id: number, data: any): Observable<any> {
    return from(this.api.updateLiquidacionConcepto(id, data));
  }

  // ===================== RRHH: LIQUIDACIONES SUELDO =====================
  getLiquidacionesSueldo(filtros?: any): Observable<any[]> {
    return from(this.api.getLiquidacionesSueldo(filtros));
  }
  getLiquidacionSueldo(id: number): Observable<any> {
    return from(this.api.getLiquidacionSueldo(id));
  }
  generarLiquidacionBorrador(payload: any): Observable<any> {
    return from(this.api.generarLiquidacionBorrador(payload));
  }
  agregarItemLiquidacion(liquidacionId: number, data: any): Observable<any> {
    return from(this.api.agregarItemLiquidacion(liquidacionId, data));
  }
  getCpcCuotasAbiertasFuncionario(funcionarioId: number, liquidacionId?: number): Observable<any> {
    return from(this.api.getCpcCuotasAbiertasFuncionario(funcionarioId, liquidacionId));
  }
  cobrarCpcPorLiquidacion(payload: any): Observable<any> {
    return from(this.api.cobrarCpcPorLiquidacion(payload));
  }
  revertirCobroCpcPorLiquidacion(payload: any): Observable<any> {
    return from(this.api.revertirCobroCpcPorLiquidacion(payload));
  }
  eliminarItemLiquidacion(itemId: number): Observable<any> {
    return from(this.api.eliminarItemLiquidacion(itemId));
  }
  aprobarLiquidacionSueldo(id: number): Observable<any> {
    return from(this.api.aprobarLiquidacionSueldo(id));
  }
  volverBorradorLiquidacionSueldo(id: number): Observable<any> {
    return from(this.api.volverBorradorLiquidacionSueldo(id));
  }
  marcarRevisadoLiquidacion(id: number): Observable<any> {
    return from(this.api.marcarRevisadoLiquidacion(id));
  }
  quitarRevisadoLiquidacion(id: number): Observable<any> {
    return from(this.api.quitarRevisadoLiquidacion(id));
  }
  ejecutarAprobacionAutomaticaLiquidaciones(payload: any): Observable<any> {
    return from(this.api.ejecutarAprobacionAutomaticaLiquidaciones(payload));
  }
  pagarLiquidacionSueldo(id: number, payload: any): Observable<any> {
    return from(this.api.pagarLiquidacionSueldo(id, payload));
  }
  anularLiquidacionSueldo(id: number, motivo: string): Observable<any> {
    return from(this.api.anularLiquidacionSueldo(id, motivo));
  }

  // ===================== RRHH: BONOS =====================
  getBonos(filtros?: any): Observable<any[]> {
    return from(this.api.getBonos(filtros));
  }
  createBono(data: any): Observable<any> {
    return from(this.api.createBono(data));
  }
  anularBono(id: number): Observable<any> {
    return from(this.api.anularBono(id));
  }

  // ===================== RRHH: AGUINALDOS =====================
  getAguinaldos(filtros?: any): Observable<any[]> {
    return from(this.api.getAguinaldos(filtros));
  }
  calcularAguinaldosAnio(anio: number): Observable<any> {
    return from(this.api.calcularAguinaldosAnio(anio));
  }
  aprobarAguinaldo(id: number): Observable<any> {
    return from(this.api.aprobarAguinaldo(id));
  }
  volverCalculadoAguinaldo(id: number): Observable<any> {
    return from(this.api.volverCalculadoAguinaldo(id));
  }
  pagarAguinaldo(id: number, payload: any): Observable<any> {
    return from(this.api.pagarAguinaldo(id, payload));
  }
  anularPagoAguinaldo(id: number, motivo?: string | { pagoId?: number; motivo?: string }): Observable<any> {
    return from(this.api.anularPagoAguinaldo(id, motivo));
  }
  fijarMontoAguinaldo(id: number, payload: { monto: number | null; motivo?: string }): Observable<any> {
    return from(this.api.fijarMontoAguinaldo(id, payload));
  }
  crearAguinaldoManual(payload: { funcionarioId: number; anio: number; monto: number; motivo: string }): Observable<any> {
    return from(this.api.crearAguinaldoManual(payload));
  }
  getMovimientosAguinaldoSinEnlazar(filtros?: any): Observable<any[]> {
    return from(this.api.getMovimientosAguinaldoSinEnlazar(filtros));
  }
  marcarAguinaldoPagadoExterno(id: number, payload: any): Observable<any> {
    return from(this.api.marcarAguinaldoPagadoExterno(id, payload));
  }

  // ===================== RRHH: VACACIONES =====================
  getVacaciones(filtros?: any): Observable<any[]> {
    return from(this.api.getVacaciones(filtros));
  }
  getVacacion(id: number): Observable<any> {
    return from(this.api.getVacacion(id));
  }
  generarVacacionesFuncionario(funcionarioId: number): Observable<any> {
    return from(this.api.generarVacacionesFuncionario(funcionarioId));
  }
  programarVacacionPeriodo(payload: any): Observable<any> {
    return from(this.api.programarVacacionPeriodo(payload));
  }
  marcarPeriodoGozado(periodoId: number): Observable<any> {
    return from(this.api.marcarPeriodoGozado(periodoId));
  }
  cancelarVacacionPeriodo(periodoId: number): Observable<any> {
    return from(this.api.cancelarVacacionPeriodo(periodoId));
  }
  venderDiasVacacion(payload: any): Observable<any> {
    return from(this.api.venderDiasVacacion(payload));
  }
  anularVentaVacacion(ventaId: number): Observable<any> {
    return from(this.api.anularVentaVacacion(ventaId));
  }

  // ===================== RRHH: LIQUIDACION FINAL =====================
  getLiquidacionesFinal(filtros?: any): Observable<any[]> {
    return from(this.api.getLiquidacionesFinal(filtros));
  }
  getLiquidacionFinal(id: number): Observable<any> {
    return from(this.api.getLiquidacionFinal(id));
  }
  generarLiquidacionFinal(payload: any): Observable<any> {
    return from(this.api.generarLiquidacionFinal(payload));
  }
  aprobarLiquidacionFinal(id: number): Observable<any> {
    return from(this.api.aprobarLiquidacionFinal(id));
  }
  pagarLiquidacionFinal(id: number, payload: any): Observable<any> {
    return from(this.api.pagarLiquidacionFinal(id, payload));
  }

  // ===================== COMISIONES: REGLAS =====================
  getReglasComision(filtros?: any): Observable<any[]> {
    return from(this.api.getReglasComision(filtros));
  }
  getReglaComision(id: number): Observable<any> {
    return from(this.api.getReglaComision(id));
  }
  createReglaComision(data: any): Observable<any> {
    return from(this.api.createReglaComision(data));
  }
  updateReglaComision(id: number, data: any): Observable<any> {
    return from(this.api.updateReglaComision(id, data));
  }
  deleteReglaComision(id: number): Observable<any> {
    return from(this.api.deleteReglaComision(id));
  }
  getFuncionariosRegla(reglaId: number): Observable<any[]> {
    return from(this.api.getFuncionariosRegla(reglaId));
  }
  asignarFuncionarioRegla(data: any): Observable<any> {
    return from(this.api.asignarFuncionarioRegla(data));
  }
  desasignarFuncionarioRegla(asignacionId: number): Observable<any> {
    return from(this.api.desasignarFuncionarioRegla(asignacionId));
  }

  // ===================== COMISIONES: LIQUIDACIONES =====================
  getLiquidacionesComision(filtros?: any): Observable<any[]> {
    return from(this.api.getLiquidacionesComision(filtros));
  }
  getLiquidacionComision(id: number): Observable<any> {
    return from(this.api.getLiquidacionComision(id));
  }
  generarLiquidacionComision(payload: any): Observable<any> {
    return from(this.api.generarLiquidacionComision(payload));
  }
  generarLiquidacionesComisionMes(periodo: string): Observable<any> {
    return from(this.api.generarLiquidacionesComisionMes(periodo));
  }
  aprobarLiquidacionComision(id: number): Observable<any> {
    return from(this.api.aprobarLiquidacionComision(id));
  }
  agregarItemManualLiquidacionComision(payload: any): Observable<any> {
    return from(this.api.agregarItemManualLiquidacionComision(payload));
  }
  eliminarItemLiquidacionComision(itemId: number): Observable<any> {
    return from(this.api.eliminarItemLiquidacionComision(itemId));
  }
  anularLiquidacionComision(id: number): Observable<any> {
    return from(this.api.anularLiquidacionComision(id));
  }

  // ===================== COMISIONES: EQUIPOS =====================
  getEquiposComision(filtros?: any): Observable<any[]> {
    return from(this.api.getEquiposComision(filtros));
  }
  getEquipoComision(id: number): Observable<any> {
    return from(this.api.getEquipoComision(id));
  }
  createEquipoComision(data: any): Observable<any> {
    return from(this.api.createEquipoComision(data));
  }
  updateEquipoComision(id: number, data: any): Observable<any> {
    return from(this.api.updateEquipoComision(id, data));
  }
  deleteEquipoComision(id: number): Observable<any> {
    return from(this.api.deleteEquipoComision(id));
  }
  agregarMiembroEquipo(payload: any): Observable<any> {
    return from(this.api.agregarMiembroEquipo(payload));
  }
  eliminarMiembroEquipo(miembroId: number): Observable<any> {
    return from(this.api.eliminarMiembroEquipo(miembroId));
  }
  actualizarPorcentajeMiembro(payload: any): Observable<any> {
    return from(this.api.actualizarPorcentajeMiembro(payload));
  }
  asignarReglaEquipo(payload: any): Observable<any> {
    return from(this.api.asignarReglaEquipo(payload));
  }
  desasignarReglaEquipo(asignacionId: number): Observable<any> {
    return from(this.api.desasignarReglaEquipo(asignacionId));
  }
  evaluarEquipoPeriodo(payload: any): Observable<any> {
    return from(this.api.evaluarEquipoPeriodo(payload));
  }

  // ===================== CUENTAS POR COBRAR (Fase 7) =====================
  getCuentasPorCobrar(filtros?: any): Observable<any> {
    return from(this.api.getCuentasPorCobrar(filtros));
  }
  getCuentaPorCobrar(id: number): Observable<any> {
    return from(this.api.getCuentaPorCobrar(id));
  }
  createCuentaPorCobrar(data: any): Observable<any> {
    return from(this.api.createCuentaPorCobrar(data));
  }
  updateCuentaPorCobrar(id: number, data: any): Observable<any> {
    return from(this.api.updateCuentaPorCobrar(id, data));
  }
  cancelarCuentaPorCobrar(payload: any): Observable<any> {
    return from(this.api.cancelarCuentaPorCobrar(payload));
  }
  reactivarCuentaPorCobrar(payload: { id: number; motivo: string }): Observable<any> {
    return from(this.api.reactivarCuentaPorCobrar(payload));
  }
  getCuentaPorCobrarCuotas(cpcId: number): Observable<any[]> {
    return from(this.api.getCuentaPorCobrarCuotas(cpcId));
  }
  cobrarCpcCuota(payload: any): Observable<any> {
    return from(this.api.cobrarCpcCuota(payload));
  }
  anularCobroCpcCuota(payload: any): Observable<any> {
    return from(this.api.anularCobroCpcCuota(payload));
  }
  recalcularSaldoCliente(clienteId: number): Observable<any> {
    return from(this.api.recalcularSaldoCliente(clienteId));
  }

  getConvenios(filtros?: any): Observable<any[]> {
    return from(this.api.getConvenios(filtros));
  }
  getConvenio(id: number): Observable<any> {
    return from(this.api.getConvenio(id));
  }
  createConvenio(data: any): Observable<any> {
    return from(this.api.createConvenio(data));
  }
  updateConvenio(id: number, data: any): Observable<any> {
    return from(this.api.updateConvenio(id, data));
  }
  deleteConvenio(id: number): Observable<any> {
    return from(this.api.deleteConvenio(id));
  }
  setConvenioClientes(payload: any): Observable<any> {
    return from(this.api.setConvenioClientes(payload));
  }
  getCobroConsolidadoPreview(convenioId: number): Observable<any> {
    return from(this.api.getCobroConsolidadoPreview(convenioId));
  }
  registrarCobroConsolidado(payload: any): Observable<any> {
    return from(this.api.registrarCobroConsolidado(payload));
  }
  getCobrosConsolidados(filtros?: any): Observable<any[]> {
    return from(this.api.getCobrosConsolidados(filtros));
  }
  getCobroConsolidado(id: number): Observable<any> {
    return from(this.api.getCobroConsolidado(id));
  }
  exportCobroConsolidadoPreviewPdf(convenioId: number): Observable<any> {
    return from(this.api.exportCobroConsolidadoPreviewPdf(convenioId));
  }
  exportReciboCobroConsolidadoPdf(cobroConsolidadoId: number): Observable<any> {
    return from(this.api.exportReciboCobroConsolidadoPdf(cobroConsolidadoId));
  }

  getClienteEstadoCuenta(clienteId: number): Observable<any> {
    return from(this.api.getClienteEstadoCuenta(clienteId));
  }

  getMovimientosClienteStats(clienteId: number): Observable<any> {
    return from(this.api.getMovimientosClienteStats(clienteId));
  }

  cobrarVentaCredito(payload: any): Observable<any> {
    return from(this.api.cobrarVentaCredito(payload));
  }

  // ===================== MOVIMIENTOS CLIENTE (Fase 7) =====================
  getMovimientosCliente(clienteId: number, filtros?: any): Observable<any> {
    return from(this.api.getMovimientosCliente(clienteId, filtros));
  }
  getSaldoCliente(clienteId: number): Observable<any> {
    return from(this.api.getSaldoCliente(clienteId));
  }

  // ===================== NOTIFICACIONES RRHH (Fase 8) =====================
  getNotificacionesRrhh(filtros?: any): Observable<any[]> {
    return from(this.api.getNotificacionesRrhh(filtros));
  }
  marcarNotificacionLeida(id: number): Observable<any> {
    return from(this.api.marcarNotificacionLeida(id));
  }
  marcarTodasNotificacionesLeidas(usuarioId?: number): Observable<any> {
    return from(this.api.marcarTodasNotificacionesLeidas(usuarioId));
  }
  generarNotificacionesRrhh(): Observable<any> {
    return from(this.api.generarNotificacionesRrhh());
  }
  countNotificacionesNoLeidas(usuarioId?: number): Observable<any> {
    return from(this.api.countNotificacionesNoLeidas(usuarioId));
  }

  // ===================== DASHBOARD RRHH (Fase 8) =====================
  getDashboardRrhhKpis(periodo: string): Observable<any> {
    return from(this.api.getDashboardRrhhKpis(periodo));
  }

  // ===================== DASHBOARDS POR DOMINIO =====================
  getCajasSelector(params: { desde?: string; hasta?: string; limite?: number } = {}): Observable<CajaSelectorItem[]> {
    return from(this.api.getCajasSelector(params));
  }

  getDashboardVentasKpis(param: string | DashboardVentasFiltro = 'week'): Observable<any> {
    return from(this.api.getDashboardVentasKpis(param));
  }
  getDashboardComprasKpis(rango: string = 'month'): Observable<any> {
    return from(this.api.getDashboardComprasKpis(rango));
  }
  getDashboardProductosKpis(rango: string = 'month'): Observable<any> {
    return from(this.api.getDashboardProductosKpis(rango));
  }
  getDashboardFinancieroKpis(): Observable<any> {
    return from(this.api.getDashboardFinancieroKpis());
  }
  getDashboardCajaMayorKpis(rango: string = 'month'): Observable<any> {
    return from(this.api.getDashboardCajaMayorKpis(rango));
  }
  getReporteVentasCierre(params: any): Observable<any> {
    return from(this.api.getReporteVentasCierre(params));
  }
  getReporteFinanzasCierre(params: any): Observable<any> {
    return from(this.api.getReporteFinanzasCierre(params));
  }
  enviarReporteWhatsapp(params: { base64: string; caption?: string; fileName?: string; destino?: string }): Observable<any> {
    return from(this.api.enviarReporteWhatsapp(params));
  }

  // ===================== REPORTES RRHH (Fase 8) =====================
  getReporteLiquidacionesMesData(periodo: string): Observable<any> {
    return from(this.api.getReporteLiquidacionesMesData(periodo));
  }
  exportReporteLiquidacionesMesExcel(periodo: string): Observable<any> {
    return from(this.api.exportReporteLiquidacionesMesExcel(periodo));
  }
  exportReporteLiquidacionesMesPdf(periodo: string): Observable<any> {
    return from(this.api.exportReporteLiquidacionesMesPdf(periodo));
  }
  getReporteAsistenciaMesData(periodo: string, funcionarioId?: number): Observable<any> {
    return from(this.api.getReporteAsistenciaMesData(periodo, funcionarioId));
  }
  exportReporteAsistenciaMesExcel(periodo: string, funcionarioId?: number): Observable<any> {
    return from(this.api.exportReporteAsistenciaMesExcel(periodo, funcionarioId));
  }
  getReporteValesMesData(periodo: string): Observable<any> {
    return from(this.api.getReporteValesMesData(periodo));
  }
  exportReporteValesMesExcel(periodo: string): Observable<any> {
    return from(this.api.exportReporteValesMesExcel(periodo));
  }
  getReportePrestamosActivosData(): Observable<any> {
    return from(this.api.getReportePrestamosActivosData());
  }
  exportReportePrestamosActivosExcel(): Observable<any> {
    return from(this.api.exportReportePrestamosActivosExcel());
  }
  getReporteComisionesMesData(periodo: string): Observable<any> {
    return from(this.api.getReporteComisionesMesData(periodo));
  }
  exportReporteComisionesMesExcel(periodo: string): Observable<any> {
    return from(this.api.exportReporteComisionesMesExcel(periodo));
  }
  exportReciboLiquidacionPdf(liquidacionId: number): Observable<any> {
    return from(this.api.exportReciboLiquidacionPdf(liquidacionId));
  }

  exportReciboAguinaldoPdf(aguinaldoId: number): Observable<any> {
    return from(this.api.exportReciboAguinaldoPdf(aguinaldoId));
  }
  getReporteAguinaldoAnualData(anio: number): Observable<any> {
    return from(this.api.getReporteAguinaldoAnualData(anio));
  }
  exportReporteAguinaldoAnualExcel(anio: number): Observable<any> {
    return from(this.api.exportReporteAguinaldoAnualExcel(anio));
  }
  exportReporteAguinaldoAnualPdf(anio: number): Observable<any> {
    return from(this.api.exportReporteAguinaldoAnualPdf(anio));
  }
  getReporteResumenIpsData(periodo: string): Observable<any> {
    return from(this.api.getReporteResumenIpsData(periodo));
  }
  exportReporteResumenIpsExcel(periodo: string): Observable<any> {
    return from(this.api.exportReporteResumenIpsExcel(periodo));
  }

  // ---- Facturacion (modulo de facturacion) ----
  getTimbrados(): Observable<Timbrado[]> {
    return from(this.api.callIpc('get-timbrados'));
  }
  getTimbrado(id: number): Observable<Timbrado> {
    return from(this.api.callIpc('get-timbrado', id));
  }
  createTimbrado(data: Partial<Timbrado>): Observable<Timbrado> {
    return from(this.api.callIpc('create-timbrado', data));
  }
  updateTimbrado(id: number, data: Partial<Timbrado>): Observable<any> {
    return from(this.api.callIpc('update-timbrado', id, data));
  }
  deleteTimbrado(id: number): Observable<any> {
    return from(this.api.callIpc('delete-timbrado', id));
  }
  getTimbradoDetalles(timbradoId?: number): Observable<TimbradoDetalle[]> {
    return from(this.api.callIpc('get-timbrado-detalles', timbradoId));
  }
  createTimbradoDetalle(data: Partial<TimbradoDetalle>): Observable<TimbradoDetalle> {
    return from(this.api.callIpc('create-timbrado-detalle', data));
  }
  updateTimbradoDetalle(id: number, data: Partial<TimbradoDetalle>): Observable<any> {
    return from(this.api.callIpc('update-timbrado-detalle', id, data));
  }
  deleteTimbradoDetalle(id: number): Observable<any> {
    return from(this.api.callIpc('delete-timbrado-detalle', id));
  }
  getFacturaPlantillas(tipo?: string): Observable<FacturaPlantilla[]> {
    return from(this.api.callIpc('get-factura-plantillas', tipo));
  }
  getFacturaPlantilla(id: number): Observable<FacturaPlantilla> {
    return from(this.api.callIpc('get-factura-plantilla', id));
  }
  createFacturaPlantilla(data: Partial<FacturaPlantilla>): Observable<FacturaPlantilla> {
    return from(this.api.callIpc('create-factura-plantilla', data));
  }
  updateFacturaPlantilla(id: number, data: Partial<FacturaPlantilla>): Observable<any> {
    return from(this.api.callIpc('update-factura-plantilla', id, data));
  }
  deleteFacturaPlantilla(id: number): Observable<any> {
    return from(this.api.callIpc('delete-factura-plantilla', id));
  }
  getFacturas(filtros?: any): Observable<Factura[]> {
    return from(this.api.callIpc('get-facturas', filtros));
  }
  getFactura(id: number): Observable<Factura> {
    return from(this.api.callIpc('get-factura', id));
  }
  createFactura(payload: { factura: Partial<Factura> & { timbradoDetalleId?: number; numeroManual?: number }; items: any[] }): Observable<Factura> {
    return from(this.api.callIpc('create-factura', payload));
  }

  getClientePorRuc(ruc: string): Observable<any> {
    return from(this.api.callIpc('get-cliente-por-ruc', ruc));
  }
  anularFactura(id: number, motivo: string): Observable<any> {
    return from(this.api.callIpc('anular-factura', id, motivo));
  }
  getFacturacionConfig(): Observable<FacturacionConfig> {
    return from(this.api.callIpc('get-facturacion-config'));
  }
  saveFacturacionConfig(data: any): Observable<FacturacionConfig> {
    return from(this.api.callIpc('save-facturacion-config', data));
  }

}
