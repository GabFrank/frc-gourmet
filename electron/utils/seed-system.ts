import { DataSource } from 'typeorm';
import { Persona } from '../../src/app/database/entities/personas/persona.entity';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { Role } from '../../src/app/database/entities/personas/role.entity';
import { UsuarioRole } from '../../src/app/database/entities/personas/usuario-role.entity';
import { RolePermission } from '../../src/app/database/entities/personas/role-permission.entity';
import { Permission } from '../../src/app/database/entities/personas/permission.entity';
import { TipoCliente } from '../../src/app/database/entities/personas/tipo-cliente.entity';
import { TipoPrecio } from '../../src/app/database/entities/financiero/tipo-precio.entity';
import { MonedaBillete } from '../../src/app/database/entities/financiero/moneda-billete.entity';
import { Moneda } from '../../src/app/database/entities/financiero/moneda.entity';
import { Dispositivo } from '../../src/app/database/entities/financiero/dispositivo.entity';
import { Sector } from '../../src/app/database/entities/ventas/sector.entity';
import { Cargo } from '../../src/app/database/entities/rrhh/cargo.entity';
import { MotivoVale } from '../../src/app/database/entities/rrhh/motivo-vale.entity';
import { Familia } from '../../src/app/database/entities/productos/familia.entity';
import { Subfamilia } from '../../src/app/database/entities/productos/subfamilia.entity';
import { Observacion } from '../../src/app/database/entities/productos/observacion.entity';
import { Turno } from '../../src/app/database/entities/rrhh/turno.entity';
import { Feriado } from '../../src/app/database/entities/rrhh/feriado.entity';
import { hashPassword, verifyPassword } from './password.utils';

/**
 * Seed de datos minimos del sistema para que la app sea operable post-reset.
 * Idempotente: solo inserta si las tablas estan vacias.
 *
 * IMPORTANTE: este seed corre DESPUES de seedPermissions y seedInitialData
 * para poder vincular el rol admin a todos los permisos seedeados.
 */
export async function seedSystemData(dataSource: DataSource): Promise<void> {
  console.log('Checking if system seed data is needed...');
  try {
    await seedAdminUserAndRole(dataSource);
    await markDefaultAdminMustChangePassword(dataSource);
    await syncAdminPermissions(dataSource);
    await seedRolesPlantilla(dataSource);
    await seedTipoCliente(dataSource);
    await seedTipoPrecio(dataSource);
    await seedMonedasBilletes(dataSource);
    await seedDispositivoDefault(dataSource);
    await seedSectorDefault(dataSource);
    await seedCargosBasicos(dataSource);
    await seedMotivosVale(dataSource);
    await seedFamiliaSubfamiliaDefault(dataSource);
    await seedTurnosDefault(dataSource);
    await seedFeriadosNacionalesPY(dataSource);
    await seedObservacionesBasicas(dataSource);
    console.log('System seed data check complete.');
  } catch (error) {
    console.error('Error during system seed:', error);
  }
}

/**
 * Si el rol ADMINISTRADOR ya existe (admin creado en seed inicial), asegura que
 * tenga TODOS los permisos del sistema, incluyendo los agregados despues.
 * Idempotente: solo asigna los faltantes.
 */
async function syncAdminPermissions(dataSource: DataSource): Promise<void> {
  const roleRepo = dataSource.getRepository(Role);
  const adminRole = await roleRepo.findOne({ where: { descripcion: 'ADMINISTRADOR' } });
  if (!adminRole) return;

  const permissionRepo = dataSource.getRepository(Permission);
  const rolePermissionRepo = dataSource.getRepository(RolePermission);

  const allPermissions = await permissionRepo.find();
  let added = 0;
  for (const perm of allPermissions) {
    const exists = await rolePermissionRepo.findOne({
      where: { role: { id: adminRole.id }, permission: { id: perm.id } },
    });
    if (!exists) {
      const rp = rolePermissionRepo.create({ role: adminRole, permission: perm });
      await rolePermissionRepo.save(rp);
      added++;
    }
  }
  if (added > 0) {
    console.log(`  Sync ADMINISTRADOR: ${added} permiso(s) nuevos asignados.`);
  }
}

