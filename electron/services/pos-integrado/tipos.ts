/**
 * Contrato genérico de un POS integrado: una máquina de cobro física que recibe el monto por la
 * red. Nada de este archivo sabe de una empresa en particular. Un POS nuevo con el mismo esquema
 * de dos pasos es un dialecto (`drivers/dialectos/`); uno con otro esquema es un `DriverPos`
 * nuevo, que reusa el intento, el lock, la recuperación, la UI y la conciliación.
 */

/**
 * Código de operación del catálogo (`catalogo-operaciones.ts`). Es un string a propósito: una
 * empresa con una operación nueva agrega una fila al catálogo, no cambia este contrato.
 */
export type OperacionPos = string;

/** Operaciones del catálogo que soporta + capacidades técnicas. */
export type CapacidadPos = OperacionPos | 'ECO' | 'CONSULTA' | 'ANULACION';

/** Un campo de configuración de la máquina. La pantalla de la máquina se dibuja con esto. */
export interface CampoDriver {
  clave: string;
  etiqueta: string;
  tipo: 'texto' | 'numero' | 'seleccion';
  requerido?: boolean;
  porDefecto?: string | number;
  opciones?: { valor: string; etiqueta: string }[];
  patron?: string;
  ayuda?: string;
  /** Se muestra plegado ("Avanzado"). */
  avanzado?: boolean;
}

/** A dónde se habla. `config` = valores de `campos` (los no secretos vienen de `config_json`). */
export interface DestinoPos {
  host: string;
  puerto: number;
  config: Record<string, any>;
}

/** Parámetros que pide la operación (los declara el catálogo: cuotas, celular, alias, pixCpf…). */
export type ParametrosOperacion = Record<string, string | number | undefined>;

export interface SolicitudPos {
  operacion: OperacionPos;
  /** Identificador único del intento para el POS (string: puede pasar los 53 bits de un number). */
  facturaNro: string;
  /** Guaraníes enteros. */
  monto: number;
  parametros?: ParametrosOperacion;
}

/** Lo que el driver necesita de un intento ya persistido para seguirlo o recuperarlo. */
export interface IntentoVista {
  operacion: OperacionPos;
  facturaNro: string;
  monto: number;
  parametros?: ParametrosOperacion;
  bin?: string | null;
  nsu?: string | null;
  /** Body exacto enviado en cada paso (para reenviarlo idéntico). */
  cuerpoPaso1?: string | null;
  cuerpoPaso2?: string | null;
  /** Para anular / consultar por referencia. */
  numeroReferencia?: string | null;
  /** Referencias de cobros de esta máquina ya registrados: una consulta no puede devolverlas. */
  referenciasExcluidas?: string[];
  iniciadoEn?: Date | null;
}

export type TipoResultado =
  | 'APROBADO'
  | 'RECHAZADO'
  | 'REQUIERE_PASO2'
  /** Reservado para drivers asíncronos (nube + polling). */
  | 'PENDIENTE'
  /** El POS seguro no recibió nada: se puede reintentar o cobrar de otra forma. */
  | 'ERROR_ANTES_DE_ENVIAR'
  /** El body salió y no hubo respuesta interpretable: el POS PUDO haber cobrado. */
  | 'SIN_RESPUESTA'
  /** El aparato está procesando otra transacción. No llegó al autorizador. */
  | 'OCUPADO'
  /** Consulta: el POS no tiene registro de una transacción aprobada. */
  | 'NO_ENCONTRADO'
  /** La operación no avanzó y el protocolo garantiza que no hubo cobro (p. ej. falló la lectura del paso 1). */
  | 'SIN_COBRO';

export type MedioPosDetectado = 'CREDITO' | 'DEBITO' | 'QR' | 'OTRO';

export interface DatosAprobacion {
  codigoAutorizacion?: string;
  numeroReferencia?: string;
  panEnmascarado?: string;
  nombreTarjeta?: string;
  issuerId?: string;
  medio?: MedioPosDetectado;
  marca?: string;
  cuotas?: number;
  monto?: number;
  terminal?: string;
  codigoComercio?: string;
  /** Sólo la inicial (no se guarda el nombre completo del titular). */
  nombreCliente?: string;
  saldo?: number;
}

