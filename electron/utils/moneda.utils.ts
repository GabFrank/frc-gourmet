/**
 * Conversión de montos a la moneda principal (PYG) en el backend.
 *
 * Modelo: `MonedaCambio` guarda la cotización local (`compraLocal`) para
 * convertir de `monedaOrigen` a `monedaDestino`. Para llevar un monto de una
 * divisa a la principal se MULTIPLICA por `compraLocal` (misma convención que
 * el helper frontend `conversion-moneda.ts` y los dashboards existentes).
 *
 * No existía un helper reutilizable en electron: cada dominio lo hacía inline.
 * Este centraliza la lógica para RRHH y cualquier otro handler.
 */
import { DataSource } from 'typeorm';
import { Moneda } from '../../src/app/database/entities/financiero/moneda.entity';
import { MonedaCambio } from '../../src/app/database/entities/financiero/moneda-cambio.entity';

export interface ConversionResult {
  /** Monto en la moneda principal, o null si no hay cotización para convertir. */
  montoPrincipal: number | null;
  /** Tasa usada (1 si ya era principal), o null si faltaba cotización. */
  tasa: number | null;
  esPrincipal: boolean;
}

export async function getMonedaPrincipal(dataSource: DataSource): Promise<Moneda | null> {
  return dataSource.getRepository(Moneda).findOne({ where: { principal: true } as any });
}

/**
 * Tasa (`compraLocal`) para convertir de `origenId` a `destinoId`. 1 si son la
 * misma moneda; null si no hay cotización activa registrada.
 *
 * **Busca el par en las dos direcciones.** `compraLocal` significa siempre
 * "cuántas unidades de la moneda local vale 1 unidad de la otra" — no depende de
 * cómo quedó cargada la fila. Y las filas existen en ambos sentidos: el ABM abre
 * los cambios desde una moneda y esa queda como `monedaOrigen`, así que según
 * desde dónde la cargue el operador el par sale (GS→USD) o (USD→GS).
 *
 * Antes se buscaba una sola dirección: si la fila estaba al revés, esto devolvía
 * null y los callers reportaban "sin cotización" con la cotización cargada. El
 * ticket (`documentos-tickets.handler`) y el PWA mobile ya buscaban en ambas.
 */
export async function getCotizacionCompraLocal(
  dataSource: DataSource,
  origenId: number,
  destinoId: number,
): Promise<number | null> {
  if (origenId === destinoId) return 1;
  const repo = dataSource.getRepository(MonedaCambio);
  const cambio =
    (await repo.findOne({
      where: { monedaOrigen: { id: origenId } as any, monedaDestino: { id: destinoId } as any, activo: true },
      order: { createdAt: 'DESC' as any },
    })) ||
    (await repo.findOne({
      where: { monedaOrigen: { id: destinoId } as any, monedaDestino: { id: origenId } as any, activo: true },
      order: { createdAt: 'DESC' as any },
    }));
  const tasa = cambio ? Number(cambio.compraLocal) : 0;
  return tasa > 0 ? tasa : null;
}

/**
 * Convierte `monto` (en la moneda `monedaId`) a la moneda principal. Si la
 * moneda ya es la principal, devuelve el monto. Si falta cotización, devuelve
 * `montoPrincipal: null` para que el caller decida (no inventa un valor).
 */
export async function convertirAPrincipal(
  dataSource: DataSource,
  monto: number,
  monedaId: number | null | undefined,
  principal?: Moneda | null,
): Promise<ConversionResult> {
  const principalMoneda = principal ?? (await getMonedaPrincipal(dataSource));
  const m = Number(monto) || 0;
  if (!principalMoneda || !monedaId || monedaId === principalMoneda.id) {
    return { montoPrincipal: m, tasa: 1, esPrincipal: true };
  }
  const tasa = await getCotizacionCompraLocal(dataSource, monedaId, principalMoneda.id);
  if (tasa == null) return { montoPrincipal: null, tasa: null, esPrincipal: false };
  return { montoPrincipal: +(m * tasa).toFixed(2), tasa, esPrincipal: false };
}

/**
 * Igual que `getCotizacionCompraLocal`, pero si no existe la fila directa
 * `origen -> destino` prueba con la inversa y devuelve `1 / tasa`.
 *
 * Por qué hace falta: el diálogo de cotizaciones preselecciona la moneda
 * principal como destino, así que en la práctica sólo se cargan filas
 * `extranjera -> PYG`. Convertir una línea en USD para pagar una deuda en PYG
 * funciona; convertir una línea en PYG para pagar una deuda en USD fallaba con
 * "falta la cotización", aunque el dato estuviera cargado del otro lado.
 *
 * Se deja aparte de `getCotizacionCompraLocal` a propósito: sus consumidores
 * actuales (RRHH, dashboards) esperan que la ausencia de cotización sea un
 * `null` y no un valor derivado.
 */