/**
 * P0-3 bootstrap idempotente: para instalaciones que YA tenian un admin
 * con password default ('admin') antes de esta feature, marcamos la
 * columna `mustChangePassword=true` para que en su proximo login se
 * fuerce el cambio. Se evalua con verifyPassword en vez de comparar
 * hashes — bcrypt tiene salt distinto por hash. Idempotente: solo
 * actualiza si esta en false y el password matchea 'admin'.
 */
async function markDefaultAdminMustChangePassword(dataSource: DataSource): Promise<void> {
  try {
    const usuarioRepo = dataSource.getRepository(Usuario);
    // `Usuario.password` es `select: false`: el hash se pide explícito, si no
    // `verifyPassword` recibe undefined y el admin default nunca se detecta.
    const admin = await usuarioRepo
      .createQueryBuilder('usuario')
      .addSelect('usuario.password')
      .where('usuario.nickname = :nickname', { nickname: 'admin' })
      .getOne();
    if (!admin || admin.mustChangePassword || !admin.activo) return;
    const stillDefault = await verifyPassword('admin', admin.password);
    if (!stillDefault) return;
    admin.mustChangePassword = true;
    await usuarioRepo.save(admin);
    console.log('  Admin existente con password default detectado: mustChangePassword marcado en true.');
  } catch (e) {
    console.warn('  markDefaultAdminMustChangePassword skipped:', e);
  }
}

// ===================== ADMIN USER + ROLE + PERMISOS =====================
async function seedAdminUserAndRole(dataSource: DataSource): Promise<void> {
  const usuarioRepo = dataSource.getRepository(Usuario);
  const userCount = await usuarioRepo.count();
  if (userCount > 0) {
    console.log(`  Usuarios: ${userCount} ya existen, skipping admin seed.`);
    return;
  }

  const personaRepo = dataSource.getRepository(Persona);
  const roleRepo = dataSource.getRepository(Role);
  const usuarioRoleRepo = dataSource.getRepository(UsuarioRole);
  const permissionRepo = dataSource.getRepository(Permission);
  const rolePermissionRepo = dataSource.getRepository(RolePermission);

  const persona = personaRepo.create({
    nombre: 'ADMINISTRADOR',
    apellido: 'SISTEMA',
    activo: true,
  } as any);
  const savedPersona = await personaRepo.save(persona);

  const usuario = usuarioRepo.create({
    persona: savedPersona,
    nickname: 'admin',
    password: await hashPassword('admin'),
    activo: true,
    // P0-3: fuerza cambio de password en el primer login para no dejar
    // la instalacion con admin/admin operativa.
    mustChangePassword: true,
  });
  await usuarioRepo.save(usuario);

  let adminRole = await roleRepo.findOne({ where: { descripcion: 'ADMINISTRADOR' } });
  if (!adminRole) {
    adminRole = roleRepo.create({ descripcion: 'ADMINISTRADOR', activo: true });
    adminRole = await roleRepo.save(adminRole);
  }

  const usuarioRole = usuarioRoleRepo.create({ usuario, role: adminRole });
  await usuarioRoleRepo.save(usuarioRole);

  const allPermissions = await permissionRepo.find();
  let assignedCount = 0;
  for (const perm of allPermissions) {
    const exists = await rolePermissionRepo.findOne({
      where: { role: { id: adminRole.id }, permission: { id: perm.id } },
    });
    if (!exists) {
      const rp = rolePermissionRepo.create({ role: adminRole, permission: perm });
      await rolePermissionRepo.save(rp);
      assignedCount++;
    }
  }
  console.log(`  Admin user creado (admin/admin) + rol ADMINISTRADOR con ${assignedCount} permisos asignados.`);
}

