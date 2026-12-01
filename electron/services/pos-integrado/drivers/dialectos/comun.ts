/**
 * Códigos de emisor que comparten las redes paraguayas (Bepsa/Dinelco y Bancard usan la misma
 * familia de códigos de dos letras). Sólo se clasifican los que están documentados; un código
 * desconocido devuelve `undefined` y manda lo que eligió el cajero.
 */
import { MedioPosDetectado } from '../../tipos';

const DEBITO = new Set(['MD', 'VD', 'TD', 'DD']);
const CREDITO = new Set(['VC', 'MC', 'CB', 'CP', 'DS', 'VS', 'TC', 'DC']);
const QR = new Set(['QD', 'QC', 'PX', 'ARG']);
const OTRO = new Set(['BP', 'BC', 'SP', 'PT', 'RP', 'AD']);

const MARCAS: Record<string, string> = {
  VC: 'VISA', VD: 'VISA', VS: 'VISA', MC: 'MASTERCARD', MD: 'MASTERCARD', CB: 'CABAL', CP: 'PANAL',
  DS: 'DINERS', DC: 'DINELCO', DD: 'DINELCO', BP: 'BILLETERA PERSONAL', BC: 'BILLETERA CLARO', SP: 'SPI',
  PX: 'PIX', QD: 'QR', QC: 'QR', ARG: 'QR ARGENTINA', PT: 'PUNTOS',
};

export function medioPorEmisor(issuerId?: string, tipoPago?: string): MedioPosDetectado | undefined {
  // paymentTypeId de las respuestas QR: 01 crédito, 02 débito, 03 otros.
  if (tipoPago === '01' || tipoPago === '1') return 'CREDITO';
  if (tipoPago === '02' || tipoPago === '2') return 'DEBITO';
  const i = (issuerId || '').toUpperCase();
  if (DEBITO.has(i)) return 'DEBITO';
  if (CREDITO.has(i)) return 'CREDITO';
  if (QR.has(i)) return 'QR';
  if (OTRO.has(i)) return 'OTRO';
  return undefined;
}

export function marcaPorEmisor(issuerId?: string, nombreTarjeta?: string): string | undefined {
  // "VISA - PREPAGA - BANCO CONTINENTAL" → VISA
  const primera = nombreTarjeta?.split(' - ')[0]?.trim();
  if (primera) return primera;
  return issuerId ? MARCAS[issuerId.toUpperCase()] : undefined;
}

export const esMensajeOcupado = (m: string) => /transacci[oó]n en proceso|ocupad/i.test(m || '');
