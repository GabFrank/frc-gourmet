import { ipcMain } from 'electron';
import { DataSource, In } from 'typeorm';
import { Permission } from '../../src/app/database/entities/personas/permission.entity';
import { RolePermission } from '../../src/app/database/entities/personas/role-permission.entity';
import { UsuarioRole } from '../../src/app/database/entities/personas/usuario-role.entity';
import { Role } from '../../src/app/database/entities/personas/role.entity';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { setEntityUserTracking } from '../utils/entity.utils';
import { ensurePermission } from '../utils/auth.utils';

const SEED_PERMISOS: Array<{ codigo: string; descripcion: string; modulo: string }> = [
  // RRHH - Funcionarios
  { codigo: 'RRHH_FUNCIONARIO_VER', descripcion: 'Ver funcionarios', modulo: 'RRHH' },
  { codigo: 'RRHH_FUNCIONARIO_EDITAR', descripcion: 'Crear/editar funcionarios', modulo: 'RRHH' },
  { codigo: 'RRHH_FUNCIONARIO_EGRESAR', descripcion: 'Registrar egreso de funcionario', modulo: 'RRHH' },
  // RRHH - Asistencias
  { codigo: 'RRHH_ASISTENCIA_REGISTRAR', descripcion: 'Registrar asistencias', modulo: 'RRHH' },
  { codigo: 'RRHH_ASISTENCIA_JUSTIFICAR', descripcion: 'Justificar asistencias', modulo: 'RRHH' },
  // RRHH - Vales / Adelantos / Préstamos
  { codigo: 'RRHH_VALE_VER', descripcion: 'Ver detalle de vales y adelantos', modulo: 'RRHH' },
  { codigo: 'RRHH_VALE_CREAR', descripcion: 'Crear vales/adelantos', modulo: 'RRHH' },
  { codigo: 'RRHH_SOLICITUD_PROPIA', descripcion: 'Completar mi ficha y hacer mis solicitudes (vale) desde la app', modulo: 'RRHH' },
  { codigo: 'RRHH_SOLICITUD_GESTIONAR', descripcion: 'Aprobar, rechazar o consultar solicitudes de funcionarios', modulo: 'RRHH' },
  { codigo: 'RRHH_FICHA_SALUD_VER', descripcion: 'Ver datos de salud de la ficha (grupo sanguíneo, condiciones)', modulo: 'RRHH' },
  { codigo: 'RRHH_VALE_CONFIRMAR', descripcion: 'Confirmar vales/adelantos', modulo: 'RRHH' },
  { codigo: 'RRHH_VALE_ANULAR', descripcion: 'Anular vales/adelantos', modulo: 'RRHH' },
  { codigo: 'RRHH_PRESTAMO_OTORGAR', descripcion: 'Otorgar préstamos a funcionarios', modulo: 'RRHH' },
  // RRHH - Liquidaciones
  { codigo: 'RRHH_LIQUIDACION_GENERAR', descripcion: 'Generar liquidaciones de sueldo', modulo: 'RRHH' },
  { codigo: 'RRHH_LIQUIDACION_APROBAR', descripcion: 'Aprobar liquidaciones de sueldo', modulo: 'RRHH' },
  { codigo: 'RRHH_LIQUIDACION_PAGAR', descripcion: 'Pagar liquidaciones desde caja mayor', modulo: 'RRHH' },
  { codigo: 'RRHH_LIQUIDACION_ANULAR', descripcion: 'Anular liquidaciones pagadas', modulo: 'RRHH' },
  // RRHH - Vacaciones / Liquidación final
  { codigo: 'RRHH_VACACION_GESTIONAR', descripcion: 'Gestionar vacaciones', modulo: 'RRHH' },
  { codigo: 'RRHH_LIQUIDACION_FINAL_GENERAR', descripcion: 'Generar liquidaciones finales', modulo: 'RRHH' },
  // RRHH - Penalizaciones / Bonos
  { codigo: 'RRHH_PENALIZACION_REGISTRAR', descripcion: 'Registrar penalizaciones', modulo: 'RRHH' },
  { codigo: 'RRHH_BONO_OTORGAR', descripcion: 'Otorgar bonos manuales', modulo: 'RRHH' },
  // RRHH - Aguinaldo
  { codigo: 'RRHH_AGUINALDO_APROBAR', descripcion: 'Aprobar aguinaldos (desde el mes de aguinaldo)', modulo: 'RRHH' },
  { codigo: 'RRHH_AGUINALDO_PAGAR', descripcion: 'Pagar y anular el pago de aguinaldos', modulo: 'RRHH' },
  // Red de convenios entre empresas (#381)
  { codigo: 'RED_CONVENIOS_ADMIN', descripcion: 'Red de convenios: empresas par, claves, encender y apagar, compensaciones', modulo: 'FINANCIERO' },
  { codigo: 'RED_CONVENIOS_TESORERIA', descripcion: 'Red de convenios: pagos y cobros de deudas entre empresas', modulo: 'FINANCIERO' },
  // RRHH - Configuración
  { codigo: 'RRHH_CONFIG_EDITAR', descripcion: 'Editar configuración RRHH (IPS, vacaciones, etc.)', modulo: 'RRHH' },
  // Comisiones
  { codigo: 'COMISION_REGLA_VER', descripcion: 'Ver reglas de comisión', modulo: 'COMISIONES' },
  { codigo: 'COMISION_REGLA_GESTIONAR', descripcion: 'Crear/editar/eliminar reglas de comisión', modulo: 'COMISIONES' },
  { codigo: 'COMISION_REGLA_EDITAR', descripcion: 'Crear/editar reglas de comisión', modulo: 'COMISIONES' },
  { codigo: 'COMISION_LIQUIDACION_GENERAR', descripcion: 'Generar liquidaciones de comisión', modulo: 'COMISIONES' },
  { codigo: 'COMISION_LIQUIDACION_APROBAR', descripcion: 'Aprobar liquidaciones de comisión', modulo: 'COMISIONES' },
  { codigo: 'COMISION_LIQUIDACION_ANULAR', descripcion: 'Anular liquidaciones de comisión', modulo: 'COMISIONES' },
  { codigo: 'COMISION_EQUIPO_GESTIONAR', descripcion: 'Gestionar equipos de comisión', modulo: 'COMISIONES' },
  // Permisos sistema
  { codigo: 'SISTEMA_PERMISO_GESTIONAR', descripcion: 'Gestionar permisos y asignación a roles', modulo: 'SISTEMA' },
  { codigo: 'SISTEMA_ROL_GESTIONAR', descripcion: 'Gestionar roles del sistema', modulo: 'SISTEMA' },
  { codigo: 'SISTEMA_MENU_CONFIGURAR', descripcion: 'Configurar visibilidad y orden del menú lateral', modulo: 'SISTEMA' },
  // Cuentas por Cobrar (Fase 7)
  { codigo: 'CPC_GESTIONAR', descripcion: 'Gestionar cuentas por cobrar (crear/editar)', modulo: 'FINANCIERO' },
  { codigo: 'CPC_COBRAR', descripcion: 'Registrar cobros de cuotas de clientes', modulo: 'FINANCIERO' },
  { codigo: 'CPC_ANULAR', descripcion: 'Anular cobros de cuotas de clientes', modulo: 'FINANCIERO' },
  { codigo: 'CPC_DESCUENTO', descripcion: 'Conceder descuentos al cobrar cuentas por cobrar', modulo: 'FINANCIERO' },
  { codigo: 'CPC_CANCELAR', descripcion: 'Cancelar cuentas por cobrar', modulo: 'FINANCIERO' },
  // Cuentas Bancarias Destino (Fase 1 MVP - Proveedores)
  { codigo: 'FINANCIERO_CTA_BANCARIA_DESTINO_CREAR', descripcion: 'Crear cuenta bancaria destino (terceros)', modulo: 'FINANCIERO' },
  { codigo: 'FINANCIERO_CTA_BANCARIA_DESTINO_ACTUALIZAR', descripcion: 'Actualizar cuenta bancaria destino', modulo: 'FINANCIERO' },
  { codigo: 'FINANCIERO_CTA_BANCARIA_DESTINO_ELIMINAR', descripcion: 'Eliminar cuenta bancaria destino', modulo: 'FINANCIERO' },
  // RRHH Fase 8 - Dashboard, Notificaciones y Reportes
  { codigo: 'RRHH_DASHBOARD_VER', descripcion: 'Ver dashboard de RRHH con KPIs', modulo: 'RRHH' },
  { codigo: 'RRHH_REPORTE_GENERAR', descripcion: 'Generar y exportar reportes RRHH (PDF/Excel)', modulo: 'RRHH' },
  { codigo: 'RRHH_NOTIFICACIONES_VER', descripcion: 'Ver notificaciones del modulo RRHH', modulo: 'RRHH' },
  // RRHH - Disciplina y Reconocimiento (multas, premios, encuestas anonimas)
  { codigo: 'RRHH_DR_CONFIGURAR', descripcion: 'Configurar disciplina y reconocimiento (grupos, faltas, errores, premios, encuestas)', modulo: 'RRHH' },
  { codigo: 'RRHH_DR_REGISTRAR', descripcion: 'Registrar faltas y errores de disciplina', modulo: 'RRHH' },
  { codigo: 'RRHH_DR_PUNTUAR', descripcion: 'Cargar puntaje diario por criterios de premios', modulo: 'RRHH' },
  { codigo: 'RRHH_DR_APROBAR', descripcion: 'Aprobar/justificar faltas, resolver apelaciones y cerrar periodos de premios', modulo: 'RRHH' },
  { codigo: 'RRHH_DR_RESULTADOS_VER', descripcion: 'Ver resultados de premios y encuestas (periodo cerrado)', modulo: 'RRHH' },
  { codigo: 'RRHH_DR_VOTAR', descripcion: 'Votar en encuestas anonimas de companeros', modulo: 'RRHH' },
  { codigo: 'RRHH_DR_MIS_DATOS', descripcion: 'Ver mis faltas, puntos y premios, y apelar', modulo: 'RRHH' },
  // RRHH - Funciones y Tareas (FT)
  { codigo: 'RRHH_FT_CONFIGURAR', descripcion: 'Configurar funciones, plantillas de tareas/checklists, avisos y el motor', modulo: 'RRHH' },
  { codigo: 'RRHH_FT_VER_TODO', descripcion: 'Ver las tareas de todos los funcionarios', modulo: 'RRHH' },
  { codigo: 'RRHH_FT_MARCAR_PROPIAS', descripcion: 'Ver y marcar mis tareas y checklists', modulo: 'RRHH' },
  { codigo: 'RRHH_FT_VERIFICAR', descripcion: 'Verificar o rechazar tareas de otros y crear tareas manuales', modulo: 'RRHH' },
  { codigo: 'RRHH_FT_REPORTES', descripcion: 'Ver reportes de cumplimiento de tareas (solo lectura)', modulo: 'RRHH' },
  { codigo: 'RRHH_FT_AVISOS_GERENTE', descripcion: 'Marcar como enviados los avisos que manda el bot Gerente (canal GERENTE)', modulo: 'RRHH' },
  // Compras - Importacion OCR/IA
  { codigo: 'COMPRAS_IMPORTAR_FACTURA', descripcion: 'Importar facturas de compra con OCR + IA', modulo: 'COMPRAS' },
  { codigo: 'SISTEMA_CONFIGURAR_IA', descripcion: 'Configurar credenciales y parametros de IA (OCR de facturas)', modulo: 'SISTEMA' },
  // Dashboards por dominio
  { codigo: 'HOME_DASHBOARD_VER', descripcion: 'Ver dashboard de inicio', modulo: 'SISTEMA' },
  { codigo: 'VENTAS_DASHBOARD_VER', descripcion: 'Ver dashboard de Ventas con KPIs', modulo: 'VENTAS' },
  { codigo: 'COMPRAS_DASHBOARD_VER', descripcion: 'Ver dashboard de Compras con KPIs', modulo: 'COMPRAS' },
  { codigo: 'PRODUCTOS_DASHBOARD_VER', descripcion: 'Ver dashboard de Productos con KPIs', modulo: 'PRODUCTOS' },
  { codigo: 'FINANCIERO_DASHBOARD_VER', descripcion: 'Ver dashboard Financiero con KPIs', modulo: 'FINANCIERO' },
  { codigo: 'CAJA_MAYOR_DASHBOARD_VER', descripcion: 'Ver dashboard de Caja Mayor con KPIs', modulo: 'FINANCIERO' },
  { codigo: 'VENTAS_REPORTES_VER', descripcion: 'Ver reportes de Ventas (cierre de mes)', modulo: 'VENTAS' },
  { codigo: 'FINANCIERO_REPORTES_VER', descripcion: 'Ver reportes Financieros (cierre de mes)', modulo: 'FINANCIERO' },

  // Productos / Recetas / Stock
  { codigo: 'PRODUCTOS_VER', descripcion: 'Ver lista de productos', modulo: 'PRODUCTOS' },
  { codigo: 'PRODUCTOS_GESTIONAR', descripcion: 'Crear/editar/eliminar productos', modulo: 'PRODUCTOS' },
  { codigo: 'CATEGORIAS_GESTIONAR', descripcion: 'Gestionar familias/subfamilias de productos', modulo: 'PRODUCTOS' },
  { codigo: 'RECETAS_VER', descripcion: 'Ver recetas', modulo: 'PRODUCTOS' },
  { codigo: 'RECETAS_GESTIONAR', descripcion: 'Crear/editar/eliminar recetas', modulo: 'PRODUCTOS' },
  { codigo: 'INGREDIENTES_VER', descripcion: 'Ver ingredientes', modulo: 'PRODUCTOS' },
  { codigo: 'INGREDIENTES_GESTIONAR', descripcion: 'Crear/editar/eliminar ingredientes', modulo: 'PRODUCTOS' },
  { codigo: 'ADICIONALES_VER', descripcion: 'Ver adicionales', modulo: 'PRODUCTOS' },
  { codigo: 'ADICIONALES_GESTIONAR', descripcion: 'Crear/editar/eliminar adicionales', modulo: 'PRODUCTOS' },
  { codigo: 'SABORES_VER', descripcion: 'Ver sabores (multi-sabor pizza)', modulo: 'PRODUCTOS' },
  { codigo: 'SABORES_GESTIONAR', descripcion: 'Crear/editar/eliminar sabores', modulo: 'PRODUCTOS' },
  { codigo: 'STOCK_MOVIMIENTO_VER', descripcion: 'Ver movimientos de stock', modulo: 'PRODUCTOS' },
  { codigo: 'STOCK_MOVIMIENTO_REGISTRAR', descripcion: 'Registrar movimientos de stock manuales', modulo: 'PRODUCTOS' },

  // Ventas
  { codigo: 'VENTAS_PDV', descripcion: 'Operar punto de venta (PdV/mesas/comandas)', modulo: 'VENTAS' },
  { codigo: 'VENTAS_CANCELAR_CON_FICHAS', descripcion: 'Cancelar una venta que ya emitió fichas de cantina (las fichas siguen en manos del cliente)', modulo: 'VENTAS' },
  { codigo: 'VENTAS_PDV_CONFIGURAR', descripcion: 'Configurar el PdV (categorías, ítems, atajos, mesas, sectores, config)', modulo: 'VENTAS' },
  // Pedidos online. Hasta ahora todo el módulo usaba `VENTAS_PDV`, incluida la
  // configuración de la tienda y el borrado de zonas: cualquier cajero podía
  // tocarlas. Se separa gestión de configuración, igual que en el resto del PdV.
  { codigo: 'PEDIDOS_ONLINE_VER', descripcion: 'Ver la cola de pedidos de la web', modulo: 'VENTAS' },
  { codigo: 'PEDIDOS_ONLINE_GESTIONAR', descripcion: 'Aceptar, rechazar y avanzar pedidos de la web', modulo: 'VENTAS' },
  { codigo: 'PEDIDOS_ONLINE_PAGO_NO_DEVOLVER', descripcion: 'Al cancelar un pedido pagado online, marcar que el pago no entró o que no se devuelve', modulo: 'VENTAS' },
  { codigo: 'PEDIDOS_ONLINE_CONFIGURAR', descripcion: 'Configurar la tienda online y dibujar las zonas de reparto', modulo: 'VENTAS' },
  { codigo: 'VENTAS_HISTORICO_VER', descripcion: 'Ver historico de ventas concluidas', modulo: 'VENTAS' },
  { codigo: 'VENTAS_COBRAR', descripcion: 'Cobrar una venta: registrar pagos, vuelto y acreditaciones', modulo: 'VENTAS' },
  { codigo: 'PDV_PAGAR_VALE', descripcion: 'Crear/pagar vales de funcionario desde el cajón del PdV', modulo: 'VENTAS' },
  { codigo: 'PDV_PAGAR_COMPRA', descripcion: 'Crear/pagar compras desde el cajón del PdV', modulo: 'VENTAS' },
  { codigo: 'PDV_ANULAR_EGRESO', descripcion: 'Anular egresos de caja (vales/compras) del PdV', modulo: 'VENTAS' },
  { codigo: 'VENTAS_DELIVERY_CANCELAR_COBRADO', descripcion: 'Cancelar un delivery ya cobrado (revierte el cobro, el stock y la cuenta por cobrar)', modulo: 'VENTAS' },

  // Facturación legal (SET/SIFEN)
  { codigo: 'FACTURACION_VER', descripcion: 'Ver facturas, timbrados y plantillas', modulo: 'FACTURACION' },
  { codigo: 'FACTURACION_EMITIR', descripcion: 'Emitir facturas legales', modulo: 'FACTURACION' },
  { codigo: 'FACTURACION_ANULAR', descripcion: 'Anular facturas emitidas', modulo: 'FACTURACION' },
  { codigo: 'FACTURACION_TIMBRADO_GESTIONAR', descripcion: 'Gestionar timbrados y numeración', modulo: 'FACTURACION' },
  { codigo: 'FACTURACION_PLANTILLA_GESTIONAR', descripcion: 'Gestionar plantillas/diseños de factura', modulo: 'FACTURACION' },
  { codigo: 'FACTURACION_CONFIGURAR', descripcion: 'Configurar numeración/timbrado activo de facturación', modulo: 'FACTURACION' },

  // Compras / Proveedores
  { codigo: 'COMPRAS_VER', descripcion: 'Ver lista de compras', modulo: 'COMPRAS' },
  { codigo: 'COMPRAS_GESTIONAR', descripcion: 'Crear/editar/anular compras', modulo: 'COMPRAS' },
  { codigo: 'PROVEEDORES_VER', descripcion: 'Ver proveedores', modulo: 'COMPRAS' },
  { codigo: 'PROVEEDORES_GESTIONAR', descripcion: 'Crear/editar/eliminar proveedores', modulo: 'COMPRAS' },

  // Personas / Clientes / Usuarios
  { codigo: 'PERSONAS_VER', descripcion: 'Ver lista de personas', modulo: 'RRHH' },
  { codigo: 'PERSONAS_GESTIONAR', descripcion: 'Crear/editar/eliminar personas', modulo: 'RRHH' },
  { codigo: 'CLIENTES_VER', descripcion: 'Ver lista de clientes', modulo: 'RRHH' },
  { codigo: 'CLIENTES_GESTIONAR', descripcion: 'Crear/editar/eliminar clientes', modulo: 'RRHH' },
  { codigo: 'USUARIOS_GESTIONAR', descripcion: 'Crear/editar/eliminar usuarios y asignar roles', modulo: 'SISTEMA' },

  // Financiero
  { codigo: 'FINANCIERO_CAJA_VER', descripcion: 'Ver cajas y conteos', modulo: 'FINANCIERO' },
  { codigo: 'FINANCIERO_CAJA_OPERAR', descripcion: 'Abrir y cerrar la caja del turno, y cargar sus conteos', modulo: 'FINANCIERO' },
  { codigo: 'FINANCIERO_CAJA_GESTIONAR', descripcion: 'Borrar cajas/conteos y configurar las monedas habilitadas', modulo: 'FINANCIERO' },
  { codigo: 'FINANCIERO_CAJA_AJUSTAR', descripcion: 'Ajustar una caja ya cerrada (corregir conteo, agregar gasto/retiro)', modulo: 'FINANCIERO' },
  { codigo: 'CAJA_MAYOR_OPERAR', descripcion: 'Registrar movimientos/gastos/retiros en caja mayor', modulo: 'FINANCIERO' },
  { codigo: 'FINANCIERO_GASTO_VER', descripcion: 'Ver detalle de gastos de Caja Mayor', modulo: 'FINANCIERO' },
  { codigo: 'FINANCIERO_PAGO_CONSOLIDADO_VER', descripcion: 'Ver detalle de pagos consolidados de Caja Mayor', modulo: 'FINANCIERO' },
  { codigo: 'MONEDAS_GESTIONAR', descripcion: 'Gestionar monedas y cotizaciones', modulo: 'FINANCIERO' },
  { codigo: 'BANCOS_VER', descripcion: 'Ver cuentas bancarias, cheques y POS', modulo: 'FINANCIERO' },
  { codigo: 'BANCOS_GESTIONAR', descripcion: 'Gestionar cuentas bancarias, cheques y POS', modulo: 'FINANCIERO' },

  // Sistema / Configuracion
  { codigo: 'EMPRESA_CONFIGURAR', descripcion: 'Configurar datos de la empresa (nombre, RUC, logo, timbrado)', modulo: 'SISTEMA' },
  { codigo: 'IMPRESORAS_GESTIONAR', descripcion: 'Gestionar impresoras del sistema', modulo: 'SISTEMA' },
  { codigo: 'TICKETS_DISENAR', descripcion: 'Diseñar los tickets térmicos (crear, editar, activar y restaurar fábrica)', modulo: 'SISTEMA' },
  { codigo: 'SECTORES_IMPRESORAS_CONFIGURAR', descripcion: 'Asignar impresoras a sectores (M2M con rol comanda/ticket/precuenta)', modulo: 'SISTEMA' },
  { codigo: 'DISPOSITIVOS_GESTIONAR', descripcion: 'Gestionar dispositivos y puntos de venta', modulo: 'SISTEMA' },
  { codigo: 'SISTEMA_BACKUP', descripcion: 'Crear y restaurar backups de la base de datos', modulo: 'SISTEMA' },
  { codigo: 'SISTEMA_BD_CONFIGURAR', descripcion: 'Configurar base de datos (SQLite/Postgres)', modulo: 'SISTEMA' },
  { codigo: 'SISTEMA_MODO_CONFIGURAR', descripcion: 'Configurar modo de operacion (standalone/server/client)', modulo: 'SISTEMA' },
  { codigo: 'SISTEMA_DEVTOOLS', descripcion: 'Abrir las herramientas de desarrollo (consola) de la app', modulo: 'SISTEMA' },
  { codigo: 'NOTIFICACIONES_CONFIGURAR', descripcion: 'Configurar notificaciones por Email/WhatsApp (canales, receptores, eventos)', modulo: 'SISTEMA' },

  // Musica ambiental (Spotify Connect)
  { codigo: 'MUSICA_VER', descripcion: 'Ver el estado de la musica ambiental del local', modulo: 'SISTEMA' },
  { codigo: 'MUSICA_CONTROLAR', descripcion: 'Controlar la reproduccion: play/pausa, siguiente, volumen', modulo: 'SISTEMA' },
  { codigo: 'MUSICA_CONFIGURAR', descripcion: 'Conectar la cuenta de Spotify y elegir el dispositivo de salida', modulo: 'SISTEMA' },

  // Documentos (PDFs A4 firmables, tickets térmicos, adjuntos)
  { codigo: 'DOCUMENTOS_GENERAR_PDF', descripcion: 'Generar PDFs A4 (pagarés, recibos, liquidaciones, reportes operativos)', modulo: 'DOCUMENTOS' },
  { codigo: 'DOCUMENTOS_IMPRIMIR_TICKET', descripcion: 'Imprimir tickets térmicos (venta, comanda, pre-cuenta)', modulo: 'DOCUMENTOS' },
  { codigo: 'DOCUMENTOS_REIMPRIMIR_COMANDA', descripcion: 'Reimprimir comanda (total o por sector) cuando falla impresora', modulo: 'DOCUMENTOS' },
  { codigo: 'DOCUMENTOS_REIMPRIMIR_TICKET_VENTA', descripcion: 'Reimprimir ticket de venta desde historial', modulo: 'DOCUMENTOS' },
  { codigo: 'DOCUMENTOS_REIMPRIMIR_FICHAS', descripcion: 'Reimprimir las fichas de cantina de una venta directa (salen marcadas REIMPRESION)', modulo: 'DOCUMENTOS' },
  { codigo: 'DOCUMENTOS_ADJUNTAR', descripcion: 'Adjuntar archivos (escaneados firmados, comprobantes) a entidades', modulo: 'DOCUMENTOS' },
  { codigo: 'DOCUMENTOS_ADJUNTOS_ELIMINAR', descripcion: 'Eliminar adjuntos de entidades', modulo: 'DOCUMENTOS' },

  // KDS (Kitchen Display System)
  { codigo: 'COMANDAS_KDS_VER', descripcion: 'Ver pantallas KDS (comandas de cocina por sector)', modulo: 'VENTAS' },
  { codigo: 'COMANDAS_KDS_OPERAR', descripcion: 'Operar el KDS: marcar items en preparación/listo/entregado', modulo: 'VENTAS' },
  { codigo: 'COMANDAS_KDS_CONFIGURAR', descripcion: 'Configurar pantallas KDS (qué sectores muestra cada una)', modulo: 'VENTAS' },
];