// ===================== TIPO CLIENTE =====================
async function seedTipoCliente(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(TipoCliente);
  if ((await repo.count()) === 0) {
    await repo.save(repo.create({
      descripcion: 'CONSUMIDOR FINAL', activo: true, credito: false, descuento: false, porcentaje_descuento: 0,
    }));
    console.log('  TipoCliente: CONSUMIDOR FINAL creado.');
  }

  // CONVENIADO lo exige el alta de funcionario con "crear cliente conveniado"
  // (default de la UI). Sin él, el primer funcionario de una instalación nueva
  // fallaba y deshacía el alta entera. Se asegura por descripción (no por
  // `count`) para que llegue también a instalaciones existentes.
  if (!(await repo.findOne({ where: { descripcion: 'CONVENIADO' } }))) {
    await repo.save(repo.create({
      descripcion: 'CONVENIADO', activo: true, credito: true, descuento: false, porcentaje_descuento: 0,
    }));
    console.log('  TipoCliente: CONVENIADO creado.');
  }
}

// ===================== TIPO PRECIO =====================
async function seedTipoPrecio(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(TipoPrecio);
  const count = await repo.count();
  if (count > 0) {
    console.log(`  TipoPrecio: ${count} ya existen, skipping.`);
    return;
  }

  const tipos = [
    { descripcion: 'PRECIO NORMAL', autorizacion: false, activo: true },
  ];

  for (const data of tipos) {
    const entity = repo.create(data);
    await repo.save(entity);
  }
  console.log(`  TipoPrecio: ${tipos.length} creados.`);
}

// ===================== MONEDAS BILLETES =====================
async function seedMonedasBilletes(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(MonedaBillete);
  const count = await repo.count();
  if (count > 0) {
    console.log(`  MonedaBillete: ${count} ya existen, skipping.`);
    return;
  }

  const monedaRepo = dataSource.getRepository(Moneda);
  const guarani = await monedaRepo.findOneBy({ denominacion: 'GUARANI' });
  const dolar = await monedaRepo.findOneBy({ denominacion: 'DOLAR' });
  const real = await monedaRepo.findOneBy({ denominacion: 'REAL' });

  if (!guarani) {
    console.log('  MonedaBillete: skipping, GUARANI no encontrado.');
    return;
  }

  const billetes: { moneda: Moneda; valor: number }[] = [];
  // PYG denominaciones tipicas
  for (const v of [500, 1000, 2000, 5000, 10000, 20000, 50000, 100000]) {
    billetes.push({ moneda: guarani, valor: v });
  }
  if (dolar) {
    for (const v of [1, 5, 10, 20, 50, 100]) {
      billetes.push({ moneda: dolar, valor: v });
    }
  }
  if (real) {
    for (const v of [2, 5, 10, 20, 50, 100, 200]) {
      billetes.push({ moneda: real, valor: v });
    }
  }

  for (const data of billetes) {
    const entity = repo.create({ ...data, activo: true });
    await repo.save(entity);
  }
  console.log(`  MonedaBillete: ${billetes.length} creados.`);
}

// ===================== DISPOSITIVO DEFAULT =====================
async function seedDispositivoDefault(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(Dispositivo);
  const count = await repo.count();
  if (count > 0) {
    console.log(`  Dispositivo: ${count} ya existen, skipping.`);
    return;
  }

  const dispositivos = [
    { nombre: 'TERMINAL PRINCIPAL', isVenta: true, isCaja: true, isTouch: false, isMobile: false, activo: true },
  ];

  for (const data of dispositivos) {
    const entity = repo.create(data);
    await repo.save(entity);
  }
  console.log(`  Dispositivo: ${dispositivos.length} creado.`);
}

// ===================== SECTOR DEFAULT =====================
async function seedSectorDefault(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(Sector);
  const count = await repo.count();
  if (count > 0) {
    console.log(`  Sector: ${count} ya existen, skipping.`);
    return;
  }

  const sectores = [
    { nombre: 'SALON', activo: true },
  ];

  for (const data of sectores) {
    const entity = repo.create(data);
    await repo.save(entity);
  }
  console.log(`  Sector: ${sectores.length} creados.`);
}

