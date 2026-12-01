/**
 * Lista blanca de los campos de `MaquinaPos` que acepta el ABM. Antes `create/update-maquina-pos`
 * hacían `{...data}`: con las columnas de integración eso dejaba escribir `host` o `integracion`
 * desde /api/rpc salteando la validación (SSRF). En update, un campo ausente NO se toca (un
 * cliente viejo que edita el nombre no borra la integración).
 */
import { DataSource, Not } from 'typeorm';
import { MaquinaPos } from '../../../src/app/database/entities/financiero/maquina-pos.entity';
import { driverPorId } from './drivers';
import { motivoHostInvalido } from './validar-host';

export class ErrorMaquinaPos extends Error {
  constructor(public codigo: string, mensaje: string) { super(`${codigo}: ${mensaje}`); this.name = 'ErrorMaquinaPos'; }
}

const tiene = (o: any, k: string) => o != null && Object.prototype.hasOwnProperty.call(o, k);
const textoONull = (v: any) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
const idDe = (v: any): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(typeof v === 'object' ? v.id : v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Normaliza y valida. `existente` = la máquina actual (update) o null (create). */
export async function normalizarMaquinaPosInput(ds: DataSource, data: any, existente: MaquinaPos | null): Promise<Partial<MaquinaPos>> {
  const d = data ?? {};
  const out: any = {};

  if (tiene(d, 'nombre')) out.nombre = String(d.nombre ?? '').trim().toUpperCase();
  if (!existente && !out.nombre) throw new ErrorMaquinaPos('MAQUINA_POS_NOMBRE', 'Falta el nombre');
  if (tiene(d, 'cuentaBancaria') || tiene(d, 'cuentaBancariaId')) {
    const id = idDe(d.cuentaBancaria ?? d.cuentaBancariaId);
    if (id) out.cuentaBancaria = { id };
  }
  if (tiene(d, 'proveedor')) out.proveedor = textoONull(d.proveedor)?.toUpperCase() ?? null;
  if (tiene(d, 'porcentajeComision')) out.porcentajeComision = Number(d.porcentajeComision) || 0;
  if (tiene(d, 'minutosAcreditacion')) out.minutosAcreditacion = Math.max(0, Math.round(Number(d.minutosAcreditacion) || 0));
  if (tiene(d, 'autoAcreditar')) out.autoAcreditar = !!d.autoAcreditar;
  if (tiene(d, 'activo')) out.activo = !!d.activo;

  // ── integración
  if (tiene(d, 'integracion')) {
    const id = textoONull(d.integracion);
    if (id && !driverPorId(id)) throw new ErrorMaquinaPos('MAQUINA_POS_INTEGRACION', `Integración desconocida: ${id}`);
    out.integracion = id;
  }
  if (tiene(d, 'host')) out.host = textoONull(d.host);
  if (tiene(d, 'puerto')) {
    const p = d.puerto === null || d.puerto === '' || d.puerto === undefined ? null : Number(d.puerto);
    if (p !== null && (!Number.isInteger(p) || p < 1 || p > 65535)) throw new ErrorMaquinaPos('MAQUINA_POS_PUERTO', 'Puerto inválido');
    out.puerto = p;
  }
  if (tiene(d, 'codigoTerminal')) out.codigoTerminal = textoONull(d.codigoTerminal)?.toUpperCase() ?? null;
  if (tiene(d, 'codigoComercio')) out.codigoComercio = textoONull(d.codigoComercio)?.toUpperCase() ?? null;
  if (tiene(d, 'dispositivo') || tiene(d, 'dispositivoId')) {
    const id = idDe(d.dispositivo ?? d.dispositivoId);
    out.dispositivo = id ? { id } : null;
  }
  if (tiene(d, 'permitirManualSiFalla')) out.permitirManualSiFalla = !!d.permitirManualSiFalla;
  if (tiene(d, 'codigoBarra')) {
    const c = textoONull(d.codigoBarra)?.toUpperCase().replace(/\s+/g, '') ?? null;
    if (c && c.length > 60) throw new ErrorMaquinaPos('MAQUINA_POS_CODIGO_BARRA', 'Código de barras demasiado largo');
    if (c) {
      const otra = await ds.getRepository(MaquinaPos).findOne({ where: { codigoBarra: c, ...(existente ? { id: Not(existente.id) } : {}) } as any });
      if (otra) throw new ErrorMaquinaPos('MAQUINA_POS_CODIGO_BARRA_DUPLICADO', `El código ya es de la máquina ${otra.nombre}`);
    }
    out.codigoBarra = c;
  }

  // Valores efectivos tras el cambio (para validar el conjunto).
  const integracion = tiene(out, 'integracion') ? out.integracion : existente?.integracion ?? null;
  const host = tiene(out, 'host') ? out.host : existente?.host ?? null;
  const driver = driverPorId(integracion);

  if (tiene(d, 'config') || tiene(d, 'configJson')) {
    let crudo: any = d.config ?? d.configJson;
    if (typeof crudo === 'string') { try { crudo = JSON.parse(crudo); } catch { crudo = {}; } }
    const permitidas = new Set((driver?.campos ?? []).map((c) => c.clave));
    const limpio: Record<string, any> = {};
    for (const [k, v] of Object.entries(crudo ?? {})) {
      if (!permitidas.has(k) || v === '' || v === null || v === undefined) continue;
      const campo = driver!.campos.find((c) => c.clave === k)!;
      if (campo.tipo === 'numero') {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new ErrorMaquinaPos('MAQUINA_POS_CONFIG', `${campo.etiqueta}: valor inválido`);
        limpio[k] = n;
      } else {
        const t = String(v).slice(0, 200);
        if (campo.patron && !new RegExp(campo.patron).test(t)) throw new ErrorMaquinaPos('MAQUINA_POS_CONFIG', `${campo.etiqueta}: valor inválido`);
        limpio[k] = t;
      }
    }
    out.configJson = Object.keys(limpio).length ? JSON.stringify(limpio) : null;
  }

  if (driver) {
    const motivo = motivoHostInvalido(host);
    if (motivo) throw new ErrorMaquinaPos('MAQUINA_POS_HOST', motivo);
  } else if (tiene(out, 'host') && out.host) {
    // Sin integración el host no se usa, pero igual no se guarda basura.
    const motivo = motivoHostInvalido(out.host);
    if (motivo) throw new ErrorMaquinaPos('MAQUINA_POS_HOST', motivo);
  }
  return out;
}
