/**
 * Catálogo del diseñador: por tipo de documento, sus secciones de fábrica (en
 * el orden en que se imprimen hoy), sus variables y sus listas.
 *
 * Las claves de sección tienen que coincidir con las `marcar(...)` de cada
 * builder en documentos-tickets.handler.ts; `test:ticket-disenos-motor` lo
 * verifica. `obligatoria` = la sección no se puede quitar ni condicionar
 * (contenido legal o de control: montos, leyenda, firmas; auditoría §12.3).
 */
import type { CatalogoTipo, TipoDocumentoTicket, VariableCatalogo } from '../../../src/app/database/entities/sistema/ticket-diseno.model';

const EMPRESA: VariableCatalogo[] = [
  { clave: 'empresa.nombre', etiqueta: 'Empresa: nombre', ejemplo: 'DON FRANCO' },
  { clave: 'empresa.ruc', etiqueta: 'Empresa: RUC', ejemplo: '80000000-1' },
  { clave: 'empresa.direccion', etiqueta: 'Empresa: dirección' },
  { clave: 'empresa.telefono', etiqueta: 'Empresa: teléfono' },
  { clave: 'fechaImpresion', etiqueta: 'Fecha y hora de impresión', formato: 'fechahora' },
];

const ITEM_VENTA = [
  { clave: 'cantidad', etiqueta: 'Cantidad', formato: 'cantidad' as const },
  { clave: 'nombre', etiqueta: 'Producto' },
  { clave: 'detalle', etiqueta: 'Detalle (variación, sabores)' },
  { clave: 'precioUnitario', etiqueta: 'Precio unitario', formato: 'monto' as const },
  { clave: 'total', etiqueta: 'Total de la línea', formato: 'monto' as const },
  { clave: 'adicionales', etiqueta: 'Adicionales (lista)' },
  { clave: 'observacion', etiqueta: 'Observación' },
];

const VENTA_VARS: VariableCatalogo[] = [
  ...EMPRESA,
  { clave: 'venta.id', etiqueta: 'N° de venta', ejemplo: '1234' },
  { clave: 'venta.fecha', etiqueta: 'Fecha de la venta', formato: 'fechahora' },
  { clave: 'venta.mesa', etiqueta: 'Mesa' },
  { clave: 'venta.comanda', etiqueta: 'Comanda' },
  { clave: 'venta.cliente', etiqueta: 'Cliente' },
  { clave: 'venta.ruc', etiqueta: 'RUC / documento del cliente' },
  { clave: 'venta.subtotal', etiqueta: 'Subtotal', formato: 'monto' },
  { clave: 'venta.descuento', etiqueta: 'Descuento', formato: 'monto' },
  { clave: 'venta.envio', etiqueta: 'Costo de envío', formato: 'monto' },
  { clave: 'venta.total', etiqueta: 'Total', formato: 'monto' },
  { clave: 'venta.pagado', etiqueta: 'Pagado', formato: 'monto' },
  { clave: 'venta.saldo', etiqueta: 'Saldo', formato: 'monto' },
  { clave: 'venta.esDelivery', etiqueta: '¿Es delivery? (para condiciones)' },
  { clave: 'cajero', etiqueta: 'Cajero' },
];

const RECIBO_VARS = (extra: VariableCatalogo[]): VariableCatalogo[] => [
  ...EMPRESA,
  { clave: 'recibo.titulo', etiqueta: 'Título' },
  { clave: 'recibo.numero', etiqueta: 'Número' },
  { clave: 'recibo.contraparte', etiqueta: 'Persona / contraparte' },
  { clave: 'recibo.monto', etiqueta: 'Monto', formato: 'monto' },
  { clave: 'recibo.formaPago', etiqueta: 'Forma de pago' },
  ...extra,
];

const SECCIONES_RECIBO = [
  { clave: 'encabezado', etiqueta: 'Encabezado de la empresa' },
  { clave: 'titulo', etiqueta: 'Título y fecha' },
  { clave: 'datos', etiqueta: 'Datos y monto', obligatoria: true },
  { clave: 'firma', etiqueta: 'Firma', obligatoria: true },
];

