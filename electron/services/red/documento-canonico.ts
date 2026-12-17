/**
 * Forma canónica de un documento para cruzar personas entre empresas (#381 G3). Espejo exacto de
 * `DocumentoCanonico.java` de FRC Comercial (#746):
 * - CI: solo dígitos, sin ceros a la izquierda ("1.234.567" → "1234567").
 * - RUC: dígitos del número + "-" + DV ("80012345 - 6" → "80012345-6"). Sin DV no es un RUC válido.
 * - OTRO: sin espacios ni puntos, en mayúsculas.
 * Lanza Error si el documento es inválido.
 */
export function documentoCanonico(tipoDoc: string | null | undefined, documento: string | null | undefined): string {
  if (documento == null || documento.trim() === '') throw new Error('Documento vacío');
  const tipo = (tipoDoc ?? '').trim().toUpperCase();
  switch (tipo) {
    case 'CI': {
      const limpio = documento.replace(/[\s.]/g, '');
      if (!/^\d+$/.test(limpio)) throw new Error(`CI inválida: ${documento}`);
      return limpio.replace(/^0+(?=.)/, '');
    }
    case 'RUC': {
      const partes = documento.trim().split(/\s*-\s*/);
      if (partes.length !== 2) throw new Error(`RUC sin DV: ${documento}`);
      const num = partes[0].replace(/[\s.]/g, '');
      const dv = partes[1].trim();
      if (!/^\d+$/.test(num) || !/^\d$/.test(dv)) throw new Error(`RUC inválido: ${documento}`);
      return num.replace(/^0+(?=.)/, '') + '-' + dv;
    }
    case 'OTRO':
      return documento.replace(/[\s.]/g, '').toUpperCase();
    default:
      throw new Error(`Tipo de documento desconocido: ${tipoDoc}`);
  }
}

/** Igual que `ConvenioFuncionarioReceptor.esRelleno`: documentos que no identifican a nadie. */
export function esDocumentoRelleno(canonico: string | null | undefined): boolean {
  if (canonico == null) return true;
  const d = canonico.replace(/-/g, '');
  if (d.length < 5) return true;
  if (new Set(d.split('')).size === 1) return true;
  return d.startsWith('123123') || ['12345', '123456', '1234567', '12345678'].includes(d);
}

/** Documento canónico o null si es inválido (para comparar contra lo que ya hay en la base). */
export function canonicoONull(tipoDoc: string | null | undefined, documento: string | null | undefined): string | null {
  try { return documentoCanonico(tipoDoc, documento); } catch { return null; }
}
