/**
 * Marcas de sección sobre el array de líneas de fábrica.
 *
 * Los builders siguen armando `lines` como siempre; solo anotan dónde empieza
 * cada tramo (`marcar('items', lines)`). Al final `cortar(lines)` devuelve los
 * tramos sin copiar ni tocar ninguna línea: concatenados en orden dan el
 * mismo array de fábrica (lo verifica `test:ticket-disenos-motor`).
 */
import type { TicketLine } from '../ticket.utils';
import type { SeccionesTicket } from './render-escpos';

export class MarcasSecciones {
  private marcas: { clave: string; desde: number }[] = [];

  marcar(clave: string, lines: TicketLine[]): this {
    this.marcas.push({ clave, desde: lines.length });
    return this;
  }

  /** Tramos por clave. Lo anterior a la primera marca va a la primera sección. */
  cortar(lines: TicketLine[]): SeccionesTicket {
    const out: SeccionesTicket = {};
    if (!this.marcas.length) return out;
    for (let i = 0; i < this.marcas.length; i++) {
      const desde = i === 0 ? 0 : this.marcas[i].desde;
      const hasta = i + 1 < this.marcas.length ? this.marcas[i + 1].desde : lines.length;
      const tramo = lines.slice(desde, Math.max(desde, hasta));
      // Una clave marcada dos veces (secciones intercaladas) junta sus tramos.
      out[this.marcas[i].clave] = (out[this.marcas[i].clave] || []).concat(tramo);
    }
    return out;
  }

  /** Orden de las claves, sin repetir (para el diseño base). */
  orden(): string[] {
    return Array.from(new Set(this.marcas.map(m => m.clave)));
  }
}
