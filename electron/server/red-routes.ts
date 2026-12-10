/**
 * Receptor de la red de convenios (#381, G1). FRC Comercial llama `POST /graphql` con la cabecera
 * `X-Convenio-Token` y un cuerpo GraphQL `{ query, variables }` (ver ConvenioBandejaScheduler.RECIBIR).
 *
 * Gourmet no tiene GraphQL: esta ruta reconoce SOLO las operaciones del contrato y responde con la forma
 * GraphQL (`{ data }` / `{ errors: [{ message }] }`). Nada de acá llama a `/api/rpc` ni a handlers genéricos.
 * Con la red apagada, o sin una clave válida de una empresa par activa, responde error y no hace nada.
 */
import { asientosRedMov } from '../services/red/red-movimiento-asientos';
import { FastifyInstance } from 'fastify';
import { DataSource } from 'typeorm';
import { empresaPorClave, recibirMensaje, redHabilitada } from '../services/red/red-convenios.service';
import { Empresa } from '../../src/app/database/entities/sistema/empresa.entity';
import { getUsuarioSistemaRed } from '../utils/usuario-sistema.utils';
import { registrarManejadoresDeuda } from '../services/red/red-deuda.service';
import { registrarManejadoresMovimiento, usarAsientos } from '../services/red/red-movimiento.service';
import { registrarManejadoresCompensacion, usarAsientosComp } from '../services/red/red-compensacion.service';
import { asientosRedComp } from '../services/red/red-compensacion-asientos';
import { estadoFuncionarios, registrarManejadoresVinculo } from '../services/red/red-vinculo.service';
import { convenioLoteEstado, registrarManejadoresLote } from '../services/red/red-lote.service';

/** Versión del contrato que habla Gourmet (la misma que `convenioPing.versionContrato` de Comercial). */
export const VERSION_CONTRATO = '1';
const TAMANO_MAXIMO = 512 * 1024;

type Operacion = 'convenioRecibir' | 'convenioPing' | 'convenioEstadoFuncionarios' | 'convenioLoteEstado';

/** Qué operación pide el documento GraphQL. Solo se acepta un único campo raíz de la lista blanca. */
export function operacionDe(query: unknown): Operacion | null {
  if (typeof query !== 'string' || query.length > 2000) return null;
  const campos = Array.from(query.matchAll(/\b(convenio[A-Za-z]+)\s*[({]?/g)).map((m) => m[1]);
  const unicos = Array.from(new Set(campos));
  if (unicos.length !== 1) return null;
  if (unicos[0] === 'convenioRecibir' && /^\s*mutation\b/.test(query)) return 'convenioRecibir';
  if (unicos[0] === 'convenioPing' && !/^\s*mutation\b/.test(query)) return 'convenioPing';
  if (unicos[0] === 'convenioEstadoFuncionarios' && !/^\s*mutation\b/.test(query)) return 'convenioEstadoFuncionarios';
  if (unicos[0] === 'convenioLoteEstado' && !/^\s*mutation\b/.test(query)) return 'convenioLoteEstado';
  return null;
}

const error = (message: string) => ({ errors: [{ message }] });

export function registerRedRoutes(fastify: FastifyInstance, dataSource: DataSource): void {
  registrarManejadoresDeuda();
  registrarManejadoresMovimiento();
  usarAsientos(asientosRedMov);
  usarAsientosComp(asientosRedComp);
  registrarManejadoresCompensacion();
  registrarManejadoresVinculo();
  registrarManejadoresLote();
  fastify.post('/graphql', {
    bodyLimit: TAMANO_MAXIMO,
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    try {
      if (!(await redHabilitada(dataSource))) return reply.code(404).send(error('No encontrado'));
      const par = await empresaPorClave(dataSource, request.headers['x-convenio-token'] as string | undefined);
      if (!par) return reply.code(401).send(error('Clave de convenio inválida'));

      const body: any = request.body ?? {};
      const op = operacionDe(body.query);
      if (!op) return reply.code(400).send(error('PERMANENTE: Operación no permitida'));
      const v = body.variables ?? {};

      if (op === 'convenioPing') {
        const empresa = await dataSource.getRepository(Empresa).findOne({ where: {}, order: { id: 'ASC' } as any });
        return reply.send({ data: { convenioPing: {
          nombre: empresa?.nombre ?? null, ruc: empresa?.ruc ?? null, versionContrato: VERSION_CONTRATO, empresaParId: par.id,
        } } });
      }

      if (op === 'convenioEstadoFuncionarios') {
        return reply.send({ data: { convenioEstadoFuncionarios: await estadoFuncionarios(dataSource, par, v.idsRemotos ?? v.ids) } });
      }

      if (op === 'convenioLoteEstado') {
        const uuids = Array.isArray(v.uuids) ? v.uuids : [];
        return reply.send({ data: { convenioLoteEstado: await convenioLoteEstado(dataSource.manager, uuids, par.id) } });
      }

      // Lo que aplique el mensaje queda a nombre del usuario de sistema «Red de convenios» (inactivo, sin roles).
      let autor;
      try { autor = await getUsuarioSistemaRed(dataSource); } catch { return reply.code(503).send(error('Servicio no disponible')); }
      const r = await recibirMensaje(dataSource, par, v.uuid, v.tipo, v.payload ?? null, autor);
      return reply.send({ data: { convenioRecibir: r } });
    } catch (e: any) {
      const msg = String(e?.message ?? e).slice(0, 500);
      // Mismo criterio que GraphQL en Comercial: HTTP 200 con `errors`; quien envía decide por el texto
      // («PERMANENTE: » = no reintentar).
      return reply.code(200).send(error(msg));
    }
  });
}