export async function seedPermissions(dataSource: DataSource) {
  const repo = dataSource.getRepository(Permission);
  for (const seed of SEED_PERMISOS) {
    const existing = await repo.findOne({ where: { codigo: seed.codigo } });
    if (!existing) {
      const entity = repo.create({
        codigo: seed.codigo,
        descripcion: seed.descripcion,
        modulo: seed.modulo,
        activo: true,
      });
      await repo.save(entity);
    }
  }
}

export function registerPermissionsHandlers(
  dataSource: DataSource,
  getCurrentUser: () => Usuario | null,
) {
  ipcMain.handle('get-permissions', async (_event, modulo?: string) => {
    try {
      const repo = dataSource.getRepository(Permission);
      const where: any = { activo: true };
      if (modulo) where.modulo = modulo.toUpperCase();
      return await repo.find({ where, order: { modulo: 'ASC', codigo: 'ASC' } });
    } catch (error) {
      console.error('Error getting permissions:', error);
      throw error;
    }
  });

  ipcMain.handle('get-all-permissions', async () => {
    try {
      const repo = dataSource.getRepository(Permission);
      return await repo.find({ order: { modulo: 'ASC', codigo: 'ASC' } });
    } catch (error) {
      console.error('Error getting all permissions:', error);
      throw error;
    }
  });

  ipcMain.handle('create-permission', async (_event, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'SISTEMA_PERMISO_GESTIONAR');
      const repo = dataSource.getRepository(Permission);
      const entity = repo.create({
        codigo: (data.codigo || '').toUpperCase(),
        descripcion: data.descripcion,
        modulo: (data.modulo || '').toUpperCase(),
        activo: data.activo !== false,
      });
      await setEntityUserTracking(dataSource, entity, getCurrentUser()?.id, false);
      return await repo.save(entity);
    } catch (error) {
      console.error('Error creating permission:', error);
      throw error;
    }
  });

  ipcMain.handle('update-permission', async (_event, id: number, data: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'SISTEMA_PERMISO_GESTIONAR');
      const repo = dataSource.getRepository(Permission);
      const existing = await repo.findOne({ where: { id } });
      if (!existing) throw new Error(`Permission ${id} no encontrado`);
      if (data.descripcion !== undefined) existing.descripcion = data.descripcion;
      if (data.modulo !== undefined) existing.modulo = (data.modulo || '').toUpperCase();
      if (data.activo !== undefined) existing.activo = data.activo;
      await setEntityUserTracking(dataSource, existing, getCurrentUser()?.id, true);
      return await repo.save(existing);
    } catch (error) {
      console.error(`Error updating permission ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('delete-permission', async (_event, id: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'SISTEMA_PERMISO_GESTIONAR');
      const repo = dataSource.getRepository(Permission);
      await repo.delete(id);
      return { success: true };
    } catch (error) {
      console.error(`Error deleting permission ${id}:`, error);
      throw error;
    }
  });

  ipcMain.handle('get-role-permissions', async (_event, roleId: number) => {
    try {
      const repo = dataSource.getRepository(RolePermission);
      return await repo.find({
        where: { role: { id: roleId } as any },
        relations: ['permission', 'role'],
      });
    } catch (error) {
      console.error(`Error getting role permissions for role ${roleId}:`, error);
      throw error;
    }
  });

  ipcMain.handle('set-role-permissions', async (_event, roleId: number, permissionIds: number[]) => {
    await ensurePermission(dataSource, getCurrentUser, 'SISTEMA_PERMISO_GESTIONAR');
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const rpRepo = queryRunner.manager.getRepository(RolePermission);
      const roleRepo = queryRunner.manager.getRepository(Role);
      const permRepo = queryRunner.manager.getRepository(Permission);

      const role = await roleRepo.findOne({ where: { id: roleId } });
      if (!role) throw new Error(`Role ${roleId} no encontrado`);

      // Borrar asignaciones existentes
      await rpRepo
        .createQueryBuilder()
        .delete()
        .where('role_id = :roleId', { roleId })
        .execute();

      // Crear nuevas asignaciones
      const permissions = permissionIds.length
        ? await permRepo.find({ where: { id: In(permissionIds) } })
        : [];
      const userId = getCurrentUser()?.id;
      for (const p of permissions) {
        const rp = rpRepo.create({ role, permission: p });
        await setEntityUserTracking(dataSource, rp, userId, false);
        await rpRepo.save(rp);
      }
      await queryRunner.commitTransaction();
      return { success: true, count: permissions.length };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      console.error(`Error setting role permissions for role ${roleId}:`, error);
      throw error;
    } finally {
      await queryRunner.release();
    }
  });

  ipcMain.handle('get-permissions-by-user', async (_event, userId: number) => {
    try {
      // Obtener roles del usuario
      const usuarioRoleRepo = dataSource.getRepository(UsuarioRole);
      const usuarioRoles = await usuarioRoleRepo.find({
        where: { usuario: { id: userId } as any },
        relations: ['role'],
      });
      if (!usuarioRoles.length) return [];

      const roleIds = usuarioRoles.map((ur) => ur.role.id);

      // Obtener permisos asociados a esos roles
      const rpRepo = dataSource.getRepository(RolePermission);
      const rolePerms = await rpRepo.find({
        where: { role: { id: In(roleIds) } as any },
        relations: ['permission'],
      });

      // Deduplicar por código
      const seen = new Set<string>();
      const result: Permission[] = [];
      for (const rp of rolePerms) {
        if (rp.permission && rp.permission.activo && !seen.has(rp.permission.codigo)) {
          seen.add(rp.permission.codigo);
          result.push(rp.permission);
        }
      }
      return result;
    } catch (error) {
      console.error(`Error getting permissions for user ${userId}:`, error);
      throw error;
    }
  });

  ipcMain.handle('seed-permissions', async () => {
    try {
      await seedPermissions(dataSource);
      return { success: true };
    } catch (error) {
      console.error('Error seeding permissions:', error);
      throw error;
    }
  });
}