/** Un request/response con el POS, tal como pasó. Va al log del intento. */
export interface IntercambioPos {
  etapa: 'ECO' | 'PASO1' | 'PASO2' | 'CONSULTA' | 'ANULACION';
  metodo: string;
  url: string;
  request: string | null;
  status: number | null;
  respuesta: string | null;
  /** `respuesta` = llegó; `conexion` = no se conectó (nada salió); `enviado` = salió y no volvió. */
  fase: FaseHttp;
  ms: number;
  error?: string;
}

export interface ResultadoPos {
  tipo: TipoResultado;
  mensaje?: string;
  bin?: string;
  nsu?: string;
  /** Body exacto del paso enviado (para persistirlo y poder reenviarlo). */
  cuerpoEnviado?: string;
  aprobacion?: DatosAprobacion;
  /** La aprobación necesita que un humano la confirme (p. ej. consulta por monto y hora). */
  requiereConfirmacion?: boolean;
  /** Motivos de revisión detectados por el driver (aprobado sin autorización, monto distinto…). */
  revisar?: string[];
  intercambios: IntercambioPos[];
}

// ------------------------------------------------------------------- HTTP inyectable

export type FaseHttp = 'respuesta' | 'conexion' | 'enviado';

export interface PedidoHttp {
  host: string;
  puerto: number;
  metodo: 'GET' | 'POST';
  ruta: string;
  cuerpo?: string | null;
  timeoutConexionMs: number;
  timeoutRespuestaMs: number;
}

export interface RespuestaHttp {
  fase: FaseHttp;
  status: number | null;
  cuerpo: string | null;
  ms: number;
  error?: string;
}

export type ClienteHttpPos = (p: PedidoHttp) => Promise<RespuestaHttp>;

export interface CtxDriver {
  http: ClienteHttpPos;
  dormir: (ms: number) => Promise<void>;
  ahora: () => number;
}

// ------------------------------------------------------------------- driver

export interface DriverPos {
  /** Id estable que se guarda en `maquinas_pos.integracion`. Nunca se renombra. */
  id: string;
  nombre: string;
  empresa: string;
  puertoPorDefecto: number;
  campos: CampoDriver[];
  capacidades: ReadonlySet<CapacidadPos>;
  /** Mayor monto aceptado por la operación (por la cantidad de dígitos del campo). */
  topeMonto(op: OperacionPos): number;
  /** true = la operación se autoriza en un segundo paso (perder el primero no es un cobro). */
  esDosPasos?(op: OperacionPos): boolean;
  /**
   * true = en una operación de dos pasos el aparato puede haber cobrado ya en el primero. Entonces un
   * paso 1 perdido o un intento interrumpido antes del paso 2 es SIN_RESPUESTA, no SIN_COBRO.
   * Sin implementar = false (el primer paso sólo lee la tarjeta).
   */
  paso1PuedeCobrar?(op: OperacionPos): boolean;
  /** Cuántos dígitos usa el `facturaNro` de este POS. */
  facturaNroDigitos: number;
  /** Mensajes que el driver quiere que la UI muestre (p. ej. "sin verificar con el aparato"). */
  advertencias?: string[];
  eco(d: DestinoPos, ctx: CtxDriver): Promise<ResultadoPos>;
  iniciar(d: DestinoPos, s: SolicitudPos, ctx: CtxDriver): Promise<ResultadoPos>;
  continuar?(d: DestinoPos, i: IntentoVista, ctx: CtxDriver): Promise<ResultadoPos>;
  consultar?(d: DestinoPos, i: IntentoVista, ctx: CtxDriver): Promise<ResultadoPos>;
  anular?(d: DestinoPos, i: IntentoVista, ctx: CtxDriver): Promise<ResultadoPos>;
}

/** Vista serializable de un driver para el renderer. */
export interface DriverPosInfo {
  id: string;
  nombre: string;
  empresa: string;
  puertoPorDefecto: number;
  campos: CampoDriver[];
  capacidades: CapacidadPos[];
  operacionesCobro: OperacionPos[];
  advertencias: string[];
}