export async function getCotizacionBidireccional(
  dataSource: DataSource,
  origenId: number,
  destinoId: number,
): Promise<{ tasa: number; invertida: boolean } | null> {
  if (origenId === destinoId) return { tasa: 1, invertida: false };
  // `compraLocal` es SIEMPRE "unidades de la moneda principal por 1 unidad de
  // la otra", sin importar en qué dirección esté guardada la fila (la UI guarda
  // extranjera → principal; código viejo, principal → extranjera), y
  // `getCotizacionCompraLocal` ya busca en las dos direcciones. La versión
  // anterior trataba ese valor como "tasa origen → destino": Gs → USD
  // multiplicaba por 7.500 en vez de dividir, y una deuda de 20 USD pagada
  // con 150.000 Gs "sumaba" 1.125.000.000 (#332).
  const principal = await getMonedaPrincipal(dataSource);
  const principalId = (principal as any)?.id ?? null;

  // extranjera → principal: multiplicar.
  if (destinoId === principalId) {
    const t = await getCotizacionCompraLocal(dataSource, origenId, destinoId);
    return t != null ? { tasa: t, invertida: false } : null;
  }
  // principal → extranjera: dividir.
  if (origenId === principalId) {
    const t = await getCotizacionCompraLocal(dataSource, destinoId, origenId);
    return t != null && t > 0 ? { tasa: 1 / t, invertida: true } : null;
  }
  // Dos extranjeras (USD → BRL): cruzar por la principal.
  const tOrigen = principalId != null ? await getCotizacionCompraLocal(dataSource, origenId, principalId) : null;
  const tDestino = principalId != null ? await getCotizacionCompraLocal(dataSource, destinoId, principalId) : null;
  if (tOrigen != null && tDestino != null && tDestino > 0) return { tasa: tOrigen / tDestino, invertida: false };
  return null;
}

function formatearMonto(monto: number, decimales: number): string {
  return Number(monto).toLocaleString('es-PY', { minimumFractionDigits: decimales, maximumFractionDigits: decimales });
}

export interface ConversionValeLiquidacion {
  /** Monto a descontar, en la moneda de la liquidación. */
  monto: number;
  /** Tasa usada (1 si el vale ya está en la moneda de la liquidación). */
  tasa: number;
  /** Moneda original y cotización, para dejar a la vista en el ítem; undefined si no hubo conversión. */
  observacion?: string;
}

/**
 * Convierte el monto de un vale/adelanto a la moneda de pago de una
 * liquidación (PLAN-vales-moneda-liquidacion). Antes se descontaba
 * `Number(vale.monto)` tal cual: un vale de R$ 1.600 salía como ₲ 1.600.
 *
 * Usa la cotización vigente de Monedas → Cotizaciones (`compraLocal`, la misma
 * que los pagos mixtos de CPP). No usa `vale.cotizacion`: esa es la conversión
 * del débito a la cuenta bancaria, no a la moneda de pago.
 * Sin cotización tira error: es mejor no generar que descontar mal.
 */
export async function convertirMontoValeALiquidacion(
  dataSource: DataSource,
  vale: { id: number; monto: number | string; moneda?: Moneda | null },
  monedaDestino: Moneda,
): Promise<ConversionValeLiquidacion> {
  const montoOriginal = Number(vale.monto);
  const decimalesDestino = Number(monedaDestino.decimales ?? 0);
  const origen = vale.moneda;
  if (!origen || origen.id === monedaDestino.id) {
    return { monto: +montoOriginal.toFixed(2), tasa: 1 };
  }
  const cot = await getCotizacionBidireccional(dataSource, origen.id, monedaDestino.id);
  if (!cot || !(cot.tasa > 0)) {
    throw new Error(
      `Falta la cotización ${origen.simbolo || origen.denominacion} → ${monedaDestino.simbolo || monedaDestino.denominacion} ` +
      `para descontar el vale #${vale.id}. Cargala en Monedas → Cotizaciones y volvé a generar la liquidación.`,
    );
  }
  const monto = +(montoOriginal * cot.tasa).toFixed(decimalesDestino);
  const tasaTexto = cot.invertida
    ? `÷ ${formatearMonto(1 / cot.tasa, 2)}`
    : `× ${formatearMonto(cot.tasa, cot.tasa % 1 === 0 ? 0 : 4)}`;
  const observacion =
    `${origen.simbolo || origen.denominacion} ${formatearMonto(montoOriginal, Number(origen.decimales ?? 2))} ${tasaTexto} = ` +
    `${monedaDestino.simbolo || monedaDestino.denominacion} ${formatearMonto(monto, decimalesDestino)} (cotización compra local vigente al generar)`;
  return { monto, tasa: cot.tasa, observacion };
}