export const CATALOGO: Record<TipoDocumentoTicket, CatalogoTipo> = {
  COMANDA: {
    tipo: 'COMANDA', etiqueta: 'Comanda de cocina',
    secciones: [
      { clave: 'titulo', etiqueta: 'Título, sector y hora' },
      { clave: 'ubicacion', etiqueta: 'Mesa / comanda / delivery' },
      { clave: 'numero', etiqueta: 'N° de ticket' },
      { clave: 'items', etiqueta: 'Ítems a preparar' },
      { clave: 'cierre', etiqueta: 'Línea final' },
    ],
    variables: [
      { clave: 'fechaImpresion', etiqueta: 'Fecha y hora', formato: 'fechahora' },
      { clave: 'sector', etiqueta: 'Sector', ejemplo: 'COCINA' },
      { clave: 'venta.id', etiqueta: 'N° de venta' },
      { clave: 'venta.mesa', etiqueta: 'Mesa' },
      { clave: 'venta.comanda', etiqueta: 'Comanda' },
      { clave: 'venta.referencia', etiqueta: 'Referencia (MESA 4 / PARA LLEVAR)' },
      { clave: 'venta.esDelivery', etiqueta: '¿Es delivery?' },
    ],
    listas: [{
      clave: 'items', etiqueta: 'Ítems',
      campos: [
        { clave: 'cantidad', etiqueta: 'Cantidad', formato: 'cantidad' },
        { clave: 'nombre', etiqueta: 'Producto' },
        { clave: 'sabores', etiqueta: 'Sabores (lista)' },
        { clave: 'sin', etiqueta: 'Sin ingredientes (lista)' },
        { clave: 'cambios', etiqueta: 'Cambios (lista)' },
        { clave: 'adicionales', etiqueta: 'Adicionales (lista)' },
        { clave: 'observaciones', etiqueta: 'Observaciones (lista)' },
      ],
    }],
  },
  VENTA: {
    tipo: 'VENTA', etiqueta: 'Ticket de venta',
    secciones: [
      { clave: 'encabezado', etiqueta: 'Encabezado de la empresa' },
      { clave: 'titulo', etiqueta: 'Ubicación, título, N° y fecha' },
      { clave: 'cliente', etiqueta: 'Cliente' },
      { clave: 'items', etiqueta: 'Ítems' },
      { clave: 'totales', etiqueta: 'Totales', obligatoria: true },
      { clave: 'pagos', etiqueta: 'Monedas y pagos' },
      { clave: 'pie', etiqueta: 'Pie (gracias, no fiscal)' },
    ],
    variables: VENTA_VARS,
    listas: [
      { clave: 'items', etiqueta: 'Ítems', campos: ITEM_VENTA },
      { clave: 'pagos', etiqueta: 'Pagos', campos: [
        { clave: 'formaPago', etiqueta: 'Forma de pago' }, { clave: 'moneda', etiqueta: 'Moneda' },
        { clave: 'monto', etiqueta: 'Monto', formato: 'monto' },
      ] },
    ],
  },
  PRECUENTA: null as any, // se completa abajo (mismo armado que VENTA)
  DELIVERY: {
    tipo: 'DELIVERY', etiqueta: 'Ticket de delivery',
    secciones: [
      { clave: 'encabezado', etiqueta: 'Encabezado' },
      { clave: 'cliente', etiqueta: 'Cliente, teléfono y dirección' },
      { clave: 'items', etiqueta: 'Ítems' },
      { clave: 'totales', etiqueta: 'Totales y cobro', obligatoria: true },
      { clave: 'pie', etiqueta: 'Pie' },
    ],
    variables: [
      ...VENTA_VARS,
      { clave: 'delivery.telefono', etiqueta: 'Teléfono' },
      { clave: 'delivery.direccion', etiqueta: 'Dirección' },
      { clave: 'delivery.referencia', etiqueta: 'Referencia de la dirección' },
      { clave: 'delivery.zona', etiqueta: 'Zona' },
      { clave: 'delivery.repartidor', etiqueta: 'Repartidor' },
      { clave: 'delivery.cobrar', etiqueta: 'A cobrar', formato: 'monto' },
      { clave: 'delivery.vuelto', etiqueta: 'Vuelto para', formato: 'monto' },
      { clave: 'delivery.mapaUrl', etiqueta: 'Enlace del mapa (para QR)' },
    ],
    listas: [{ clave: 'items', etiqueta: 'Ítems', campos: ITEM_VENTA }],
  },
  FICHA: {
    tipo: 'FICHA', etiqueta: 'Ficha de cantina',
    secciones: [
      { clave: 'evento', etiqueta: 'Nombre del evento' },
      { clave: 'producto', etiqueta: 'Producto y cantidad' },
      { clave: 'datos', etiqueta: 'N° de ficha, venta, caja y código', obligatoria: true },
    ],
    variables: [
      { clave: 'fechaImpresion', etiqueta: 'Fecha y hora', formato: 'fechahora' },
      { clave: 'ficha.evento', etiqueta: 'Evento' },
      { clave: 'ficha.numero', etiqueta: 'N° de ficha' },
      { clave: 'ficha.total', etiqueta: 'Total de fichas' },
      { clave: 'ficha.producto', etiqueta: 'Producto' },
      { clave: 'ficha.cantidad', etiqueta: 'Cantidad', formato: 'cantidad' },
      { clave: 'ficha.monto', etiqueta: 'Monto', formato: 'monto' },
      { clave: 'ficha.codigo', etiqueta: 'Código' },
      { clave: 'venta.id', etiqueta: 'N° de venta' },
      { clave: 'caja.id', etiqueta: 'N° de caja' },
    ],
    listas: [],
  },
  CIERRE_CAJA: {
    tipo: 'CIERRE_CAJA', etiqueta: 'Cierre de caja',
    secciones: [
      { clave: 'encabezado', etiqueta: 'Encabezado y datos de la caja' },
      { clave: 'ventas', etiqueta: 'Ventas por forma de pago', obligatoria: true },
      { clave: 'ajustes', etiqueta: 'Descuentos / aumentos' },
      { clave: 'gastos', etiqueta: 'Gastos', obligatoria: true },
      { clave: 'egresos', etiqueta: 'Egresos (vales / compras)', obligatoria: true },
      { clave: 'delivery', etiqueta: 'Delivery' },
      { clave: 'retiros', etiqueta: 'Retiros', obligatoria: true },
      { clave: 'arqueo', etiqueta: 'Arqueo de caja', obligatoria: true },
      { clave: 'firma', etiqueta: 'Firmas', obligatoria: true },
    ],
    variables: [
      ...EMPRESA,
      { clave: 'caja.id', etiqueta: 'N° de caja' },
      { clave: 'caja.apertura', etiqueta: 'Apertura', formato: 'fechahora' },
      { clave: 'caja.cierre', etiqueta: 'Cierre', formato: 'fechahora' },
      { clave: 'caja.duracion', etiqueta: 'Duración del turno' },
      { clave: 'caja.responsable', etiqueta: 'Responsable' },
      { clave: 'caja.dispositivo', etiqueta: 'Punto de venta' },
      { clave: 'caja.cantidadVentas', etiqueta: 'Cantidad de ventas' },
    ],
    listas: [],
  },
  CONTEO_CAJA: {
    tipo: 'CONTEO_CAJA', etiqueta: 'Acta de conteo de caja',
    secciones: SECCIONES_RECIBO,
    variables: [
      ...EMPRESA,
      { clave: 'conteo.id', etiqueta: 'N° de conteo' },
      { clave: 'conteo.caja', etiqueta: 'Caja' },
      { clave: 'conteo.total', etiqueta: 'Total contado', formato: 'monto' },
      { clave: 'conteo.diferencia', etiqueta: 'Diferencia', formato: 'monto' },
      { clave: 'conteo.responsable', etiqueta: 'Responsable' },
    ],
    listas: [],
  },
  RETIRO_CAJA: { tipo: 'RETIRO_CAJA', etiqueta: 'Retiro de caja', secciones: SECCIONES_RECIBO, variables: RECIBO_VARS([]), listas: [] },
  VALE: { tipo: 'VALE', etiqueta: 'Vale / adelanto', secciones: SECCIONES_RECIBO, variables: RECIBO_VARS([]), listas: [] },
  PAGARE_CPC: {
    tipo: 'PAGARE_CPC', etiqueta: 'Pagaré (venta a crédito)',
    secciones: [
      { clave: 'encabezado', etiqueta: 'Encabezado de la empresa' },
      { clave: 'titulo', etiqueta: 'Título, N° y fecha' },
      { clave: 'datos', etiqueta: 'Cliente y montos', obligatoria: true },
      { clave: 'cuotas', etiqueta: 'Detalle de cuotas', obligatoria: true },
      { clave: 'leyenda', etiqueta: 'Leyenda del pagaré', obligatoria: true },
      { clave: 'firma', etiqueta: 'Firma del cliente', obligatoria: true },
    ],
    variables: [
      ...EMPRESA,
      { clave: 'cpc.id', etiqueta: 'N° de cuenta' },
      { clave: 'cpc.cliente', etiqueta: 'Cliente' },
      { clave: 'cpc.documento', etiqueta: 'Documento' },
      { clave: 'cpc.montoTotal', etiqueta: 'Monto total', formato: 'monto' },
      { clave: 'cpc.moneda', etiqueta: 'Moneda' },
      { clave: 'cpc.cantidadCuotas', etiqueta: 'Cantidad de cuotas' },
      { clave: 'cpc.fechaInicio', etiqueta: 'Fecha de inicio', formato: 'fecha' },
    ],
    listas: [{ clave: 'cuotas', etiqueta: 'Cuotas', campos: [
      { clave: 'numero', etiqueta: 'N°' }, { clave: 'vencimiento', etiqueta: 'Vencimiento', formato: 'fecha' },
      { clave: 'monto', etiqueta: 'Monto', formato: 'monto' },
    ] }],
  },
  RECIBO_COBRO_CUOTA: {
    tipo: 'RECIBO_COBRO_CUOTA', etiqueta: 'Recibo de cobro de cuota',
    secciones: SECCIONES_RECIBO,
    variables: RECIBO_VARS([
      { clave: 'cuota.numero', etiqueta: 'N° de cuota' },
      { clave: 'cuota.vencimiento', etiqueta: 'Vencimiento', formato: 'fecha' },
    ]),
    listas: [],
  },
  RECIBO_PAGO_CUOTA: { tipo: 'RECIBO_PAGO_CUOTA', etiqueta: 'Recibo de pago de cuota', secciones: SECCIONES_RECIBO, variables: RECIBO_VARS([]), listas: [] },
  ACREDITACION_POS: { tipo: 'ACREDITACION_POS', etiqueta: 'Acreditación POS', secciones: SECCIONES_RECIBO, variables: RECIBO_VARS([]), listas: [] },
  PEDIDO_TOTEM: {
    tipo: 'PEDIDO_TOTEM', etiqueta: 'Ticket del tótem (turno)',
    secciones: [
      { clave: 'turno', etiqueta: 'Turno, nombre y consumo' },
      { clave: 'items', etiqueta: 'Productos' },
      { clave: 'total', etiqueta: 'Total y datos de factura', obligatoria: true },
      { clave: 'pie', etiqueta: 'Instrucciones y validez' },
    ],
    variables: [
      ...EMPRESA,
      { clave: 'totem.turno', etiqueta: 'N° de turno', ejemplo: '12' },
      { clave: 'totem.nombre', etiqueta: 'Nombre del cliente', ejemplo: 'ANA' },
      { clave: 'totem.consumo', etiqueta: 'Comer acá / para llevar', ejemplo: 'COMER ACA' },
      { clave: 'totem.total', etiqueta: 'Total', formato: 'monto' },
      { clave: 'totem.ruc', etiqueta: 'RUC para la factura' },
      { clave: 'totem.razonSocial', etiqueta: 'Razón social' },
      { clave: 'totem.validezMinutos', etiqueta: 'Validez (minutos)', ejemplo: '30' },
      { clave: 'totem.fecha', etiqueta: 'Fecha del pedido', formato: 'fechahora' },
      { clave: 'totem.puesto', etiqueta: 'Nombre del tótem' },
    ],
    listas: [{ clave: 'items', etiqueta: 'Productos', campos: [
      { clave: 'cantidad', etiqueta: 'Cantidad', formato: 'cantidad' }, { clave: 'nombre', etiqueta: 'Producto' },
      { clave: 'total', etiqueta: 'Total', formato: 'monto' },
    ] }],
  },
};

CATALOGO.PRECUENTA = { ...CATALOGO.VENTA, tipo: 'PRECUENTA', etiqueta: 'Pre-cuenta' };

export function catalogoDe(tipo: TipoDocumentoTicket): CatalogoTipo {
  const c = CATALOGO[tipo];
  if (!c) throw new Error(`Tipo de ticket desconocido: ${tipo}`);
  return c;
}

export function catalogoCompleto(): CatalogoTipo[] {
  return Object.values(CATALOGO);
}
