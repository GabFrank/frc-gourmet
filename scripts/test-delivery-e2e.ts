/**
 * E2E del módulo de Delivery del PdV.
 *
 * Cubre los cuatro hallazgos bloqueantes de docs/DIAGNOSTICO-DELIVERY.md:
 *
 *  A-1 · el costo del envío entra en el total a cobrar (antes se regalaba);
 *  A-2 · cancelar un delivery cobrado revierte el cobro, el stock y la CPC,
 *        todo en una transacción;
 *  A-4 · la máquina de estados vive en el backend y rechaza los saltos
 *        ilegales, incluso llamando al handler directo (que es lo que puede
 *        hacer cualquier cliente por `/api/rpc`, que es default-allow).
 *
 * Más el alta atómica (B-3), la lista con pendientes de otras cajas (B-4), la
 * sincronización del costo al cambiar de zona (B-7) y el guard nuevo de
 * `updateDelivery`.
 *
 * Uso: npm run test:delivery
 */
import 'reflect-metadata';
import './_electron-mock';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource } from 'typeorm';

import { invokeHandler } from '../electron/utils/handler-registry';
import { getDataSourceOptions } from '../src/app/database/database.config';
import { registerVentasHandlers } from '../electron/handlers/ventas.handler';
import { registerDeliveryHandlers } from '../electron/handlers/delivery.handler';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

