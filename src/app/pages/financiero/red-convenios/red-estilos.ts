/** Estilos comunes de las pestañas de la red de convenios (mismo criterio que red-deudas). */
export const RED_ESTILOS = `
  .filtro { width: 260px; margin-left: 12px; font-size: 13px; }
  .fila { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
  .ancho { min-width: 320px; flex: 1; }
  .corto { width: 120px; }
  .motivo { width: 100%; }
  .chip { display: inline-flex; padding: 2px 8px; border-radius: 12px; background: rgba(127,127,127,.2); font-size: 12px; }
  .chip.ok { background: rgba(76,175,80,.25); }
  .chip.mal { background: rgba(239,83,80,.3); }
  .error, .err { color: #ef5350; font-size: 12px; }
  .tabla { width: 100%; border-collapse: collapse; }
  .tabla th, .tabla td { padding: 6px 8px; border-bottom: 1px solid rgba(127,127,127,.25); text-align: left; vertical-align: top; }
  .num { text-align: right; white-space: nowrap; }
  .acciones { white-space: nowrap; }
  .vacio { opacity: .6; text-align: center; }
`;

/** Monto en texto exacto con separador de miles (sin pasar por float). */
export function formatoRed(monto: string | null | undefined, iso?: string | null) {
  if (monto == null) return '';
  const s = String(monto);
  const neg = s.startsWith('-');
  const [ent, dec] = s.replace('-', '').split('.');
  return (neg ? '-' : '') + ent.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (dec && iso !== 'PYG' ? ',' + dec : '');
}