// ===================== CARGOS BASICOS =====================
async function seedCargosBasicos(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(Cargo);
  const count = await repo.count();
  if (count > 0) {
    console.log(`  Cargo: ${count} ya existen, skipping.`);
    return;
  }

  const cargos = [
    { nombre: 'ADMINISTRADOR', activo: true },
    { nombre: 'CAJERO', activo: true },
    { nombre: 'MOZO', activo: true },
    { nombre: 'COCINERO', activo: true },
    { nombre: 'AYUDANTE COCINA', activo: true },
    { nombre: 'DELIVERY', activo: true },
    { nombre: 'LIMPIEZA', activo: true },
  ];

  for (const data of cargos) {
    const entity = repo.create(data as any);
    await repo.save(entity);
  }
  console.log(`  Cargo: ${cargos.length} creados.`);
}

// ===================== MOTIVOS DE VALE =====================
async function seedMotivosVale(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(MotivoVale);
  const count = await repo.count();
  if (count > 0) {
    console.log(`  MotivoVale: ${count} ya existen, skipping.`);
    return;
  }

  const motivos = [
    { nombre: 'ADELANTO DE SUELDO', activo: true },
    { nombre: 'PRESTAMO PERSONAL', activo: true },
    { nombre: 'EMERGENCIA', activo: true },
    { nombre: 'OTROS', activo: true },
  ];

  for (const data of motivos) {
    const entity = repo.create(data as any);
    await repo.save(entity);
  }
  console.log(`  MotivoVale: ${motivos.length} creados.`);
}

// ===================== FAMILIA / SUBFAMILIA DEFAULT =====================
async function seedFamiliaSubfamiliaDefault(dataSource: DataSource): Promise<void> {
  const famRepo = dataSource.getRepository(Familia);
  const count = await famRepo.count();
  if (count > 0) {
    console.log(`  Familia: ${count} ya existen, skipping.`);
    return;
  }

  const familia = await famRepo.save(famRepo.create({ nombre: 'GENERAL', activo: true }));

  const subRepo = dataSource.getRepository(Subfamilia);
  await subRepo.save(subRepo.create({ nombre: 'GENERAL', activo: true, familia }));

  console.log('  Familia/Subfamilia: 1 default "GENERAL" creada.');
}

// ===================== TURNOS DEFAULT =====================
async function seedTurnosDefault(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(Turno);
  const count = await repo.count();
  if (count > 0) {
    console.log(`  Turno: ${count} ya existen, skipping.`);
    return;
  }

  const turnos = [
    { nombre: 'MAÑANA', horaEntrada: '06:00', horaSalida: '14:00', toleranciaTardanzaMinutos: 5, activo: true },
    { nombre: 'TARDE', horaEntrada: '14:00', horaSalida: '22:00', toleranciaTardanzaMinutos: 5, activo: true },
    { nombre: 'NOCHE', horaEntrada: '22:00', horaSalida: '06:00', toleranciaTardanzaMinutos: 5, activo: true },
  ];

  for (const data of turnos) {
    const entity = repo.create(data as any);
    await repo.save(entity);
  }
  console.log(`  Turno: ${turnos.length} creados.`);
}

// ===================== FERIADOS NACIONALES PY =====================
// Sembramos feriados fijos del anio en curso. Los movibles (Jueves/Viernes Santo)
// requieren calculo de Pascua y los carga el usuario manualmente.
// Idempotente por fecha (unique).
async function seedFeriadosNacionalesPY(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(Feriado);
  const count = await repo.count();
  if (count > 0) {
    console.log(`  Feriado: ${count} ya existen, skipping.`);
    return;
  }

  const year = new Date().getFullYear();
  const fijos: Array<{ mes: number; dia: number; descripcion: string }> = [
    { mes: 1, dia: 1, descripcion: 'AÑO NUEVO' },
    { mes: 3, dia: 1, descripcion: 'DIA DE LOS HEROES' },
    { mes: 5, dia: 1, descripcion: 'DIA DEL TRABAJADOR' },
    { mes: 5, dia: 14, descripcion: 'DIA DE LA INDEPENDENCIA' },
    { mes: 5, dia: 15, descripcion: 'DIA DE LA INDEPENDENCIA' },
    { mes: 6, dia: 12, descripcion: 'PAZ DEL CHACO' },
    { mes: 8, dia: 15, descripcion: 'FUNDACION DE ASUNCION' },
    { mes: 9, dia: 29, descripcion: 'BATALLA DE BOQUERON' },
    { mes: 12, dia: 8, descripcion: 'VIRGEN DE CAACUPE' },
    { mes: 12, dia: 25, descripcion: 'NAVIDAD' },
  ];

  for (const f of fijos) {
    const entity = repo.create({
      fecha: new Date(year, f.mes - 1, f.dia),
      descripcion: f.descripcion,
      esNacional: true,
      recargoPorcentaje: 100,
      activo: true,
    });
    await repo.save(entity);
  }
  console.log(`  Feriado: ${fijos.length} feriados nacionales PY ${year} creados.`);
}