async function main() {
  const tmpDir = path.resolve(__dirname, '../.tmp');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const PG = process.argv.includes('--pg');
  let cerrarBase: () => Promise<void> = async () => {};
  let ds: DataSource;
  if (!PG) {
    const dbFile = path.join(tmpDir, 'test-delivery.db');
    if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
    const base = getDataSourceOptions(tmpDir);
    ds = new DataSource({ ...(base as any), database: dbFile, synchronize: false, migrationsRun: false });
    await ds.initialize();
  } else {
    // Postgres local: base temporal que se crea y se borra (FRC_PG_HOST/PORT/USERNAME/PASSWORD).
    const conn = {
      host: process.env['FRC_PG_HOST'] || 'localhost',
      port: process.env['FRC_PG_PORT'] ? Number(process.env['FRC_PG_PORT']) : 5432,
      username: process.env['FRC_PG_USERNAME'] || process.env['USER'] || 'postgres',
      password: process.env['FRC_PG_PASSWORD'] || undefined,
    };
    const nombre = `frc_gourmet_deliverytest_${process.pid}`;
    const admin = new DataSource({ type: 'postgres', ...conn, database: 'postgres' } as any);
    try { await admin.initialize(); } catch (e: any) {
      console.log(`[delivery-pg] SALTEADO: no hay Postgres disponible (${String(e.message).split('\n')[0]}).`);
      process.exit(0);
    }
    await admin.query(`CREATE DATABASE "${nombre}"`);
    ds = new DataSource({ ...(getDataSourceOptions(tmpDir, { type: 'postgres', ...conn, database: nombre } as any) as any), synchronize: false, migrationsRun: false });
    await ds.initialize();
    cerrarBase = async () => { await ds.destroy(); await admin.query(`DROP DATABASE IF EXISTS "${nombre}"`); await admin.destroy(); };
  }
  await ds.runMigrations({ transaction: 'each' });
  console.log('[delivery] Migraciones OK.');

  const E = (p: string) => require(`../src/app/database/entities/${p}`);
  const { Usuario } = E('personas/usuario.entity');
  const { Permission } = E('personas/permission.entity');
  const { Role } = E('personas/role.entity');
  const { RolePermission } = E('personas/role-permission.entity');
  const { UsuarioRole } = E('personas/usuario-role.entity');
  const { Persona } = E('personas/persona.entity');
  const { Cliente } = E('personas/cliente.entity');
  const { Cargo } = E('rrhh/cargo.entity');
  const { Funcionario } = E('rrhh/funcionario.entity');
  const { PrecioDelivery } = E('ventas/precio-delivery.entity');
  const { Delivery } = E('ventas/delivery.entity');
  const { Venta } = E('ventas/venta.entity');
  const { VentaItem } = E('ventas/venta-item.entity');
  const { PdvConfig } = E('ventas/pdv-config.entity');
  const { Caja } = E('financiero/caja.entity');
  const { Dispositivo } = E('financiero/dispositivo.entity');
  const { Conteo } = E('financiero/conteo.entity');
  const { Pago } = E('compras/pago.entity');
  const { PagoDetalle } = E('compras/pago-detalle.entity');
  const { Moneda } = E('financiero/moneda.entity');
  const { FormasPago } = E('compras/forma-pago.entity');
  const { StockMovimiento } = E('productos/stock-movimiento.entity');

  const save = (ent: any, data: any) =>
    ds.getRepository(ent).save(ds.getRepository(ent).create(data as any) as any);

  // Usuario con los permisos del cajero: opera el PdV, y ademas puede revertir
  // un cobro. El caso sin ese permiso se prueba con un segundo usuario.
  const cajero: any = await save(Usuario, { nickname: 'cajero', password: 'x', activo: true });
  const rol: any = await save(Role, { descripcion: 'CAJERO', activo: true });
  const permPdv: any = await save(Permission, { codigo: 'VENTAS_PDV', descripcion: 'PDV', activo: true });
  const permCancelar: any = await save(Permission, {
    codigo: 'VENTAS_DELIVERY_CANCELAR_COBRADO', descripcion: 'CANCELAR COBRADO', activo: true,
  });
  await save(RolePermission, { role: rol, permission: permPdv });
  await save(RolePermission, { role: rol, permission: permCancelar });
  await save(UsuarioRole, { usuario: cajero, role: rol });

  // Mozo: sólo VENTAS_PDV. No puede cancelar un delivery ya cobrado.
  const mozo: any = await save(Usuario, { nickname: 'mozo', password: 'x', activo: true });
  const rolMozo: any = await save(Role, { descripcion: 'MOZO', activo: true });
  await save(RolePermission, { role: rolMozo, permission: permPdv });
  await save(UsuarioRole, { usuario: mozo, role: rolMozo });

  let usuarioActual: any = cajero;

  // Datos base.
  await save(PdvConfig, { cantidad_mesas: 0 });
  const dispositivo: any = await save(Dispositivo, { nombre: 'CAJA-TEST', activo: true });
  // ⚠️ Una terminal por caja: desde la Fase 2 del guard de caja cerrada hay un
  // índice único parcial que prohíbe dos cajas ABIERTO en el mismo dispositivo,
  // y este fixture necesita DOS abiertas a la vez (probar que el delivery no se
  // cruza de caja). Dos cajas abiertas en terminales distintas es el modelo
  // real; dos en la misma nunca lo fue.
  let seqTerminal = 0;
  const nuevaCaja = async (disp?: any) => await save(Caja, {
    estado: 'ABIERTO', fechaApertura: new Date(), activo: true,
    dispositivo: disp ?? await save(Dispositivo, { nombre: `CAJA-TEST-${++seqTerminal}`, activo: true }),
    conteoApertura: await save(Conteo, {}),
  });
  const caja1: any = await nuevaCaja(dispositivo);
  const caja2: any = await nuevaCaja();
  const zonaCerca: any = await save(PrecioDelivery, { descripcion: 'CENTRO', valor: 5000, activo: true });
  const zonaLejos: any = await save(PrecioDelivery, { descripcion: 'PERIFERIA', valor: 15000, activo: true });
  const personaRep: any = await save(Persona, { nombre: 'JUAN REPARTIDOR' });
  const cargo: any = await save(Cargo, { nombre: 'REPARTIDOR', activo: true });
  const repartidor: any = await save(Funcionario, {
    persona: personaRep, cargo, fechaIngreso: '2026-01-01', activo: true,
  });
  const moneda: any = await save(Moneda, { denominacion: 'GUARANI', simbolo: 'Gs', principal: true, activo: true });
  const formaPago: any = await save(FormasPago, { nombre: 'EFECTIVO', activo: true });

  registerVentasHandlers(ds, () => usuarioActual);
  registerDeliveryHandlers(ds, () => usuarioActual);

  const crearDelivery = async (over: any = {}) => await invokeHandler('delivery-crear', {
    cajaId: caja1.id,
    telefono: '0981123456',
    nombre: 'CLIENTE PRUEBA',
    direccion: 'AVDA SIEMPRE VIVA 742',
    precioDeliveryId: zonaCerca.id,
    ...over,
  });

  /** Agrega un ítem a la venta y devuelve su neto. */
  const agregarItem = async (ventaId: number, precio: number, cantidad = 1) => {
    await save(VentaItem, {
      venta: { id: ventaId }, cantidad, precioVentaUnitario: precio,
      estado: 'ACTIVO', precioAdicionales: 0, descuentoUnitario: 0, montoCubierto: 0,
      precioCostoUnitario: 0,
    });
    return precio * cantidad;
  };

  /** Marca la venta como cobrada, con su Pago y su línea de efectivo. */
  const cobrar = async (ventaId: number, monto: number) => {
    const pago: any = await save(Pago, {});
    await save(PagoDetalle, {
      pago, moneda, formaPago, valor: monto, tipo: 'PAGO', descripcion: 'EFECTIVO', activo: true,
    });
    await ds.getRepository(Venta).update({ id: ventaId } as any, {
      estado: 'CONCLUIDA', pago, fechaCierre: new Date(),
    } as any);
    return pago;
  };

  // ═══════ [A] Alta atómica ═══════
  console.log('\n[A] Alta: Delivery + Venta en una sola transacción');
  {
    const res: any = await crearDelivery();
    ok(!!res?.delivery?.id, 'A: crea el delivery', res?.delivery?.id);
    ok(!!res?.venta?.id, 'A: crea la venta en la misma llamada', res?.venta?.id);
    ok(res.delivery.estado === 'ABIERTO', 'A: nace ABIERTO', res.delivery.estado);
    // El costo del envío queda CONGELADO en la venta (A-1).
    ok(Number(res.venta.costoDelivery) === 5000, 'A: congela el costo del envío en la venta', res.venta.costoDelivery);
    ok(res.delivery.direccion === 'AVDA SIEMPRE VIVA 742', 'A: guarda la dirección en UPPERCASE', res.delivery.direccion);
  }
  {
    // Sin teléfono no hay alta, y sin dirección tampoco (config por defecto).
    let err = '';
    try { await crearDelivery({ telefono: '12' }); } catch (e: any) { err = e.message; }
    ok(/al menos 4 dígitos/.test(err), 'A: rechaza un teléfono corto', err);

    // La dirección ya NO es obligatoria por default (el mostrador toma pedidos
    // por teléfono y la dirección suele llegar después), así que hay que
    // encender el flag para probar que el candado sigue funcionando.
    await ds.getRepository(PdvConfig).update({}, { deliveryRequiereDireccion: true } as any);
    err = '';
    try { await crearDelivery({ direccion: '   ' }); } catch (e: any) { err = e.message; }
    ok(/dirección de entrega es obligatoria/.test(err), 'A: con el flag activo, rechaza sin dirección', err);

    // Y en un RETIRO no aplica: no hay dirección que exigir.
    const retiro: any = await crearDelivery({ direccion: '', modo: 'RETIRO', nombre: 'MARIA' });
    ok(retiro?.delivery?.modo === 'RETIRO', 'A: un retiro se crea sin dirección', retiro?.delivery?.modo);
    ok(!retiro?.delivery?.direccion, 'A: y no guarda dirección');
    ok(Number(retiro?.venta?.costoDelivery ?? 0) === 0, 'A: sin costo de envío', retiro?.venta?.costoDelivery);

    err = '';
    try { await crearDelivery({ direccion: '', modo: 'RETIRO', nombre: '  ' }); } catch (e: any) { err = e.message; }
    ok(/nombre del cliente es obligatorio/i.test(err),
       'A: un retiro sin nombre se rechaza — es lo que identifica la bolsa', err);

    await ds.getRepository(PdvConfig).update({}, { deliveryRequiereDireccion: false } as any);
  }

  // ═══════ [B] Máquina de estados (A-4) ═══════
  console.log('\n[B] Máquina de estados: las transiciones ilegales se rechazan');
  {
    const { delivery }: any = await crearDelivery();

    let err = '';
    try { await invokeHandler('delivery-cambiar-estado', delivery.id, 'ENTREGADO'); } catch (e: any) { err = e.message; }
    ok(/Transición no permitida: ABIERTO → ENTREGADO/.test(err), 'B: no se salta de ABIERTO a ENTREGADO', err);

    err = '';
    try { await invokeHandler('delivery-cambiar-estado', delivery.id, 'VOLANDO'); } catch (e: any) { err = e.message; }
    ok(/Estado de delivery inválido/.test(err), 'B: rechaza un estado inexistente', err);

    err = '';
    try { await invokeHandler('delivery-cambiar-estado', delivery.id, 'CANCELADO'); } catch (e: any) { err = e.message; }
    ok(/usá la acción CANCELAR/.test(err), 'B: cancelar no pasa por cambiar-estado', err);

    // Avance legal, con los timestamps puestos por el backend.
    const listo: any = await invokeHandler('delivery-cambiar-estado', delivery.id, 'PARA_ENTREGA');
    ok(listo.estado === 'PARA_ENTREGA', 'B: ABIERTO → PARA_ENTREGA', listo.estado);
    ok(!!listo.fechaParaEntrega, 'B: estampa fechaParaEntrega');

    // Enviar exige repartidor (config por defecto).
    err = '';
    try { await invokeHandler('delivery-cambiar-estado', delivery.id, 'EN_CAMINO'); } catch (e: any) { err = e.message; }
    ok(/Seleccioná el repartidor/.test(err), 'B: enviar sin repartidor se rechaza', err);

    const enCamino: any = await invokeHandler(
      'delivery-cambiar-estado', delivery.id, 'EN_CAMINO', { funcionarioId: repartidor.id },
    );
    ok(enCamino.estado === 'EN_CAMINO', 'B: PARA_ENTREGA → EN_CAMINO con repartidor', enCamino.estado);
    ok(enCamino.entregadoPorFuncionario?.id === repartidor.id, 'B: asigna el repartidor (B-2)');

    // Retroceder limpia los timestamps que quedan por delante.
    const atras: any = await invokeHandler('delivery-cambiar-estado', delivery.id, 'PARA_ENTREGA');
    ok(!atras.fechaEnCamino, 'B: al retroceder se limpia fechaEnCamino');
  }
  {
    // Un retiro en PARA_ENTREGA NO puede pasar a EN_CAMINO (nadie lo lleva).
    const { delivery: retiro }: any = await crearDelivery({ modo: 'RETIRO', nombre: 'CLIENTE RETIRO' });
    await invokeHandler('delivery-cambiar-estado', retiro.id, 'PARA_ENTREGA');

    let err = '';
    try {
      await invokeHandler('delivery-cambiar-estado', retiro.id, 'EN_CAMINO', { funcionarioId: repartidor.id });
    } catch (e: any) { err = e.message; }
    ok(/Transición no permitida/.test(err), 'B: retiro PARA_ENTREGA → EN_CAMINO se rechaza', err);
    ok(/ENTREGADO.*ABIERTO/.test(err), 'B: el mensaje lista las transiciones válidas', err);
  }
  {
    // Entregar exige la venta cobrada.
    const { delivery, venta }: any = await crearDelivery();
    await agregarItem(venta.id, 20000);
    await invokeHandler('delivery-cambiar-estado', delivery.id, 'EN_CAMINO', { funcionarioId: repartidor.id });

    let err = '';
    try { await invokeHandler('delivery-cambiar-estado', delivery.id, 'ENTREGADO'); } catch (e: any) { err = e.message; }
    ok(/todavía no fue cobrada/.test(err), 'B: no se entrega una venta sin cobrar', err);

    await cobrar(venta.id, 25000);
    const entregado: any = await invokeHandler('delivery-cambiar-estado', delivery.id, 'ENTREGADO');
    ok(entregado.estado === 'ENTREGADO', 'B: con la venta cobrada sí se entrega', entregado.estado);
  }

  // ═══════ [C] El guard de updateDelivery ═══════
  console.log('\n[C] El CRUD genérico ya no puede tocar el estado');
  {
    const { delivery }: any = await crearDelivery();
    let err = '';
    try { await invokeHandler('updateDelivery', delivery.id, { estado: 'ENTREGADO' }); } catch (e: any) { err = e.message; }
    ok(/no puede modificar estado/.test(err), 'C: updateDelivery rechaza el cambio de estado', err);

    err = '';
    try { await invokeHandler('updateDelivery', delivery.id, { fechaEntregado: new Date() }); } catch (e: any) { err = e.message; }
    ok(/no puede modificar fechaEntregado/.test(err), 'C: tampoco los timestamps', err);

    err = '';
    try {
      await invokeHandler('updateDelivery', delivery.id, { precioDelivery: { id: zonaLejos.id } });
    } catch (e: any) { err = e.message; }
    ok(/no puede modificar precioDelivery/.test(err),
      'C: tampoco la zona (cambiarla tiene que resincronizar el costo de la venta)', err);

    err = '';
    try { await invokeHandler('createDelivery', { telefono: '0981000000' }); } catch (e: any) { err = e.message; }
    ok(/createDelivery está deprecado/.test(err),
      'C: createDelivery ya no puede crear un delivery sin venta', err);

    const actual = await ds.getRepository(Delivery).findOneBy({ id: delivery.id } as any);
    ok((actual as any).estado === 'ABIERTO', 'C: el delivery quedó intacto', (actual as any).estado);
  }
  {
    // El nombre se sincroniza en la venta aunque NO cambie la zona.
    const { delivery, venta }: any = await crearDelivery();
    await invokeHandler('delivery-actualizar-datos', delivery.id, {
      telefono: '0981123456', nombre: 'NOMBRE CORREGIDO', direccion: 'CALLE 1',
    });
    const v: any = await ds.getRepository(Venta).findOneBy({ id: venta.id } as any);
    ok(v.nombreCliente === 'NOMBRE CORREGIDO',
      'C: corregir sólo el nombre lo propaga a la venta', v.nombreCliente);
  }

  {
    // Delivery a crédito: el cliente elegido en el delivery es el de la venta y
    // llega al diálogo de cobro (antes la lista lo omitía y el crédito quedaba
    // bloqueado: «Asigne un cliente a la venta»).
    const per: any = await ds.getRepository(Persona).save(ds.getRepository(Persona).create({
      nombre: 'CLIENTE CREDITO DELIVERY', tipoPersona: 'FISICA', activo: true,
    }));
    const cli: any = await ds.getRepository(Cliente).save(ds.getRepository(Cliente).create({
      persona: { id: per.id }, activo: true, credito: true, limite_credito: 500000, saldoActual: 0,
    }));
    const { delivery, venta }: any = await crearDelivery({ cajaId: caja1.id });
    await invokeHandler('delivery-actualizar-datos', delivery.id, {
      telefono: '0981123456', nombre: 'CLIENTE CREDITO DELIVERY', direccion: 'CALLE 1', clienteId: cli.id,
    });
    const vRaw: any = await ds.getRepository(Venta).createQueryBuilder('v')
      .select('v.cliente_id', 'cid').where('v.id = :id', { id: venta.id }).getRawOne();
    ok(Number(vRaw?.cid) === cli.id, 'C: elegir el cliente en el delivery lo asigna a la venta abierta', vRaw);

    const lista: any = await invokeHandler('delivery-listar-pdv', caja1.id, { page: 1, pageSize: 100 });
    const fila = lista.data.find((d: any) => d.id === delivery.id);
    const c = fila?.venta?.cliente;
    ok(c?.id === cli.id && c?.credito === true, 'C: la lista le pasa al cobro el cliente con su crédito', c);
    ok(Number(c?.limite_credito) === 500000 && c?.persona?.nombre === 'CLIENTE CREDITO DELIVERY',
      'C: con límite y nombre, que es lo que lee el diálogo de crédito', c);
    ok(c && !('telefono' in (c.persona || {})) && !('email' in c),
      'C: solo lo que usa el diálogo (sin teléfono ni correo)', c);

    // Venta abierta pero con un cobro parcial: lo cobrado no se mueve a otro cliente.
    const perP: any = await ds.getRepository(Persona).save(ds.getRepository(Persona).create({
      nombre: 'CLIENTE CON COBRO PARCIAL', tipoPersona: 'FISICA', activo: true,
    }));
    const cliP: any = await ds.getRepository(Cliente).save(ds.getRepository(Cliente).create({
      persona: { id: perP.id }, activo: true,
    }));
    const itemP: any = await save(VentaItem, {
      venta: { id: venta.id }, cantidad: 1, precioVentaUnitario: 30000,
      estado: 'ACTIVO', precioAdicionales: 0, descuentoUnitario: 0, montoCubierto: 10000,
      precioCostoUnitario: 0,
    });
    try {
      await invokeHandler('delivery-actualizar-datos', delivery.id, {
        telefono: '0981123456', nombre: 'CLIENTE CREDITO DELIVERY', direccion: 'CALLE 1', clienteId: cliP.id,
      });
    } catch { /* puede rechazar la edición; lo que importa es la venta */ }
    const vRawP: any = await ds.getRepository(Venta).createQueryBuilder('v')
      .select('v.cliente_id', 'cid').where('v.id = :id', { id: venta.id }).getRawOne();
    ok(Number(vRawP?.cid) === cli.id, 'C: con un cobro parcial, el cliente de la venta no cambia', vRawP);
    await ds.getRepository(VentaItem).update(itemP.id, { montoCubierto: 0 } as any);

    // Venta ya concluida: el cliente de la venta no se cambia por acá.
    await ds.getRepository(Venta).update(venta.id, { estado: 'CONCLUIDA' } as any);
    const per2: any = await ds.getRepository(Persona).save(ds.getRepository(Persona).create({
      nombre: 'OTRO CLIENTE', tipoPersona: 'FISICA', activo: true,
    }));
    const cli2: any = await ds.getRepository(Cliente).save(ds.getRepository(Cliente).create({
      persona: { id: per2.id }, activo: true,
    }));
    try {
      await invokeHandler('delivery-actualizar-datos', delivery.id, {
        telefono: '0981123456', nombre: 'CLIENTE CREDITO DELIVERY', direccion: 'CALLE 1', clienteId: cli2.id,
      });
    } catch { /* puede rechazar la edición; lo que importa es la venta */ }
    const vRaw2: any = await ds.getRepository(Venta).createQueryBuilder('v')
      .select('v.cliente_id', 'cid').where('v.id = :id', { id: venta.id }).getRawOne();
    ok(Number(vRaw2?.cid) === cli.id, 'C: con la venta concluida, el cliente de la venta no cambia', vRaw2);
  }

  // ═══════ [D] Costo del envío en el cobro (A-1) ═══════
  console.log('\n[D] El envío entra en lo que hay que cobrar');
  {
    const { delivery, venta }: any = await crearDelivery({ precioDeliveryId: zonaLejos.id });
    await agregarItem(venta.id, 30000, 2); // 60.000 en ítems

    const estado: any = await invokeHandler('getEstadoCobroVenta', venta.id);
    ok(Number(estado.deudaItems) === 60000, 'D: la deuda por ítems es 60.000', estado.deudaItems);
    ok(Number(estado.costoDelivery) === 15000, 'D: el envío de PERIFERIA es 15.000', estado.costoDelivery);
    ok(Number(estado.deudaBruta) === 75000, 'D: la deuda total incluye el envío (antes eran 60.000)', estado.deudaBruta);
    ok(Number(estado.pendienteBruto) === 75000, 'D: y el pendiente también', estado.pendienteBruto);

    // Cambiar de zona resincroniza el costo de la venta (B-7).
    await invokeHandler('delivery-actualizar-datos', delivery.id, {
      telefono: '0981123456', nombre: 'CLIENTE PRUEBA', direccion: 'OTRA CALLE 100',
      precioDeliveryId: zonaCerca.id,
    });
    const estado2: any = await invokeHandler('getEstadoCobroVenta', venta.id);
    ok(Number(estado2.costoDelivery) === 5000, 'D: al cambiar de zona baja a 5.000', estado2.costoDelivery);
    ok(Number(estado2.deudaBruta) === 65000, 'D: y la deuda total lo sigue', estado2.deudaBruta);
  }
  {
    // Con la venta cerrada, la zona no se toca sin anular el cobro.
    const { delivery, venta }: any = await crearDelivery();
    await agregarItem(venta.id, 10000);
    await cobrar(venta.id, 15000);

    let err = '';
    try {
      await invokeHandler('delivery-actualizar-datos', delivery.id, {
        telefono: '0981123456', direccion: 'X 1', precioDeliveryId: zonaLejos.id,
      });
    } catch (e: any) { err = e.message; }
    ok(/no se puede cambiar la zona de entrega/.test(err), 'D: zona bloqueada con la venta cobrada', err);
  }

  // ═══════ [E] Cancelación transaccional (A-2) ═══════
  console.log('\n[E] Cancelar revierte el cobro, el stock y los ítems');
  {
    const { delivery, venta }: any = await crearDelivery();
    await agregarItem(venta.id, 40000);
    const pago: any = await cobrar(venta.id, 45000);
    // Movimiento de stock como el que genera el cobro.
    await save(StockMovimiento, {
      cantidad: 1, tipo: 'SALIDA', referencia: venta.id, tipoReferencia: 'VENTA',
      fecha: new Date(), activo: true,
    });

    // Sin el permiso extra, no se puede cancelar una venta ya cobrada.
    usuarioActual = mozo;
    let err = '';
    try { await invokeHandler('delivery-cancelar', delivery.id, 'cliente se arrepintio'); } catch (e: any) { err = e.message; }
    ok(/VENTAS_DELIVERY_CANCELAR_COBRADO/.test(err), 'E: sin permiso no se revierte un cobro', err);
    usuarioActual = cajero;

    // El motivo es obligatorio (A-3: antes se guardaba "SIN MOTIVO" siempre).
    err = '';
    try { await invokeHandler('delivery-cancelar', delivery.id, '   '); } catch (e: any) { err = e.message; }
    ok(/Indicá el motivo/.test(err), 'E: el motivo es obligatorio', err);

    const res: any = await invokeHandler('delivery-cancelar', delivery.id, 'cliente se arrepintio');
    ok(res.delivery.estado === 'CANCELADO', 'E: el delivery queda CANCELADO', res.delivery.estado);
    ok(res.delivery.motivoCancelacion === 'CLIENTE SE ARREPINTIO', 'E: guarda el motivo real, en UPPERCASE', res.delivery.motivoCancelacion);
    ok(!!res.delivery.fechaCancelacion, 'E: estampa la fecha de cancelación');

    const ventaFinal: any = await ds.getRepository(Venta).findOneBy({ id: venta.id } as any);
    ok(ventaFinal.estado === 'CANCELADA', 'E: la venta queda CANCELADA', ventaFinal.estado);

    const items = await ds.getRepository(VentaItem).find({ where: { venta: { id: venta.id } } as any });
    ok(items.every((i: any) => i.estado === 'CANCELADO'), 'E: los ítems se cancelan', items.map((i: any) => i.estado));

    const detalles = await ds.getRepository(PagoDetalle).find({ where: { pago: { id: pago.id } } as any });
    ok(detalles.every((d: any) => d.activo === false),
      'E: las líneas de pago se dan de baja (antes quedaban activas)', detalles.map((d: any) => d.activo));

    const movs = await ds.getRepository(StockMovimiento).find({
      where: { referencia: venta.id, tipoReferencia: 'VENTA' } as any,
    });
    ok(movs.every((m: any) => m.activo === false), 'E: el stock se revierte', movs.map((m: any) => m.activo));
  }
  {
    // Cancelar es terminal y es idempotente.
    const { delivery }: any = await crearDelivery();
    await invokeHandler('delivery-cancelar', delivery.id, 'prueba');
    const repetido: any = await invokeHandler('delivery-cancelar', delivery.id, 'prueba');
    ok(repetido.estado === 'CANCELADO' || repetido.delivery?.estado === 'CANCELADO',
      'E: cancelar dos veces no rompe (idempotente)');

    let err = '';
    try { await invokeHandler('delivery-cambiar-estado', delivery.id, 'ABIERTO'); } catch (e: any) { err = e.message; }
    ok(/cancelado es definitivo/.test(err), 'E: no se puede reabrir un cancelado (B-5)', err);
  }

  // ═══════ [F] La lista no pierde pendientes de otros turnos (B-4) ═══════
  console.log('\n[F] Lista del PdV');
  {
    // Un pendiente que nació en la caja 2.
    const { delivery: viejo }: any = await crearDelivery({ cajaId: caja2.id, telefono: '0982999888' });
    await invokeHandler('delivery-cambiar-estado', viejo.id, 'EN_CAMINO', { funcionarioId: repartidor.id });

    const lista: any = await invokeHandler('delivery-listar-pdv', caja1.id, { page: 1, pageSize: 100 });
    const encontrado = lista.data.find((d: any) => d.id === viejo.id);
    ok(!!encontrado, 'F: un EN_CAMINO de otra caja sigue visible (antes desaparecía)');
    ok(encontrado?.otraCaja === true, 'F: viene marcado como de otro turno', encontrado?.otraCaja);

    const soloCaja: any = await invokeHandler('delivery-listar-pdv', caja1.id, {
      page: 1, pageSize: 100, incluirOtrasCajas: false,
    });
    ok(!soloCaja.data.some((d: any) => d.id === viejo.id), 'F: con el filtro apagado, no aparece');

    const filtrada: any = await invokeHandler('delivery-listar-pdv', caja1.id, {
      page: 1, pageSize: 100, estado: 'CANCELADO',
    });
    ok(filtrada.data.every((d: any) => d.estado === 'CANCELADO'), 'F: el filtro por estado funciona');

    // ── Filtros nuevos: varios estados, texto, entregador y hora ──
    const A: any = (await crearDelivery({ nombre: 'ZULEMA FILTRO', telefono: '0971555000' })).delivery;
    const B: any = (await crearDelivery({ nombre: 'ARMANDO FILTRO', telefono: '0972666111' })).delivery;
    await invokeHandler('delivery-cambiar-estado', B.id, 'EN_CAMINO', { funcionarioId: repartidor.id });
    const L = async (f: any) => (await invokeHandler('delivery-listar-pdv', caja1.id, { page: 1, pageSize: 100, ...f }) as any);
    const ids = (r: any) => r.data.map((d: any) => d.id);

    const multi = await L({ estados: ['ABIERTO', 'EN_CAMINO'] });
    ok(multi.data.length > 0 && multi.data.every((d: any) => ['ABIERTO', 'EN_CAMINO'].includes(d.estado)), 'F: estados[] filtra por varios');
    ok(ids(multi).includes(A.id) && ids(multi).includes(B.id), 'F: estados[] incluye ambos');
    const soloUno = await L({ estados: ['EN_CAMINO'] });
    ok(ids(soloUno).includes(B.id) && !ids(soloUno).includes(A.id), 'F: estados[] de uno excluye al otro');
    ok(soloUno.total === soloUno.data.length, 'F: el total acompaña al filtro', [soloUno.total, soloUno.data.length]);
    const viejo2 = await L({ estado: 'EN_CAMINO', estados: [] });
    ok(viejo2.data.length > 0 && viejo2.data.every((d: any) => d.estado === 'EN_CAMINO'), 'F: `estado` string sigue funcionando');

    ok(ids(await L({ texto: 'zulema' })).join() === String(A.id), 'F: texto por nombre (sin distinguir mayúsculas)');
    ok(ids(await L({ texto: '0972666' })).join() === String(B.id), 'F: texto por teléfono');
    ok(ids(await L({ texto: `N° ${A.id}` })).includes(A.id), 'F: texto por número de delivery');
    ok((await L({ texto: 'NO-EXISTE-XYZ' })).total === 0, 'F: texto sin coincidencias = vacío');
    ok((await L({ texto: '%' })).total === 0, 'F: el % se trata como literal');
    await ds.getRepository(require('../src/app/database/entities/pedidos-online/pedido-online.entity').PedidoOnline).save({
      numero: 'PO-000040', tipoPedido: 'DELIVERY', estado: 'RECIBIDO', canalOrigen: 'WEB', metodoPago: 'EFECTIVO',
      subtotal: 0, costoEnvio: 0, total: 0, deliveryId: A.id,
    } as any);
    ok(ids(await L({ texto: 'po-000040' })).join() === String(A.id), 'F: texto por número de pedido web (PO-…)');

    const porRep = await L({ entregadorId: repartidor.id });
    ok(ids(porRep).includes(B.id) && !ids(porRep).includes(A.id), 'F: entregadorId filtra por repartidor');

    const ahora = Date.now();
    const rango = await L({ desde: new Date(ahora - 3600e3).toISOString(), hasta: new Date(ahora + 3600e3).toISOString() });
    ok(ids(rango).includes(A.id), 'F: rango de hora que contiene al delivery');
    const fuera = await L({ desde: new Date(ahora + 3600e3).toISOString() });
    ok(!ids(fuera).includes(A.id), 'F: desde en el futuro lo excluye');
    const fuera2 = await L({ hasta: new Date(ahora - 3600e3).toISOString() });
    ok(!ids(fuera2).includes(A.id), 'F: hasta en el pasado lo excluye');
    const combo = await L({ estados: ['ABIERTO'], texto: 'ZULEMA', entregadorId: repartidor.id });
    ok(combo.total === 0, 'F: filtros combinados se acumulan (AND)');
  }

  // ═══════ [G] Repartidores ═══════
  console.log('\n[G] Repartidores');
  {
    const lista: any = await invokeHandler('delivery-listar-repartidores');
    ok(lista.some((r: any) => r.id === repartidor.id), 'G: lista el funcionario activo');
    ok(lista.find((r: any) => r.id === repartidor.id)?.nombre === 'JUAN REPARTIDOR', 'G: con su nombre');

    const egresado: any = await save(Funcionario, {
      persona: await save(Persona, { nombre: 'EX EMPLEADO' }),
      cargo, fechaIngreso: '2026-01-01', fechaEgreso: '2026-06-01', activo: true,
    });
    const lista2: any = await invokeHandler('delivery-listar-repartidores');
    ok(!lista2.some((r: any) => r.id === egresado.id), 'G: excluye a los egresados');
  }

  await cerrarBase();
  console.log(`\n${failed === 0 ? '✅' : '❌'} delivery: ${passed} pasaron, ${failed} fallaron\n`);
  process.exit(failed === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