// ===================== OBSERVACIONES BASICAS =====================
async function seedObservacionesBasicas(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(Observacion);
  const count = await repo.count();
  if (count > 0) {
    console.log(`  Observacion: ${count} ya existen, skipping.`);
    return;
  }

  const observaciones = [
    'PARA LLEVAR',
    'PARA COMER AQUI',
    'SIN HIELO',
    'SIN CEBOLLA',
    'SIN TOMATE',
    'SIN SAL',
    'POCO COCIDO',
    'TERMINO MEDIO',
    'BIEN COCIDO',
    'SIN PICANTE',
    'EXTRA PICANTE',
  ];

  for (const descripcion of observaciones) {
    const entity = repo.create({ descripcion, activo: true });
    await repo.save(entity);
  }
  console.log(`  Observacion: ${observaciones.length} creadas.`);
}

// ===================== ROLES PLANTILLA =====================
// Crea roles plantilla con permisos curados si no existen. Idempotente por
// descripcion: si el rol ya existe (creado por usuario), NO toca sus permisos.
const ROLES_PLANTILLA: Array<{ descripcion: string; permisos: string[] }> = [
  {
    descripcion: 'GERENTE',
    permisos: [
      // Dashboards
      'HOME_DASHBOARD_VER',
      'VENTAS_DASHBOARD_VER', 'COMPRAS_DASHBOARD_VER', 'PRODUCTOS_DASHBOARD_VER',
      'FINANCIERO_DASHBOARD_VER', 'CAJA_MAYOR_DASHBOARD_VER', 'RRHH_DASHBOARD_VER',
      // RRHH
      'RRHH_FUNCIONARIO_VER', 'RRHH_FUNCIONARIO_EDITAR',
      'RRHH_ASISTENCIA_REGISTRAR', 'RRHH_ASISTENCIA_JUSTIFICAR',
      'RRHH_VALE_CREAR', 'RRHH_VALE_CONFIRMAR',
      'RRHH_PRESTAMO_OTORGAR',
      'RRHH_LIQUIDACION_GENERAR', 'RRHH_LIQUIDACION_APROBAR', 'RRHH_LIQUIDACION_PAGAR',
      'RRHH_VACACION_GESTIONAR', 'RRHH_LIQUIDACION_FINAL_GENERAR',
      'RRHH_PENALIZACION_REGISTRAR', 'RRHH_BONO_OTORGAR',
      'RRHH_AGUINALDO_APROBAR', 'RRHH_AGUINALDO_PAGAR',
      'RRHH_REPORTE_GENERAR', 'RRHH_NOTIFICACIONES_VER',
      'RRHH_CONFIG_EDITAR',
      // Comisiones
      'COMISION_REGLA_VER', 'COMISION_REGLA_GESTIONAR', 'COMISION_REGLA_EDITAR',
      'COMISION_LIQUIDACION_GENERAR', 'COMISION_LIQUIDACION_APROBAR',
      'COMISION_EQUIPO_GESTIONAR',
      // CPC + Compras
      'CPC_GESTIONAR', 'CPC_COBRAR', 'CPC_CANCELAR',
      'COMPRAS_IMPORTAR_FACTURA',
      // Productos / Recetas / Stock
      'PRODUCTOS_VER', 'PRODUCTOS_GESTIONAR',
      'CATEGORIAS_GESTIONAR',
      'RECETAS_VER', 'RECETAS_GESTIONAR',
      'INGREDIENTES_VER', 'INGREDIENTES_GESTIONAR',
      'ADICIONALES_VER', 'ADICIONALES_GESTIONAR',
      'SABORES_VER', 'SABORES_GESTIONAR',
      'STOCK_MOVIMIENTO_VER', 'STOCK_MOVIMIENTO_REGISTRAR',
      // Ventas
      'VENTAS_PDV', 'VENTAS_PDV_CONFIGURAR', 'VENTAS_HISTORICO_VER',
      // Pedidos online: el gerente gestiona y además configura la tienda y las zonas.
      'PEDIDOS_ONLINE_VER', 'PEDIDOS_ONLINE_GESTIONAR', 'PEDIDOS_ONLINE_CONFIGURAR',
      // Cajon del PdV: el gerente hace todo lo del cajero, y ademas anula.
      // PDV_ANULAR_EGRESO se le niega al cajero por separacion de funciones
      // (ver rol CAJERO), asi que tiene que vivir aca o no lo tiene nadie.
      'VENTAS_COBRAR',
      'PDV_PAGAR_VALE', 'PDV_PAGAR_COMPRA', 'PDV_ANULAR_EGRESO',
      // Facturación legal
      'FACTURACION_VER', 'FACTURACION_EMITIR', 'FACTURACION_ANULAR',
      'FACTURACION_TIMBRADO_GESTIONAR', 'FACTURACION_PLANTILLA_GESTIONAR', 'FACTURACION_CONFIGURAR',
      // Compras + Proveedores
      'COMPRAS_VER', 'COMPRAS_GESTIONAR',
      'PROVEEDORES_VER', 'PROVEEDORES_GESTIONAR',
      // Personas / Clientes
      'PERSONAS_VER', 'PERSONAS_GESTIONAR',
      'CLIENTES_VER', 'CLIENTES_GESTIONAR',
      // Financiero
      'FINANCIERO_CAJA_VER', 'FINANCIERO_CAJA_OPERAR', 'FINANCIERO_CAJA_GESTIONAR',
      'FINANCIERO_CAJA_AJUSTAR',
      'CAJA_MAYOR_OPERAR',
      'MONEDAS_GESTIONAR',
      'BANCOS_VER', 'BANCOS_GESTIONAR',
      // Sistema (no sensible)
      'EMPRESA_CONFIGURAR',
      'IMPRESORAS_GESTIONAR',
      'SECTORES_IMPRESORAS_CONFIGURAR',
      'DISPOSITIVOS_GESTIONAR',
      // Documentos (PDFs firmables, tickets térmicos, adjuntos)
      'DOCUMENTOS_GENERAR_PDF',
      'DOCUMENTOS_IMPRIMIR_TICKET',
      'DOCUMENTOS_REIMPRIMIR_COMANDA',
      'DOCUMENTOS_REIMPRIMIR_TICKET_VENTA',
      'DOCUMENTOS_REIMPRIMIR_FICHAS',
      // Cantina: cancelar una venta cuyas fichas ya están en manos del cliente
      'VENTAS_CANCELAR_CON_FICHAS',
      'DOCUMENTOS_ADJUNTAR',
      'DOCUMENTOS_ADJUNTOS_ELIMINAR',
      // Musica ambiental: el gerente configura la cuenta y el repertorio
      'MUSICA_VER', 'MUSICA_CONTROLAR', 'MUSICA_CONFIGURAR',
      // NOTA: NO se asigna USUARIOS_GESTIONAR, SISTEMA_BD_CONFIGURAR,
      // SISTEMA_MODO_CONFIGURAR, SISTEMA_BACKUP, SISTEMA_PERMISO_GESTIONAR,
      // SISTEMA_ROL_GESTIONAR. Esos quedan exclusivos del ADMINISTRADOR.
    ],
  },
  {
    descripcion: 'GERENTE_READONLY',
    permisos: [
      // Dashboards - solo lectura para auditoría Fase 1+
      'HOME_DASHBOARD_VER',
      'VENTAS_DASHBOARD_VER',
      'COMPRAS_DASHBOARD_VER',
      'PRODUCTOS_DASHBOARD_VER',
      'FINANCIERO_DASHBOARD_VER',
      'CAJA_MAYOR_DASHBOARD_VER',
      'RRHH_DASHBOARD_VER',
      // Reportes - acceso a reportes de cierre de mes
      'VENTAS_REPORTES_VER',
      'FINANCIERO_REPORTES_VER',
      // RRHH - solo ver funcionarios y notificaciones
      'RRHH_FUNCIONARIO_VER',
      'RRHH_NOTIFICACIONES_VER',
      // Comisiones - solo ver reglas
      'COMISION_REGLA_VER',
      // Productos / Recetas / Stock - solo lectura
      'PRODUCTOS_VER',
      'RECETAS_VER',
      'INGREDIENTES_VER',
      'ADICIONALES_VER',
      'SABORES_VER',
      'STOCK_MOVIMIENTO_VER',
      // Ventas - histórico y pedidos online, sin operar
      'VENTAS_HISTORICO_VER',
      'PEDIDOS_ONLINE_VER',
      // Facturación - solo ver
      'FACTURACION_VER',
      // Compras + Proveedores - solo ver
      'COMPRAS_VER',
      'PROVEEDORES_VER',
      // Personas / Clientes - solo ver
      'PERSONAS_VER',
      'CLIENTES_VER',
      // Financiero - solo ver cajas y bancos, sin operar
      'FINANCIERO_CAJA_VER',
      'BANCOS_VER',
      // Música - solo ver estado
      'MUSICA_VER',
      // KDS - solo ver comandas
      'COMANDAS_KDS_VER',
      // NOTA: Este rol es para auditoría/consulta. NO tiene permisos de
      // escritura, creación, edición, aprobación, pago, configuración ni
      // operación de ningún módulo. Ideal para bots de auditoría externa
      // o consultores que necesitan analizar datos sin capacidad de modificarlos.
    ],
  },
  {
    descripcion: 'CAJERO',
    permisos: [
      'HOME_DASHBOARD_VER', 'VENTAS_DASHBOARD_VER', 'CAJA_MAYOR_DASHBOARD_VER',
      'VENTAS_PDV', 'VENTAS_COBRAR', 'VENTAS_HISTORICO_VER',
      // Pedidos online: el cajero acepta y rechaza -es quien atiende el reparto-
      // pero NO configura la tienda ni dibuja zonas.
      'PEDIDOS_ONLINE_VER', 'PEDIDOS_ONLINE_GESTIONAR',
      // Facturación: el cajero factura al cobrar en el PdV
      'FACTURACION_VER', 'FACTURACION_EMITIR',
      // Vales/compras pagados desde el cajón del PdV (Utilitarios).
      // PDV_ANULAR_EGRESO NO se asigna al cajero (separación de funciones:
      // anular una salida de efectivo es acción de supervisor/gerente).
      'PDV_PAGAR_VALE', 'PDV_PAGAR_COMPRA',
      'PRODUCTOS_VER',
      'CLIENTES_VER', 'CLIENTES_GESTIONAR', // crear cliente al cobrar venta a credito
      // Abrir y cerrar SU caja, con sus conteos. No incluye borrar cajas ni
      // configurar las monedas del conteo: eso es FINANCIERO_CAJA_GESTIONAR.
      'FINANCIERO_CAJA_VER', 'FINANCIERO_CAJA_OPERAR',
      'CPC_COBRAR',
      'RRHH_ASISTENCIA_REGISTRAR',
      // Tickets de venta y comanda — el cajero imprime y reimprime su trabajo
      'DOCUMENTOS_IMPRIMIR_TICKET',
      'DOCUMENTOS_REIMPRIMIR_COMANDA',
      'DOCUMENTOS_REIMPRIMIR_TICKET_VENTA',
      // Cantina: el cajero reimprime las fichas cuando falla el papel
      'DOCUMENTOS_REIMPRIMIR_FICHAS',
      // Musica: el cajero controla la reproduccion y vota "no va" desde la PWA.
      // NO configura la cuenta ni el repertorio (eso es del gerente/admin).
      'MUSICA_VER', 'MUSICA_CONTROLAR',
    ],
  },
  {
    descripcion: 'MOZO',
    permisos: [
      'HOME_DASHBOARD_VER',
      'VENTAS_PDV', // atender mesas y tomar comandas
      'RRHH_ASISTENCIA_REGISTRAR',
      // El mozo dispara y reimprime comandas al agregar items en mesas
      'DOCUMENTOS_IMPRIMIR_TICKET',
      'DOCUMENTOS_REIMPRIMIR_COMANDA',
      // Musica: el mozo ve que suena pero no interviene (decision del dueno:
      // solo cajeros, gerentes y admin votan).
      'MUSICA_VER',
    ],
  },
  // Disciplina y Reconocimiento: el auditor registra faltas/errores y carga el
  // puntaje diario; el colaborador solo vota y ve lo suyo. Aprobar, configurar y
  // ver resultados NO van en plantillas: los asigna el propietario.
  {
    descripcion: 'AUDITOR_DR',
    permisos: ['RRHH_DR_REGISTRAR', 'RRHH_DR_PUNTUAR', 'RRHH_DR_VOTAR', 'RRHH_DR_MIS_DATOS'],
  },
  {
    descripcion: 'COLABORADOR_DR',
    // Funciones y Tareas: el mismo público que vota en DR marca sus propias tareas.
    // Solicitudes: completa su ficha y pide vales desde la app (PLAN-solicitudes-funcionario).
    permisos: ['RRHH_DR_VOTAR', 'RRHH_DR_MIS_DATOS', 'RRHH_FT_MARCAR_PROPIAS', 'RRHH_SOLICITUD_PROPIA'],
  },
];

/**
 * Crea roles plantilla y sincroniza sus permisos. Idempotente: si el rol no
 * existe se crea con todos los permisos del catalogo. Si ya existe, solo se
 * AGREGAN los permisos faltantes (nunca se quitan los que el usuario haya
 * personalizado). Esto permite agregar permisos nuevos a roles existentes en
 * instalaciones desplegadas sin perder customizaciones.
 */
async function seedRolesPlantilla(dataSource: DataSource): Promise<void> {
  const roleRepo = dataSource.getRepository(Role);
  const permissionRepo = dataSource.getRepository(Permission);
  const rolePermissionRepo = dataSource.getRepository(RolePermission);

  for (const plantilla of ROLES_PLANTILLA) {
    let role = await roleRepo.findOne({ where: { descripcion: plantilla.descripcion } });
    const isNew = !role;
    if (!role) {
      role = await roleRepo.save(roleRepo.create({ descripcion: plantilla.descripcion, activo: true }));
    }

    // Codigos ya asignados al rol (evita query repetitivo dentro del loop).
    const existingRps = await rolePermissionRepo.find({
      where: { role: { id: role.id } },
      relations: ['permission'],
    });
    const existingCodes = new Set(existingRps.map((rp) => rp.permission?.codigo).filter(Boolean) as string[]);

    let added = 0;
    let missing = 0;
    for (const codigo of plantilla.permisos) {
      if (existingCodes.has(codigo)) continue;
      const perm = await permissionRepo.findOne({ where: { codigo } });
      if (!perm) {
        missing++;
        continue;
      }
      await rolePermissionRepo.save(rolePermissionRepo.create({ role, permission: perm }));
      added++;
    }

    if (isNew) {
      console.log(`  Rol ${plantilla.descripcion}: creado con ${added}/${plantilla.permisos.length} permisos${missing ? ` (${missing} no encontrados)` : ''}.`);
    } else if (added > 0) {
      console.log(`  Rol ${plantilla.descripcion}: ${added} permiso(s) nuevos agregados (sync idempotente).`);
    }
  }
}
