// Preload script that will be executed before rendering the application
import { contextBridge, ipcRenderer } from 'electron';
import { EstadoVentaItem } from './src/app/database/entities/ventas/venta-item.entity';

// =====================================================================
// F4: invokeRouter — sustituye ipcRenderer.invoke en mode === 'client'.
//
// En modo standalone/server: pasa directo al ipcRenderer.invoke local.
// En modo cliente: hace fetch contra el server HTTP (POST /api/rpc),
// con auto-refresh del JWT al recibir 401, y especial-casing para
// los channels de auth (login/logout) que van a /api/auth/*.
//
// Channel allowlist `ALWAYS_LOCAL_CHANNELS`: handlers que siempre van
// por IPC aunque estemos en cliente (impresoras locales, file dialogs,
// system info — operaciones que el cliente debe ejecutar en su propia
// maquina, no en el server).
// =====================================================================

const APP_MODE = (process.env['FRC_APP_MODE'] as 'standalone' | 'server' | 'client') || 'standalone';
const SERVER_URL = process.env['FRC_SERVER_URL'] || '';
// F5 paso 3: deviceId del cliente, set por main.ts via app-settings.json.
// Se inyecta en /api/auth/login + /api/auth/refresh asi el server lo firma
// en el JWT y los handlers de creacion lo persisten. Null si la wizard aun
// no lo configuro — el server lo dejara null (columna nullable).
const CLIENT_DEVICE_ID: number | null = (() => {
  const raw = process.env['FRC_DEVICE_ID'];
  if (!raw) return null;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
})();

// IMPORTANTE: guardar la referencia original ANTES de monkey-patchear
// (sino: invokeRouter -> ipcRenderer.invoke (== invokeRouter) -> recursion infinita)
const _originalInvoke = ipcRenderer.invoke.bind(ipcRenderer);

const ALWAYS_LOCAL_CHANNELS = new Set<string>([
  // Impresoras / hardware local del cliente
  'print-receipt',
  'print-test-page',
  'get-printers',
  'list-system-printers',
  'scan-network-printers',
  'test-printer-connection',
  // User session local (no JWT — el current-user se setea local tras login)
  'getCurrentUser',
  'restoreSession',
  // Config local (cambian el modo del cliente, no del server)
  'app-mode-get',
  'app-mode-save',
  'app-mode-test-server',
  'db-config-get',
  'db-config-save',
  'db-config-test-connection',
  'db-config-restart-app',
  'db-config-init-postgres',
  // Backup local
  'backup-list',
  'backup-create',
  'backup-restore',
  // Logs locales
  'log-error',
]);

let accessToken: string | null = null;
let refreshToken: string | null = null;

async function httpFetch(path: string, body: any, withAuth = true, timeoutMs?: number): Promise<any> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (withAuth && accessToken) headers['Authorization'] = `Bearer ${accessToken}`;
  const url = `${SERVER_URL}${path}`;
  // `timeoutMs` sólo lo usa la rehidratación del arranque: si el servidor
  // configurado quedó inalcanzable de forma silenciosa (IP caída detrás de un
  // firewall que dropea el SYN, VPN abajo), el fetch puede tardar minutos en
  // fallar, y el login se queda esperando sin decir nada. El resto de las
  // llamadas no lleva timeout: cortar una operación de negocio a mitad es peor
  // que esperar.
  const ctrl = timeoutMs ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    const err: any = new Error(`HTTP ${res.status}: ${txt}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * Persiste el refresh token en el proceso principal (keytar, con fallback a un
 * archivo 0600). Se usa `_originalInvoke` a propósito: en modo cliente
 * `ipcRenderer.invoke` está monkey-patcheado y cualquier llamada saldría a
 * `/api/rpc`, contra un canal que el servidor no registra.
 *
 * Best-effort: si la persistencia falla, la sesión de esta corrida sigue
 * funcionando; lo que se pierde es poder rehidratarla en el próximo arranque.
 */
async function persistRefreshToken(token: string | null): Promise<void> {
  try {
    await _originalInvoke('client-refresh-token-write', token);
  } catch (e) {
    console.warn('[preload] no se pudo persistir el refresh token:', e);
  }
}

/**
 * Generación de sesión.
 *
 * Toda operación asíncrona que vaya a escribir `accessToken`/`refreshToken`
 * captura este número antes de suspenderse y sólo aplica su resultado si sigue
 * siendo el mismo. Sin esto, una rehidratación lenta que empezó ANTES de un
 * login podía terminar DESPUÉS y pisar los tokens del usuario recién logueado
 * con los de la sesión anterior: la UI mostraba a una persona y el bearer token
 * era el de otra, así que todo quedaba autenticado y auditado a nombre
 * equivocado. Y si ese refresh viejo fallaba, dejaba los tokens en null y
 * rompía la sesión recién iniciada.
 *
 * Reemplazar la referencia de la promesa memoizada no alcanzaba: la corrida
 * vieja seguía viva.
 */
let sessionGeneration = 0;

/** Marca todo trabajo asíncrono en vuelo como obsoleto. */
function invalidarSesionEnCurso(): void {
  sessionGeneration++;
  rehydratePromise = Promise.resolve();
  refreshPromise = null;
}

/**
 * Rehidrata la sesión del modo cliente al arrancar.
 *
 * El access token y el refresh token viven en memoria de este módulo, así que
 * mueren con el proceso. El estado de sesión de la UI, en cambio, sobrevive en
 * `localStorage`. Sin este paso la app reabría mostrando al usuario logueado
 * mientras cada request salía sin `Authorization`: sesión zombi.
 *
 * ⚠️ Rehidrata SIEMPRE por `refreshAccessIfPossible()`, nunca por otro camino:
 * esa función reenvía el `deviceId` para que el JWT nuevo lo conserve. Un JWT
 * con `device_id: null` hace que los tickets salgan por la impresora
 * equivocada, porque `resolveRequestDeviceId` no puede identificar la terminal.
 *
 * Memoizada: la promesa se crea una sola vez y todas las llamadas esperan la
 * misma. No se hace en el top level porque el módulo es CommonJS (sin
 * top-level await) y bloquear la carga del preload congelaría la ventana.
 */
let rehydratePromise: Promise<void> | null = null;
function ensureRehydrated(): Promise<void> {
  if (rehydratePromise) return rehydratePromise;
  const gen = sessionGeneration;
  const p = (async () => {
    if (refreshToken) return; // ya hay sesión viva en esta corrida
    let guardado: string | null = null;
    try {
      guardado = await _originalInvoke('client-refresh-token-read');
    } catch (e) {
      console.warn('[preload] no se pudo leer el refresh token persistido:', e);
      return;
    }
    if (!guardado) return;
    // Un login pudo haber ocurrido mientras se leía el disco: en ese caso esta
    // rehidratación quedó obsoleta y no debe tocar nada.
    if (gen !== sessionGeneration) return;
    refreshToken = guardado;
    const ok = await refreshAccessIfPossible(REHIDRATACION_TIMEOUT_MS);
    if (gen !== sessionGeneration) return;
    if (!ok) {
      // Vencido (30 días), revocado desde el servidor, o servidor caído. Se
      // borra para no reintentar con una credencial muerta en cada arranque;
      // `refreshAccessIfPossible` ya dejó los tokens en null y el frontend
      // cae en la red de seguridad de `AuthService`.
      await persistRefreshToken(null);
      console.log('[preload] refresh token persistido no sirve: sesión no rehidratada.');
    } else {
      console.log('[preload] sesión rehidratada desde el refresh token persistido.');
    }
  })();
  rehydratePromise = p;
  return p;
}

/** Corte para el refresh del arranque. Ver el comentario de `httpFetch`. */
const REHIDRATACION_TIMEOUT_MS = 8000;

/**
 * Renueva el access token. **Single-flight**: si ya hay un refresh en vuelo,
 * todos los llamadores esperan el mismo.
 *
 * No es una optimización, es corrección. El refresh token es de un solo uso y
 * el servidor lo rota: si un dashboard dispara cinco RPC en paralelo y todas
 * reciben 401 al vencer el access token de 15 minutos, cada una arrancaba su
 * propio refresh. La primera rotaba bien; las demás reenviaban un token ya
 * invalidado, fallaban, y su rama de error pisaba con `null` los tokens que la
 * primera acababa de escribir. Con este PR eso además borraba el token
 * persistido y emitía `frc-web-auth-expired`: una sesión sana se deslogueaba
 * sola por el orden de llegada de dos refrescos simultáneos.
 */
let refreshPromise: Promise<boolean> | null = null;
async function refreshAccessIfPossible(timeoutMs?: number): Promise<boolean> {
  if (!refreshToken) return false;
  if (refreshPromise) return refreshPromise;

  const gen = sessionGeneration;
  // Declarada antes de asignarse: el `finally` de abajo la referencia para no
  // limpiar una corrida que ya no es la suya.
  let enVuelo: Promise<boolean>;
  enVuelo = (async () => {
    try {
      // F5 paso 3: reenvio deviceId para que el JWT nuevo lo siga llevando.
      const body: any = { refreshToken };
      if (CLIENT_DEVICE_ID != null) body.deviceId = CLIENT_DEVICE_ID;
      const data = await httpFetch('/api/auth/refresh', body, false, timeoutMs);
      // Si mientras tanto hubo login o logout, esta respuesta es de una sesión
      // que ya no es la vigente: se descarta en vez de pisar la nueva.
      if (gen !== sessionGeneration) return false;
      accessToken = data.accessToken;
      refreshToken = data.refreshToken || refreshToken;
      // El servidor rota el refresh token en cada uso: hay que persistir el
      // nuevo, o el próximo arranque intentaría con uno ya revocado.
      await persistRefreshToken(refreshToken);
      return true;
    } catch {
      if (gen !== sessionGeneration) return false;
      accessToken = null;
      refreshToken = null;
      return false;
    } finally {
      if (refreshPromise === enVuelo) refreshPromise = null;
    }
  })();
  refreshPromise = enVuelo;
  return enVuelo;
}

/**
 * Canales que NUNCA deben salir a la red: el "chrome" de la ventana local
 * (`window:minimize`, `window:zoom-step`, ...). Rutearlos por HTTP en modo
 * cliente hacía que los botones de la titlebar no hicieran nada — y, peor,
 * apuntaban a la ventana del server. Son operaciones del proceso local.
 */
function esCanalDeVentana(channel: string): boolean {
  return channel.startsWith('window:');
}

async function invokeRouter(channel: string, ...args: any[]): Promise<any> {
  // Local channels o cualquier modo no-cliente → IPC directo (referencia
  // original, no la reemplazada — sino recursion infinita)
  if (APP_MODE !== 'client' || ALWAYS_LOCAL_CHANNELS.has(channel) || esCanalDeVentana(channel)) {
    return _originalInvoke(channel, ...args);
  }

  // Antes de la PRIMERA llamada que sale a la red, intentar recuperar la sesión
  // del arranque anterior. Va acá y no en el top level del módulo porque así
  // sólo se paga cuando realmente hay una llamada que autenticar, y porque el
  // login no debe esperarla (abajo se saltea). `_originalInvoke` y `httpFetch`
  // no pasan por esta función, así que no hay recursión.
  if (channel !== 'login') {
    await ensureRehydrated();
  }

  // Login special case
  if (channel === 'login') {
    const loginData = { ...(args[0] || {}) };
    // F5 paso 3: agregar deviceId al body si el cliente lo tiene configurado.
    if (CLIENT_DEVICE_ID != null && loginData.deviceId == null) {
      loginData.deviceId = CLIENT_DEVICE_ID;
    }
    const data = await httpFetch('/api/auth/login', loginData, false);
    accessToken = data.accessToken;
    refreshToken = data.refreshToken;
    // Un login exitoso deja la sesión rehidratable en el próximo arranque.
    // `invalidarSesionEnCurso()` va ANTES de persistir: marca obsoleta
    // cualquier rehidratación o refresh en vuelo de la sesión anterior, para
    // que su respuesta tardía no pise estos tokens ni este archivo.
    invalidarSesionEnCurso();
    await persistRefreshToken(refreshToken);
    // El renderer espera el shape de la IPC (success/usuario/token/sessionId/message)
    return {
      success: data.success,
      usuario: data.usuario,
      token: data.accessToken,
      sessionId: data.sessionId,
      message: 'Inicio de sesion exitoso',
    };
  }
  // Logout special case
  if (channel === 'logout' || channel === 'logout-session') {
    try { await httpFetch('/api/auth/logout', { refreshToken }, false); } catch {}
    accessToken = null;
    refreshToken = null;
    // El servidor ya revocó el token; borrarlo también de disco, o el próximo
    // arranque rehidrataría una sesión que el usuario cerró a propósito.
    invalidarSesionEnCurso();
    await persistRefreshToken(null);
    return true;
  }

  // RPC genérico
  const doRpc = async () => httpFetch('/api/rpc', { method: channel, params: args }, true);
  try {
    const data = await doRpc();
    return data.result;
  } catch (err: any) {
    // Sin `&& refreshToken`: `ensureRehydrated()` ya corrió arriba, así que si
    // hay token persistido ya está en memoria; y si no hay,
    // `refreshAccessIfPossible` devuelve false igual.
    if (err?.status === 401) {
      const ok = await refreshAccessIfPossible();
      if (ok) {
        const data = await doRpc();
        return data.result;
      }
      // No se pudo renovar: la sesión murió de verdad. Avisar al frontend para
      // que cierre sesión y vaya al login.
      //
      // Hasta 2026-08 este evento sólo lo emitía el shim de la web `/admin`, y
      // en Electron el listener de `AuthService` existía sin que nada lo
      // disparara nunca — de ahí que la sesión zombi no se corrigiera sola. Con
      // esto hay UNA vía de expiración, no dos que divergen por plataforma.
      // `dispatchEvent` cruza el aislamiento de contexto porque opera sobre el
      // DOM compartido, no sobre el realm JS.
      await persistRefreshToken(null);
      try {
        window.dispatchEvent(new CustomEvent('frc-web-auth-expired'));
      } catch { /* sin window (tests): nada que avisar */ }
    }
    throw err;
  }
}

// Replace ipcRenderer.invoke con invokeRouter en cliente, transparente al resto.
if (APP_MODE === 'client') {
  console.log(`[preload] mode=client → invokeRouter via HTTP @ ${SERVER_URL}`);
  (ipcRenderer as any).invoke = invokeRouter;
} else {
  console.log(`[preload] mode=${APP_MODE} → IPC directo`);
}

// Define types for our API
interface Category {
  id: number;
  name: string;
  description: string;
}

interface Product {
  id: number;
  name: string;
  description: string;
  price: number;
  category_id: number;
  image_path?: string;
  is_available: boolean;
}

interface OrderItem {
  product_id: number;
  quantity: number;
  notes?: string;
}

interface CreateOrderData {
  tableNumber: number;
  customerName: string;
  totalAmount: number;
  items: OrderItem[];
}

interface PrinterConfig {
  id?: number;
  name: string;
  type: 'epson' | 'star' | 'thermal';  // 'epson' and 'star' are supported by node-thermal-printer
  connectionType: 'usb' | 'network' | 'bluetooth';
  address: string; // IP address for network, path for USB, MAC for bluetooth
  port?: number;
  dpi?: number;
  width?: number; // in mm
  characterSet?: string;
  isDefault: boolean;
  options?: any; // Additional printer-specific options
}

// Document type enum (CI, RUC, CPF, PASAPORTE)
type DocumentoTipo = 'CI' | 'RUC' | 'CPF' | 'PASAPORTE';

// Person type enum (FISICA, JURIDICA)
type PersonaTipo = 'FISICA' | 'JURIDICA';

// Persona interface
interface Persona {
  id?: number;
  nombre: string;
  telefono?: string;
  direccion?: string;
  tipoDocumento: DocumentoTipo;
  documento: string;
  tipoPersona: PersonaTipo;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Usuario interface
interface Usuario {
  id?: number;
  persona: Persona;
  nickname: string;
  password: string;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Role interface
interface Role {
  id?: number;
  descripcion: string;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// UsuarioRole interface
interface UsuarioRole {
  id?: number;
  usuario: Usuario;
  role: Role;
  createdAt?: Date;
  updatedAt?: Date;
}

// TipoCliente interface
interface TipoCliente {
  id?: number;
  descripcion: string;
  activo: boolean;
  credito: boolean;
  descuento: boolean;
  porcentaje_descuento: number;
  createdAt?: Date;
  updatedAt?: Date;
}

// Cliente interface
interface Cliente {
  id?: number;
  persona: Persona;
  ruc?: string;
  razon_social?: string;
  tributa: boolean;
  tipo_cliente: TipoCliente;
  activo: boolean;
  credito: boolean;
  limite_credito: number;
  createdAt?: Date;
  updatedAt?: Date;
}

type OrderStatus = 'pending' | 'preparing' | 'ready' | 'delivered' | 'cancelled';

// DeviceInfo interface for login
interface DeviceInfo {
  browser: string;
  os: string;
  device: string;
  userAgent: string;
  ip?: string;
}

// LoginResult interface for authentication
interface LoginResult {
  success: boolean;
  usuario?: Usuario;
  token?: string;
  message?: string;
  sessionId?: number;
}

// LoginSession interface
interface LoginSession {
  id?: number;
  usuario: Usuario;
  ip_address: string;
  user_agent: string;
  device_info?: string;
  login_time: Date;
  logout_time?: Date;
  is_active: boolean;
  last_activity_time?: Date;
  browser?: string;
  os?: string;
}

// Add these interfaces for the missing operations
interface Categoria {
  id?: number;
  descripcion: string;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface Subcategoria {
  id?: number;
  descripcion: string;
  categoria: Categoria;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Productos interfaces - Updated to match new structure
interface Familia {
  id?: number;
  nombre: string;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface Subfamilia {
  id?: number;
  nombre: string;
  familia: Familia;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface Adicional {
  id?: number;
  nombre: string;
  precioBase: number;
  activo: boolean;
  categoria?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

interface RecetaAdicionalVinculacion {
  id?: number;
  precioAdicional: number;
  cantidad: number;
  unidad: string;
  unidadOriginal?: string;
  activo: boolean;
  receta: Receta;
  adicional: Adicional;
  createdAt?: Date;
  updatedAt?: Date;
}

interface RecetaIngredienteIntercambiable {
  id?: number;
  recetaIngrediente: RecetaIngrediente;
  ingredienteOpcion: Producto;
  costoExtra?: number;
  createdAt?: Date;
  updatedAt?: Date;
}

interface Observacion {
  id?: number;
  descripcion: string;
  createdAt?: Date;
  updatedAt?: Date;
}

interface ProductoObservacion {
  id?: number;
  producto: Producto;
  observacion: Observacion;
  createdAt?: Date;
  updatedAt?: Date;
}

interface RecetaVariacion {
  id?: number;
  nombre: string;
  activo: boolean;
  receta: Receta;
  createdAt?: Date;
  updatedAt?: Date;
}

interface producto {
  id?: number;
  nombre: string;
  tipo: 'RETAIL' | 'ELABORADO' | 'INGREDIENTE' | 'COMBO' | 'BASE';
  unidadBase?: string;
  subfamilia: Subfamilia;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Keep Producto for compatibility with existing interfaces
interface Producto {
  id?: number;
  nombre: string;
  tipo: 'RETAIL' | 'ELABORADO' | 'INGREDIENTE' | 'COMBO' | 'BASE';
  unidadBase?: string;
  subfamilia: Subfamilia;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Presentacion interface - Updated
interface Presentacion {
  id?: number;
  nombre: string;
  cantidad: number;
  unidad: string;
  producto: Producto;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Codigo Barra interface - Updated
interface CodigoBarra {
  id?: number;
  codigo: string;
  presentacion: Presentacion;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface Codigo {
  id?: number;
  codigo: string;
  tipoCodigo: 'INTERNO' | 'BARRA' | 'QR';
  principal: boolean;
  activo: boolean;
  presentacionId: number;
  createdAt?: Date;
  updatedAt?: Date;
}

// Moneda interface
interface Moneda {
  id?: number;
  denominacion: string;
  simbolo: string;
  principal: boolean;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// TipoPrecio interface
interface TipoPrecio {
  id?: number;
  nombre: string;
  createdAt?: Date;
  updatedAt?: Date;
}

// PrecioVenta interface
interface PrecioVenta {
  id?: number;
  valor: number;
  principal: boolean;
  activo: boolean;
  presentacionId: number;
  monedaId: number;
  tipoPrecioId?: number;
  createdAt?: Date;
  updatedAt?: Date;
}

// Additional Productos interfaces
interface PrecioCosto {
  id?: number;
  fuente: 'COMPRA' | 'MANUAL' | 'AJUSTE_RECETA';
  valor: number;
  fecha: Date;
  producto?: Producto;
  receta?: Receta;
  moneda: Moneda;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface RecetaIngrediente {
  id?: number;
  cantidad: number;
  unidad: string;
  esExtra: boolean;
  esOpcional: boolean;
  esCambiable: boolean;
  costoExtra?: number;
  receta: Receta;
  ingrediente: Producto;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface StockMovimiento {
  id?: number;
  cantidad: number;
  tipo: 'ENTRADA' | 'SALIDA' | 'AJUSTE' | 'TRANSFERENCIA';
  referencia?: number;
  tipoReferencia: 'VENTA' | 'COMPRA' | 'PRODUCCION' | 'AJUSTE' | 'TRANSFERENCIA';
  observaciones?: string;
  fecha: Date;
  producto: Producto;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface ConversionMoneda {
  id?: number;
  fechaInicio: Date;
  fechaFin?: Date;
  factor: number;
  monedaOrigen: Moneda;
  monedaDestino: Moneda;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface ConfiguracionMonetaria {
  id?: number;
  monedaPrincipal: Moneda;
  precisonDecimales: number;
  simboloMoneda: string;
  posicionSimbolo: 'ANTES' | 'DESPUES';
  separadorMiles: string;
  separadorDecimales: string;
  redondeoVentas: 'SIN_REDONDEO' | 'REDONDEAR_5' | 'REDONDEAR_10';
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Receta interface
interface Receta {
  id?: number;
  nombre: string;
  descripcion?: string;
  costoCalculado?: number;
  rendimiento?: number;
  unidadRendimiento?: string;
  unidadRendimientoOriginal?: string;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// RecetaItem interface
interface RecetaItem {
  id?: number;
  recetaId: number;
  ingredienteId: number;
  cantidad: number;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Add appropriate interface for Ingrediente if not already defined
interface Ingrediente {
  id?: number;
  descripcion: string;
  tipoMedida: 'UNIDAD' | 'GRAMO' | 'MILILITRO' | 'PAQUETE';
  costo: number;
  isProduccion: boolean;
  activo: boolean;
  recetaId?: number;
  createdAt?: Date;
  updatedAt?: Date;
}

// Define interfaces for the new financial entities
interface MonedaBillete {
  id?: number;
  moneda: Moneda | number;
  valor: number;
  activo: boolean;
  image_path?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

interface Conteo {
  id?: number;
  activo: boolean;
  detalles?: ConteoDetalle[];
  createdAt?: Date;
  updatedAt?: Date;
}

interface ConteoDetalle {
  id?: number;
  conteo: Conteo | number;
  monedaBillete: MonedaBillete | number;
  cantidad: number;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface Dispositivo {
  id?: number;
  nombre: string;
  mac?: string;
  isVenta: boolean;
  isCaja: boolean;
  isTouch: boolean;
  isMobile: boolean;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

type CajaEstado = 'ABIERTO' | 'CERRADO' | 'CANCELADO';

interface Caja {
  id?: number;
  dispositivo: Dispositivo | number;
  fechaApertura: Date;
  fechaCierre?: Date;
  conteoApertura: Conteo | number;
  conteoCierre?: Conteo | number;
  estado: CajaEstado;
  activo: boolean;
  revisado: boolean;
  revisadoPor?: Usuario | number;
  createdAt?: Date;
  updatedAt?: Date;
}

interface RecetaVariacionItem {
  id?: number;
  recetaVariacionId: number;
  ingredienteId: number;
  cantidad: number;
  modificado: boolean;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface CajaMoneda {
  id?: number;
  moneda: Moneda | number;
  predeterminado: boolean;
  activo: boolean;
  orden?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

// Add the Proveedor interface after other interfaces
interface Proveedor {
  id?: number;
  nombre: string;
  razon_social?: string | null;
  ruc?: string | null;
  telefono?: string | null;
  direccion?: string | null;
  activo: boolean;
  persona?: Persona | null;
  persona_id?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

// Compra interfaces
type CompraEstado = 'ABIERTO' | 'PAGADO' | 'CANCELADO';

// Adding FormasPago interface
interface FormasPago {
  id?: number;
  nombre: string;
  activo: boolean;
  movimentaCaja: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Updating Compra interface with new fields
interface Compra {
  id?: number;
  estado: CompraEstado;
  isRecepcionMercaderia: boolean;
  activo: boolean;
  numeroNota?: string;
  tipoBoleta?: 'LEGAL' | 'COMUN' | 'OTRO';
  fechaCompra?: Date;
  credito: boolean;
  plazoDias?: number;
  proveedor?: Proveedor;
  pago?: Pago;
  moneda: Moneda;
  formaPago?: FormasPago;
  detalles?: CompraDetalle[];
  createdAt?: Date;
  updatedAt?: Date;
}

interface CompraDetalle {
  id?: number;
  cantidad: number;
  valor: number;
  activo: boolean;
  compra: Compra | number;
  producto?: Producto;
  ingrediente?: Ingrediente;
  presentacion?: Presentacion;
  createdAt?: Date;
  updatedAt?: Date;
}

type PagoEstado = 'ABIERTO' | 'COMPLETADO' | 'CANCELADO';

interface Pago {
  id?: number;
  estado: PagoEstado;
  activo: boolean;
  caja: Caja;
  detalles?: PagoDetalle[];
  compras?: Compra[];
  createdAt?: Date;
  updatedAt?: Date;
}

interface PagoDetalle {
  id?: number;
  valor: number;
  activo: boolean;
  pago: Pago | number;
  moneda: Moneda;
  createdAt?: Date;
  updatedAt?: Date;
}

// ProveedorProducto interface
interface ProveedorProducto {
  id?: number;
  activo: boolean;
  proveedor: Proveedor | number;
  producto?: Producto;
  ingrediente?: Ingrediente;
  compra?: Compra;
  createdAt?: Date;
  updatedAt?: Date;
}

// MovimientoStock interfaces
type TipoReferencia = 'VENTA' | 'COMPRA' | 'AJUSTE' | 'TRANSFERENCIA' | 'DESCARTE';

interface MovimientoStock {
  id?: number;
  productoId?: number;
  producto?: Producto;
  ingredienteId?: number;
  ingrediente?: Ingrediente;
  tipoMedida: string;
  cantidadActual: number;
  referencia?: number;
  tipoReferencia: TipoReferencia;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Add interfaces for ventas entities
type DeliveryEstado = 'ABIERTO' | 'PARA_ENTREGA' | 'EN_CAMINO' | 'ENTREGADO' | 'CANCELADO';

interface PrecioDelivery {
  id?: number;
  descripcion: string;
  valor: number;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface Delivery {
  id?: number;
  precioDelivery: PrecioDelivery;
  telefono?: string;
  direccion?: string;
  cliente: Cliente;
  estado: DeliveryEstado;
  fechaAbierto: Date;
  fechaParaEntrega?: Date;
  fechaEnCamino?: Date;
  fechaEntregado?: Date;
  entregadoPor?: Usuario;
  createdAt?: Date;
  updatedAt?: Date;
}

type VentaEstado = 'ABIERTA' | 'CONCLUIDA' | 'CANCELADA';

interface Venta {
  id?: number;
  nombreCliente?: string;
  cliente: Cliente;
  estado: VentaEstado;
  formaPago: FormasPago;
  caja: Caja;
  pago?: Pago;
  delivery?: Delivery;
  items?: VentaItem[];
  createdAt?: Date;
  updatedAt?: Date;
  mesa?: PdvMesa;
}

interface VentaItem {
  id?: number;
  venta: Venta;
  tipoMedida: 'UNIDAD' | 'PAQUETE' | 'GRAMO' | 'LITRO';
  precioCostoUnitario: number;
  precioVentaUnitario: number;
  precioVentaPresentacion: PrecioVenta;
  producto: Producto;
  presentacion: Presentacion;
  cantidad: number;
  descuentoUnitario: number;
  createdAt?: Date;
  updatedAt?: Date;
  estado: EstadoVentaItem;
  canceladoPor?: Usuario;
  horaCancelado?: Date;
  modificado?: boolean;
  modificadoPor?: Usuario;
  horaModificacion?: Date;
  nuevaVersionVentaItem?: VentaItem;
}

// iterface for PdvGrupoCategoria
interface PdvGrupoCategoria {
  id?: number;
  nombre: string;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// iterface for PdvCategoria
interface PdvCategoria {
  id?: number;
  nombre: string;
  activo: boolean;
  grupoCategoria: PdvGrupoCategoria;
}

// iterface for PdvCategoriaItem
interface PdvCategoriaItem {
  id?: number;
  nombre: string;
  activo: boolean;
  categoria: PdvCategoria;
}

// iterface for PdvItemProducto
interface PdvItemProducto {
  id?: number;
  nombre_alternativo: string;
  activo: boolean;
  categoriaItem: PdvCategoriaItem;
}

// Add after other PDV interfaces (around line 565)
interface PdvConfig {
  id?: number;
  cantidad_mesas: number;
  pdvGrupoCategoria?: PdvGrupoCategoria;
  pdvGrupoCategoriaId?: number;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// New Reserva interface
interface Reserva {
  id?: number;
  cliente?: Cliente;
  nombre_cliente: string;
  numero_cliente: string;
  fecha_hora_reserva: Date;
  cantidad_personas: number;
  motivo?: string;
  observacion?: string;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// New PdvMesa interface
interface PdvMesa {
  id?: number;
  numero: number;
  cantidad_personas?: number;
  activo: boolean;
  reservado: boolean;
  reserva?: Reserva;
  createdAt?: Date;
  updatedAt?: Date;
  venta?: Venta;
}

// Comanda interface (tarjeta de cuenta individual)
interface Comanda {
  id?: number;
  codigo: string;
  numero: number;
  estado: string;
  descripcion?: string;
  observacion?: string;
  pdv_mesa?: PdvMesa;
  sector?: Sector;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
  venta?: Venta;
}

// New Sector interface
interface Sector {
  id?: number;
  nombre: string;
  activo: boolean;
  mesas?: PdvMesa[];
  createdAt?: Date;
  updatedAt?: Date;
}

// Add interfaces for new entities
interface Observacion {
  id?: number;
  nombre: string;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface ObservacionProducto {
  id?: number;
  productoId: number;
  producto?: Producto;
  observacionId: number;
  observacion?: Observacion;
  obligatorio: boolean;
  cantidadDefault?: number;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface ObservacionProductoVentaItem {
  id?: number;
  observacionProductoId: number;
  observacionProducto?: ObservacionProducto;
  ventaItemId: number;
  ventaItem?: VentaItem;
  cantidad: number;
  createdAt?: Date;
  updatedAt?: Date;
}



interface ProductoAdicional {
  id?: number;
  productoId: number;
  producto?: Producto;
  presentacionId: number;
  presentacion?: Presentacion;
  adicionalId: number;
  adicional?: Adicional;
  cantidadDefault?: number;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface ProductoAdicionalVentaItem {
  id?: number;
  productoAdicionalId: number;
  productoAdicional?: ProductoAdicional;
  ventaItemId: number;
  ventaItem?: VentaItem;
  cantidad: number;
  createdAt?: Date;
  updatedAt?: Date;
}

// ProductoAdicionalVentaItem interface
interface ProductoAdicionalVentaItem {
  id?: number;
  productoAdicionalId: number;
  productoAdicional?: ProductoAdicional;
  ventaItemId: number;
  ventaItem?: VentaItem;
  cantidad: number;
  createdAt?: Date;
  updatedAt?: Date;
}

// CostoPorProducto interface
interface CostoPorProducto {
  id?: number;
  productoId: number;
  producto?: Producto;
  // origenCosto: OrigenCosto;
  monedaId: number;
  moneda?: Moneda;
  valor: number;
  createdAt?: Date;
  updatedAt?: Date;
}

// Observacion interface
interface Observacion {
  id?: number;
  nombre: string;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// ObservacionProducto interface
interface ObservacionProducto {
  id?: number;
  productoId: number;
  producto?: Producto;
  observacionId: number;
  observacion?: Observacion;
  obligatorio: boolean;
  cantidadDefault?: number;
  activo: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('api', {
  // Controles de ventana (custom titlebar — frame:false en Win/Linux).
  // Llaman a los handlers IPC `window:*` registrados en main.ts.
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximizeToggle: () => ipcRenderer.invoke('window:maximize-toggle'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:is-maximized'),
  windowPlatform: (): Promise<NodeJS.Platform> => ipcRenderer.invoke('window:platform'),
  /**
   * Describe el chrome de la ventana: qué botones dibuja el SO y cuáles debe
   * dibujar el header. `controlsMode`: 'native' (overlay de Windows) |
   * 'none' (semáforos de macOS) | 'custom' (Linux frameless).
   */
  windowGetChrome: (): Promise<{
    platform: NodeJS.Platform;
    controlsMode: 'native' | 'none' | 'custom';
    overlay: boolean;
    toolbarHeight: number;
  }> => ipcRenderer.invoke('window:chrome'),
  /** Tiñe los botones nativos del overlay (Windows) según el tema activo. */
  windowSetTitleBarOverlay: (opts: { color?: string; symbolColor?: string }): Promise<boolean> =>
    ipcRenderer.invoke('window:set-titlebar-overlay', opts),

  // --- Herramientas de ventana (reemplazan al menú nativo, que no existe en
  // una ventana frameless): zoom, recargar, devtools y pantalla completa. ---
  windowZoomGet: (): Promise<number> => ipcRenderer.invoke('window:zoom-get'),
  windowZoomSet: (factor: number): Promise<number> => ipcRenderer.invoke('window:zoom-set', factor),
  windowZoomStep: (direction: 1 | -1): Promise<number> => ipcRenderer.invoke('window:zoom-step', direction),
  windowZoomReset: (): Promise<number> => ipcRenderer.invoke('window:zoom-reset'),
  windowReload: (): Promise<void> => ipcRenderer.invoke('window:reload'),
  windowToggleDevTools: (): Promise<boolean> => ipcRenderer.invoke('window:toggle-devtools'),
  windowToggleFullscreen: (): Promise<boolean> => ipcRenderer.invoke('window:toggle-fullscreen'),
  windowIsFullscreen: (): Promise<boolean> => ipcRenderer.invoke('window:is-fullscreen'),
  /** Suscribe a cambios de zoom (atajo de teclado o menú). Devuelve unsubscribe. */
  onWindowZoomChanged: (handler: (state: { factor: number }) => void) => {
    const listener = (_event: any, state: { factor: number }) => handler(state);
    ipcRenderer.on('window:zoom-changed', listener);
    return () => ipcRenderer.removeListener('window:zoom-changed', listener);
  },
  /**
   * Suscribe al pedido de abrir DevTools por atajo de teclado (F12 /
   * Ctrl+Shift+I). El main no puede evaluar permisos —en modo cliente no hay
   * BD local—, así que delega la decisión al renderer. Devuelve unsubscribe.
   */
  onWindowDevToolsRequested: (handler: () => void) => {
    const listener = () => handler();
    ipcRenderer.on('window:devtools-requested', listener);
    return () => ipcRenderer.removeListener('window:devtools-requested', listener);
  },
  /** Suscribe a entrar/salir de pantalla completa. Devuelve unsubscribe. */
  onWindowFullscreenChanged: (handler: (state: { isFullScreen: boolean }) => void) => {
    const listener = (_event: any, state: { isFullScreen: boolean }) => handler(state);
    ipcRenderer.on('window:fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('window:fullscreen-changed', listener);
  },
  /**
   * Suscribe a cambios de maximize/unmaximize. Devuelve un unsubscribe.
   * El handler recibe `{ isMaximized: boolean }` enviado por main.ts.
   */
  onWindowStateChanged: (handler: (state: { isMaximized: boolean }) => void) => {
    const listener = (_event: any, state: { isMaximized: boolean }) => handler(state);
    ipcRenderer.on('window:state-changed', listener);
    return () => ipcRenderer.removeListener('window:state-changed', listener);
  },

  /**
   * Version de la app (semver). Leida sync desde env var seteada por main.ts
   * antes del spawn del renderer. En empaquetada refleja la version del
   * release; en dev refleja la del package.json del repo.
   */
  getAppVersion: (): string => process.env['FRC_APP_VERSION'] || '0.0.0',

  /**
   * Invocación IPC genérica — usada por `DocumentoService` para llamar
   * handlers `export-*-pdf` / `print-*` / `create-adjunto` / `get-adjuntos` /
   * etc. sin tener que declarar un wrapper específico por cada handler en
   * `preload.ts` + `RepositoryService` (serían ~50+ wrappers idénticos).
   *
   * **Seguridad:** la autorización REAL vive en el backend (`ensurePermission`
   * dentro de cada handler). El preload solo es transport. En `mode=client`
   * el `ipcRenderer.invoke` está monkey-patcheado a `invokeRouter`, así que
   * esta función rutea por HTTP automáticamente.
   */
  callIpc: (channel: string, ...args: any[]) => ipcRenderer.invoke(channel, ...args),

  // F2/F4: app-mode resolver para que el RepositoryService factory decida
  // entre IpcService (standalone/server) y HttpService (cliente).
  // Esto NO va por IPC porque tiene que ser sincrónico (factory de Angular DI
  // se ejecuta en boot). Se resuelve en preload via env vars que main.ts
  // setea antes que el renderer cargue.
  getAppMode: (): 'standalone' | 'server' | 'client' => {
    const mode = process.env['FRC_APP_MODE'];
    if (mode === 'client' || mode === 'server') return mode;
    return 'standalone';
  },
  // F4: URL del server cuando mode === 'client'. Para que el HttpService
  // sepa contra dónde apuntar.
  getServerUrl: (): string | null => {
    return process.env['FRC_SERVER_URL'] || null;
  },
  // F5 paso 3: deviceId configurado en este PC (snapshot del boot). El
  // wizard de modo lo guarda en app-settings.json y main.ts lo expone.
  getDeviceId: (): number | null => {
    const raw = process.env['FRC_DEVICE_ID'];
    if (!raw) return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  },
  /**
   * F4 image URL switch: en mode=client, las imagenes `app://producto-images/x`
   * no se pueden resolver localmente (el cliente no tiene los archivos). El
   * helper Angular usa este token para construir
   * `${SERVER_URL}/api/files/by-url?url=...&token=...` y que el `<img src>`
   * lo cargue del server. Si aun no hay sesion, devuelve null.
   */
  /**
   * Espera a que termine la rehidratación de la sesión del modo cliente.
   * `AuthService` la llama antes de decidir si la sesión cacheada sirve, para
   * no limpiar una sesión que sí era recuperable.
   */
  ensureSessionRehydrated: async (): Promise<void> => {
    if (APP_MODE !== 'client') return;
    await ensureRehydrated();
  },
  getAccessToken: (): string | null => {
    return accessToken;
  },

  // Database operations
  getCategories: async (): Promise<Category[]> => {
    return await ipcRenderer.invoke('get-categories');
  },
  getProducts: async (): Promise<Product[]> => {
    return await ipcRenderer.invoke('get-products');
  },
  getProductsByCategory: async (categoryId: number): Promise<Product[]> => {
    return await ipcRenderer.invoke('get-products-by-category', categoryId);
  },
  createProduct: async (productData: Omit<Product, 'id'>): Promise<{ success: boolean, product: Product }> => {
    return await ipcRenderer.invoke('create-product', productData);
  },
  updateProduct: async (productId: number, productData: Omit<Product, 'id'>): Promise<{ success: boolean, product: Product }> => {
    return await ipcRenderer.invoke('update-product', productId, productData);
  },
  createOrder: async (orderData: CreateOrderData): Promise<{ orderId: number }> => {
    return await ipcRenderer.invoke('create-order', orderData);
  },
  getOrders: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-orders');
  },
  getOrderDetails: async (orderId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-order-details', orderId);
  },
  updateOrderStatus: async (orderId: number, status: OrderStatus): Promise<{ success: boolean, changes: number }> => {
    return await ipcRenderer.invoke('update-order-status', orderId, status);
  },

  // Persona operations
  getPersonas: async (): Promise<Persona[]> => {
    return await ipcRenderer.invoke('get-personas');
  },
  getPersona: async (personaId: number): Promise<Persona> => {
    return await ipcRenderer.invoke('get-persona', personaId);
  },
  createPersona: async (personaData: Omit<Persona, 'id' | 'createdAt' | 'updatedAt'>, currentUserId?: number): Promise<Persona> => {
    return await ipcRenderer.invoke('create-persona', personaData, currentUserId);
  },
  updatePersona: async (personaId: number, personaData: Partial<Persona>, currentUserId?: number): Promise<{ success: boolean, persona: Persona }> => {
    return await ipcRenderer.invoke('update-persona', personaId, personaData, currentUserId);
  },
  deletePersona: async (personaId: number, currentUserId?: number): Promise<{ success: boolean }> => {
    return await ipcRenderer.invoke('delete-persona', personaId, currentUserId);
  },

  // Auth operations
  login: async (loginData: { nickname: string, password: string, deviceInfo: DeviceInfo }): Promise<LoginResult> => {
    return await ipcRenderer.invoke('login', loginData);
  },
  validateCredentials: async (data: { nickname: string, password: string }): Promise<any> => {
    return await ipcRenderer.invoke('validate-credentials', data);
  },
  logout: async (sessionId: number): Promise<boolean> => {
    return await ipcRenderer.invoke('logout', sessionId);
  },
  updateSessionActivity: async (sessionId: number): Promise<boolean> => {
    return await ipcRenderer.invoke('updateSessionActivity', sessionId);
  },
  getLoginSessions: async (usuarioId: number): Promise<LoginSession[]> => {
    return await ipcRenderer.invoke('getLoginSessions', usuarioId);
  },
  getCurrentUser: async (): Promise<Usuario | null> => {
    return await ipcRenderer.invoke('getCurrentUser');
  },
  restoreSession: async (
    sessionId: number,
    token: string
  ): Promise<{ success: boolean; usuario?: Usuario; message?: string }> => {
    return await ipcRenderer.invoke('restoreSession', { sessionId, token });
  },

  // Recuperacion de contrasenha (pre-login). En mode=client va a las rutas
  // publicas /api/auth/* (no requieren JWT); en standalone/server va por IPC.
  resetChannels: async (nickname: string): Promise<any> => {
    if (APP_MODE === 'client') {
      return httpFetch('/api/auth/reset-channels', { nickname }, false);
    }
    return _originalInvoke('get-reset-channels', { nickname });
  },
  requestPasswordReset: async (nickname: string, canal: string): Promise<any> => {
    if (APP_MODE === 'client') {
      return httpFetch('/api/auth/request-password-reset', { nickname, canal }, false);
    }
    return _originalInvoke('request-password-reset', { nickname, canal });
  },
  resetPasswordWithCode: async (nickname: string, codigo: string, newPassword: string): Promise<any> => {
    if (APP_MODE === 'client') {
      return httpFetch('/api/auth/reset-password', { nickname, codigo, newPassword }, false);
    }
    return _originalInvoke('reset-password-with-code', { nickname, codigo, newPassword });
  },

  // Login por QR (Device Authorization Grant) — solo modo cliente: el desktop es
  // el dispositivo que muestra el QR; un teléfono ya logueado lo escanea y aprueba.
  // `deviceToken` inyecta los tokens en el estado del preload (igual que `login`)
  // para que las llamadas /api/rpc posteriores viajen autenticadas.
  deviceStart: async (): Promise<any> => {
    if (APP_MODE !== 'client') throw new Error('El login por QR solo está disponible en modo cliente');
    return httpFetch('/api/auth/device/start', {}, false);
  },
  deviceToken: async (deviceCode: string): Promise<any> => {
    if (APP_MODE !== 'client') throw new Error('El login por QR solo está disponible en modo cliente');
    const data = await httpFetch('/api/auth/device/token', { deviceCode }, false);
    if (data?.status === 'approved') {
      accessToken = data.accessToken;
      refreshToken = data.refreshToken;
      // Igual que el login normal: la sesión tiene que sobrevivir al cierre de
      // la app. Ojo que el device grant firma `device_id: null`
      // (`device-auth-routes.ts`), pero la primera rotación por
      // `refreshAccessIfPossible` reenvía el `deviceId` y lo corrige.
      invalidarSesionEnCurso();
      await persistRefreshToken(refreshToken);
    }
    return data;
  },

  // Printer operations
  getPrinters: async (): Promise<PrinterConfig[]> => {
    return await ipcRenderer.invoke('get-printers');
  },
  listSystemPrinters: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('list-system-printers');
  },
  scanNetworkPrinters: async (opts?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('scan-network-printers', opts);
  },
  testPrinterConnection: async (config: any): Promise<{ ok: boolean; error?: string }> => {
    return await ipcRenderer.invoke('test-printer-connection', config);
  },
  addPrinter: async (printer: PrinterConfig): Promise<{ success: boolean, printer: PrinterConfig }> => {
    return await ipcRenderer.invoke('add-printer', printer);
  },
  updatePrinter: async (printerId: number, printer: PrinterConfig): Promise<{ success: boolean, printer: PrinterConfig }> => {
    return await ipcRenderer.invoke('update-printer', printerId, printer);
  },
  deletePrinter: async (printerId: number): Promise<{ success: boolean }> => {
    return await ipcRenderer.invoke('delete-printer', printerId);
  },
  printReceipt: async (orderId: number, printerId: number): Promise<{ success: boolean }> => {
    return await ipcRenderer.invoke('print-receipt', orderId, printerId);
  },
  printTestPage: async (printerId: number): Promise<{ success: boolean }> => {
    return await ipcRenderer.invoke('print-test-page', printerId);
  },

  // Usuario operations
  getUsuarios: async (): Promise<Usuario[]> => {
    return await ipcRenderer.invoke('get-usuarios');
  },
  getUsuario: async (usuarioId: number): Promise<Usuario> => {
    return await ipcRenderer.invoke('get-usuario', usuarioId);
  },
  createUsuario: async (usuarioData: Omit<Usuario, 'id' | 'createdAt' | 'updatedAt'>): Promise<Usuario> => {
    return await ipcRenderer.invoke('create-usuario', usuarioData);
  },
  updateUsuario: async (usuarioId: number, usuarioData: Partial<Usuario>): Promise<{ success: boolean, usuario: Usuario }> => {
    return await ipcRenderer.invoke('update-usuario', usuarioId, usuarioData);
  },
  deleteUsuario: async (usuarioId: number): Promise<{ success: boolean }> => {
    return await ipcRenderer.invoke('delete-usuario', usuarioId);
  },
  changePassword: async (
    usuarioId: number,
    currentPassword: string,
    newPassword: string
  ): Promise<{ success: boolean; usuario?: Usuario; message?: string }> => {
    return await ipcRenderer.invoke('change-password', { usuarioId, currentPassword, newPassword });
  },
  getUsuariosPaginated: async (page: number, pageSize: number, filters?: { nickname?: string; nombrePersona?: string; activo?: string | boolean }): Promise<{ items: Usuario[], total: number }> => {
    console.log('Preload.ts sending filters:', JSON.stringify(filters));
    return await ipcRenderer.invoke('get-usuarios-paginated', page, pageSize, filters);
  },

  // Role operations
  getRoles: async (): Promise<Role[]> => {
    return await ipcRenderer.invoke('get-roles');
  },
  getRole: async (roleId: number): Promise<Role> => {
    return await ipcRenderer.invoke('get-role', roleId);
  },
  createRole: async (roleData: Omit<Role, 'id' | 'createdAt' | 'updatedAt'>): Promise<Role> => {
    return await ipcRenderer.invoke('create-role', roleData);
  },
  updateRole: async (roleId: number, roleData: Partial<Role>): Promise<{ success: boolean, role: Role }> => {
    return await ipcRenderer.invoke('update-role', roleId, roleData);
  },
  deleteRole: async (roleId: number): Promise<{ success: boolean }> => {
    return await ipcRenderer.invoke('delete-role', roleId);
  },

  // UsuarioRole operations
  getUsuarioRoles: async (usuarioId: number): Promise<UsuarioRole[]> => {
    return await ipcRenderer.invoke('get-usuario-roles', usuarioId);
  },
  assignRoleToUsuario: async (usuarioId: number, roleId: number): Promise<{ success: boolean, usuarioRole: UsuarioRole }> => {
    return await ipcRenderer.invoke('assign-role-to-usuario', usuarioId, roleId);
  },
  removeRoleFromUsuario: async (usuarioRoleId: number): Promise<{ success: boolean }> => {
    return await ipcRenderer.invoke('remove-role-from-usuario', usuarioRoleId);
  },

  // TipoCliente operations
  getTipoClientes: async (): Promise<TipoCliente[]> => {
    return await ipcRenderer.invoke('get-tipo-clientes');
  },
  getTipoCliente: async (tipoClienteId: number): Promise<TipoCliente> => {
    return await ipcRenderer.invoke('get-tipo-cliente', tipoClienteId);
  },
  createTipoCliente: async (tipoClienteData: Omit<TipoCliente, 'id' | 'createdAt' | 'updatedAt'>): Promise<TipoCliente> => {
    return await ipcRenderer.invoke('create-tipo-cliente', tipoClienteData);
  },
  updateTipoCliente: async (tipoClienteId: number, tipoClienteData: Partial<TipoCliente>): Promise<{ success: boolean, tipoCliente: TipoCliente }> => {
    return await ipcRenderer.invoke('update-tipo-cliente', tipoClienteId, tipoClienteData);
  },
  deleteTipoCliente: async (tipoClienteId: number): Promise<{ success: boolean }> => {
    return await ipcRenderer.invoke('delete-tipo-cliente', tipoClienteId);
  },

  // Cliente operations
  getClientes: async (filters?: {
    nombre?: string;
    ruc?: string;
    tipoClienteId?: number;
    activo?: boolean;
    conCredito?: boolean;
  }): Promise<Cliente[]> => {
    return await ipcRenderer.invoke('get-clientes', filters);
  },
  getClientesPaginated: async (params?: {
    id?: number;
    termino?: string;
    page?: number;
    pageSize?: number;
    activo?: boolean;
    soloCredito?: boolean;
  }): Promise<{ items: Cliente[]; total: number }> => {
    return await ipcRenderer.invoke('get-clientes-paginated', params);
  },
  getCliente: async (clienteId: number): Promise<Cliente> => {
    return await ipcRenderer.invoke('get-cliente', clienteId);
  },
  createCliente: async (clienteData: Omit<Cliente, 'id' | 'createdAt' | 'updatedAt'>): Promise<Cliente> => {
    return await ipcRenderer.invoke('create-cliente', clienteData);
  },
  updateCliente: async (clienteId: number, clienteData: Partial<Cliente>): Promise<{ success: boolean, cliente: Cliente }> => {
    return await ipcRenderer.invoke('update-cliente', clienteId, clienteData);
  },
  deleteCliente: async (clienteId: number): Promise<{ success: boolean }> => {
    return await ipcRenderer.invoke('delete-cliente', clienteId);
  },

  // Profile image operations
  saveProfileImage: async (base64Data: string, fileName: string): Promise<{ success: boolean, imageUrl: string }> => {
    return await ipcRenderer.invoke('save-profile-image', { base64Data, fileName });
  },
  deleteProfileImage: async (imageUrl: string): Promise<{ success: boolean }> => {
    return await ipcRenderer.invoke('delete-profile-image', imageUrl);
  },

  // === Generic files API (sirve cualquier carpeta `userData/<X>/`) ===
  saveFile: async (input: { carpeta: string; base64: string; fileName: string; generateThumbnails?: boolean }): Promise<any> => {
    return await ipcRenderer.invoke('save-file', input);
  },
  deleteFile: async (url: string): Promise<{ ok: boolean }> => {
    return await ipcRenderer.invoke('delete-file', { url });
  },
  readFileBase64: async (url: string): Promise<{ base64: string; mimeType: string }> => {
    return await ipcRenderer.invoke('read-file-base64', { url });
  },
  openFileWithSystem: async (url: string): Promise<{ ok: boolean; error?: string }> => {
    return await ipcRenderer.invoke('open-file-with-system', { url });
  },
  openBase64File: async (base64: string, fileName: string): Promise<{ ok: boolean; error?: string }> => {
    return await ipcRenderer.invoke('open-base64-file', { base64, fileName });
  },

  // === Subida por QR (emparejamiento con la PWA mobile) ===
  qrUploadCreateSession: async (input: { carpeta: string; accept?: string; maxSizeMB?: number }): Promise<any> => {
    return await ipcRenderer.invoke('qr-upload-create-session', input);
  },
  qrUploadEnableRemote: async (sessionId: string): Promise<any> => {
    return await ipcRenderer.invoke('qr-upload-enable-remote', { sessionId });
  },
  qrUploadPoll: async (sessionId: string): Promise<any> => {
    return await ipcRenderer.invoke('qr-upload-poll', { sessionId });
  },
  qrUploadClose: async (sessionId: string): Promise<any> => {
    return await ipcRenderer.invoke('qr-upload-close', { sessionId });
  },

  // === Adjuntos polimorficos ===
  getAdjuntos: async (params: { entidadTipo: string; entidadId: number; tipo?: string }): Promise<any[]> => {
    return await ipcRenderer.invoke('get-adjuntos', params);
  },
  getAdjuntoById: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-adjunto-by-id', id);
  },
  createAdjunto: async (data: { entidadTipo: string; entidadId: number; tipo?: string; archivoUrl: string; nombreArchivo: string; mimeType?: string; tamanoBytes?: number; observacion?: string }): Promise<any> => {
    return await ipcRenderer.invoke('create-adjunto', data);
  },
  updateAdjunto: async (id: number, data: { tipo?: string; observacion?: string }): Promise<any> => {
    return await ipcRenderer.invoke('update-adjunto', id, data);
  },
  deleteAdjunto: async (id: number): Promise<{ success: boolean; message?: string }> => {
    return await ipcRenderer.invoke('delete-adjunto', id);
  },

  // Utility functions
  on: (channel: string, callback: (data: any) => void): void => {
    // Deliberately strip event as it includes `sender`
    ipcRenderer.on(channel, (_event: any, data: any) => callback(data));
  },

  // Moneda methods
  getMonedas: async (): Promise<Moneda[]> => {
    return await ipcRenderer.invoke('get-monedas');
  },
  getMoneda: async (monedaId: number): Promise<Moneda> => {
    return await ipcRenderer.invoke('get-moneda', monedaId);
  },
  getMonedaPrincipal: async (): Promise<Moneda> => {
    return await ipcRenderer.invoke('get-moneda-principal');
  },
  createMoneda: async (monedaData: any): Promise<Moneda> => {
    return await ipcRenderer.invoke('create-moneda', monedaData);
  },
  updateMoneda: async (monedaId: number, monedaData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-moneda', monedaId, monedaData);
  },
  deleteMoneda: async (monedaId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-moneda', monedaId);
  },
  // TipoPrecio methods
  getTiposPrecio: async (): Promise<TipoPrecio[]> => {
    return await ipcRenderer.invoke('get-tipo-precios');
  },
  getTipoPrecio: async (tipoPrecioId: number): Promise<TipoPrecio> => {
    return await ipcRenderer.invoke('get-tipo-precio', tipoPrecioId);
  },
  createTipoPrecio: async (tipoPrecioData: any): Promise<TipoPrecio> => {
    return await ipcRenderer.invoke('create-tipo-precio', tipoPrecioData);
  },
  updateTipoPrecio: async (tipoPrecioId: number, tipoPrecioData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-tipo-precio', tipoPrecioId, tipoPrecioData);
  },
  deleteTipoPrecio: async (tipoPrecioId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-tipo-precio', tipoPrecioId);
  },
  // MonedaBillete methods
  getMonedasBilletes: async () => {
    return await ipcRenderer.invoke('get-monedas-billetes');
  },
  getMonedaBillete: async (monedaBilleteId: number) => {
    return await ipcRenderer.invoke('get-moneda-billete', monedaBilleteId);
  },
  createMonedaBillete: async (monedaBilleteData: any) => {
    return await ipcRenderer.invoke('create-moneda-billete', monedaBilleteData);
  },
  updateMonedaBillete: async (monedaBilleteId: number, monedaBilleteData: any) => {
    return await ipcRenderer.invoke('update-moneda-billete', monedaBilleteId, monedaBilleteData);
  },
  deleteMonedaBillete: async (monedaBilleteId: number) => {
    return await ipcRenderer.invoke('delete-moneda-billete', monedaBilleteId);
  },

  // Conteo methods
  getConteos: async () => {
    return await ipcRenderer.invoke('get-conteos');
  },
  getConteo: async (conteoId: number) => {
    return await ipcRenderer.invoke('get-conteo', conteoId);
  },
  createConteo: async (conteoData: any) => {
    return await ipcRenderer.invoke('create-conteo', conteoData);
  },
  updateConteo: async (conteoId: number, conteoData: any) => {
    return await ipcRenderer.invoke('update-conteo', conteoId, conteoData);
  },
  deleteConteo: async (conteoId: number) => {
    return await ipcRenderer.invoke('delete-conteo', conteoId);
  },

  // ConteoDetalle methods
  getConteoDetalles: async (conteoId: number) => {
    return await ipcRenderer.invoke('get-conteo-detalles', conteoId);
  },
  getConteoDetalle: async (conteoDetalleId: number) => {
    return await ipcRenderer.invoke('get-conteo-detalle', conteoDetalleId);
  },
  createConteoDetalle: async (conteoDetalleData: any) => {
    return await ipcRenderer.invoke('create-conteo-detalle', conteoDetalleData);
  },
  updateConteoDetalle: async (conteoDetalleId: number, conteoDetalleData: any) => {
    return await ipcRenderer.invoke('update-conteo-detalle', conteoDetalleId, conteoDetalleData);
  },
  deleteConteoDetalle: async (conteoDetalleId: number) => {
    return await ipcRenderer.invoke('delete-conteo-detalle', conteoDetalleId);
  },

  // Dispositivo methods
  getDispositivos: async () => {
    return await ipcRenderer.invoke('get-dispositivos');
  },
  getDispositivo: async (dispositivoId: number) => {
    return await ipcRenderer.invoke('get-dispositivo', dispositivoId);
  },
  createDispositivo: async (dispositivoData: any) => {
    return await ipcRenderer.invoke('create-dispositivo', dispositivoData);
  },
  updateDispositivo: async (dispositivoId: number, dispositivoData: any) => {
    return await ipcRenderer.invoke('update-dispositivo', dispositivoId, dispositivoData);
  },
  deleteDispositivo: async (dispositivoId: number) => {
    return await ipcRenderer.invoke('delete-dispositivo', dispositivoId);
  },

  // Caja methods
  getCajas: async () => {
    return await ipcRenderer.invoke('get-cajas');
  },
  getCaja: async (cajaId: number) => {
    return await ipcRenderer.invoke('get-caja', cajaId);
  },
  getCajaByDispositivo: async (dispositivoId: number) => {
    return await ipcRenderer.invoke('get-caja-by-dispositivo', dispositivoId);
  },
  createCaja: async (cajaData: any) => {
    return await ipcRenderer.invoke('create-caja', cajaData);
  },
  updateCaja: async (cajaId: number, cajaData: any) => {
    return await ipcRenderer.invoke('update-caja', cajaId, cajaData);
  },
  deleteCaja: async (cajaId: number) => {
    return await ipcRenderer.invoke('delete-caja', cajaId);
  },
  getCajaAbiertaByUsuario: async () => {
    return await ipcRenderer.invoke('get-caja-abierta-by-usuario');
  },
  getCajasAbiertas: async () => {
    return await ipcRenderer.invoke('get-cajas-abiertas');
  },

  // CajaMoneda methods
  getCajasMonedas: () => ipcRenderer.invoke('get-cajas-monedas'),
  getCajaMoneda: (cajaMonedaId: number) => ipcRenderer.invoke('get-caja-moneda', cajaMonedaId),
  createCajaMoneda: (cajaMonedaData: Partial<CajaMoneda>) => ipcRenderer.invoke('create-caja-moneda', cajaMonedaData),
  updateCajaMoneda: (cajaMonedaId: number, cajaMonedaData: Partial<CajaMoneda>) => ipcRenderer.invoke('update-caja-moneda', cajaMonedaId, cajaMonedaData),
  deleteCajaMoneda: (cajaMonedaId: number) => ipcRenderer.invoke('delete-caja-moneda', cajaMonedaId),
  saveCajasMonedas: (updates: any[]) => ipcRenderer.invoke('save-cajas-monedas', updates),

  // MonedaCambio methods
  getMonedasCambio: async () => {
    return await ipcRenderer.invoke('get-monedas-cambio');
  },
  getMonedasCambioByMonedaOrigen: async (monedaOrigenId: number) => {
    return await ipcRenderer.invoke('get-monedas-cambio-by-moneda-origen', monedaOrigenId);
  },
  getMonedaCambio: async (monedaCambioId: number) => {
    return await ipcRenderer.invoke('get-moneda-cambio', monedaCambioId);
  },
  createMonedaCambio: async (monedaCambioData: any) => {
    return await ipcRenderer.invoke('create-moneda-cambio', monedaCambioData);
  },
  updateMonedaCambio: async (monedaCambioId: number, monedaCambioData: any) => {
    return await ipcRenderer.invoke('update-moneda-cambio', monedaCambioId, monedaCambioData);
  },
  deleteMonedaCambio: async (monedaCambioId: number) => {
    return await ipcRenderer.invoke('delete-moneda-cambio', monedaCambioId);
  },
  getMonedaCambioByMonedaPrincipal: async () => {
    return await ipcRenderer.invoke('get-moneda-cambio-by-moneda-principal');
  },
  getValorEnMonedaPrincipal: async (monedaId: number, valor: number) => {
    return await ipcRenderer.invoke('get-valor-en-moneda-principal', monedaId, valor);
  },

  // Proveedor methods
  getProveedores: async () => {
    return await ipcRenderer.invoke('getProveedores');
  },
  getProveedor: async (proveedorId: number) => {
    return await ipcRenderer.invoke('getProveedor', proveedorId);
  },
  createProveedor: async (proveedorData: Partial<Proveedor>) => {
    return await ipcRenderer.invoke('createProveedor', proveedorData);
  },
  updateProveedor: async (proveedorId: number, proveedorData: Partial<Proveedor>) => {
    return await ipcRenderer.invoke('updateProveedor', proveedorId, proveedorData);
  },
  deleteProveedor: async (proveedorId: number) => {
    return await ipcRenderer.invoke('deleteProveedor', proveedorId);
  },

  // Compra methods
  getCompras: async () => {
    return await ipcRenderer.invoke('getCompras');
  },
  getCompra: async (compraId: number) => {
    return await ipcRenderer.invoke('getCompra', compraId);
  },
  createCompra: async (compraData: any) => {
    return await ipcRenderer.invoke('createCompra', compraData);
  },
  updateCompra: async (compraId: number, compraData: any) => {
    return await ipcRenderer.invoke('updateCompra', compraId, compraData);
  },
  deleteCompra: async (compraId: number) => {
    return await ipcRenderer.invoke('deleteCompra', compraId);
  },

  // Compra workflow (borrador, finalizar, anular)
  getComprasPaginado: async (params: any) => {
    return await ipcRenderer.invoke('get-compras-paginado', params);
  },
  createCompraBorrador: async (data: any) => {
    return await ipcRenderer.invoke('create-compra-borrador', data);
  },
  updateCompraBorrador: async (id: number, data: any) => {
    return await ipcRenderer.invoke('update-compra-borrador', id, data);
  },
  finalizarCompra: async (id: number, payload: any) => {
    return await ipcRenderer.invoke('finalizar-compra', id, payload);
  },
  crearCompraSimplificada: async (payload: any) => {
    return await ipcRenderer.invoke('crear-compra-simplificada', payload);
  },
  anularCompra: async (id: number, motivo: string) => {
    return await ipcRenderer.invoke('anular-compra', id, motivo);
  },

  // CompraDetalle methods
  getCompraDetalles: async (compraId: number) => {
    return await ipcRenderer.invoke('getCompraDetalles', compraId);
  },
  createCompraDetalle: async (detalleData: any) => {
    return await ipcRenderer.invoke('createCompraDetalle', detalleData);
  },
  updateCompraDetalle: async (detalleId: number, detalleData: any) => {
    return await ipcRenderer.invoke('updateCompraDetalle', detalleId, detalleData);
  },
  deleteCompraDetalle: async (detalleId: number) => {
    return await ipcRenderer.invoke('deleteCompraDetalle', detalleId);
  },

  // Pago methods
  getPagos: async () => {
    return await ipcRenderer.invoke('getPagos');
  },
  getPago: async (pagoId: number) => {
    return await ipcRenderer.invoke('getPago', pagoId);
  },
  createPago: async (pagoData: any) => {
    return await ipcRenderer.invoke('createPago', pagoData);
  },
  updatePago: async (pagoId: number, pagoData: any) => {
    return await ipcRenderer.invoke('updatePago', pagoId, pagoData);
  },
  deletePago: async (pagoId: number) => {
    return await ipcRenderer.invoke('deletePago', pagoId);
  },

  // PagoDetalle methods
  getPagoDetalles: async (pagoId: number) => {
    return await ipcRenderer.invoke('getPagoDetalles', pagoId);
  },
  createPagoDetalle: async (detalleData: any) => {
    return await ipcRenderer.invoke('createPagoDetalle', detalleData);
  },
  updatePagoDetalle: async (detalleId: number, detalleData: any) => {
    return await ipcRenderer.invoke('updatePagoDetalle', detalleId, detalleData);
  },
  deletePagoDetalle: async (detalleId: number) => {
    return await ipcRenderer.invoke('deletePagoDetalle', detalleId);
  },

  // ProveedorProducto methods
  getProveedorProductos: async (proveedorId: number) => {
    return await ipcRenderer.invoke('getProveedorProductos', proveedorId);
  },
  getProveedorProducto: async (proveedorProductoId: number) => {
    return await ipcRenderer.invoke('getProveedorProducto', proveedorProductoId);
  },
  createProveedorProducto: async (proveedorProductoData: any) => {
    return await ipcRenderer.invoke('createProveedorProducto', proveedorProductoData);
  },
  updateProveedorProducto: async (proveedorProductoId: number, proveedorProductoData: any) => {
    return await ipcRenderer.invoke('updateProveedorProducto', proveedorProductoId, proveedorProductoData);
  },
  deleteProveedorProducto: async (proveedorProductoId: number) => {
    return await ipcRenderer.invoke('deleteProveedorProducto', proveedorProductoId);
  },
  getProveedorProductosPaginado: async (params: any) => {
    return await ipcRenderer.invoke('getProveedorProductosPaginado', params);
  },
  getUltimasComprasProducto: async (params: any) => {
    return await ipcRenderer.invoke('getUltimasComprasProducto', params);
  },
  getUltimoCostoProducto: async (params: any) => {
    return await ipcRenderer.invoke('getUltimoCostoProducto', params);
  },

  // System information
  getSystemMacAddress: () => ipcRenderer.invoke('get-system-mac-address'),

  // FormasPago methods
  getFormasPago: async (): Promise<FormasPago[]> => {
    return await ipcRenderer.invoke('getFormasPago');
  },
  getFormaPago: async (formaPagoId: number): Promise<FormasPago> => {
    return await ipcRenderer.invoke('getFormaPago', formaPagoId);
  },
  createFormaPago: async (formaPagoData: Partial<FormasPago>): Promise<FormasPago> => {
    return await ipcRenderer.invoke('createFormaPago', formaPagoData);
  },
  updateFormaPago: async (formaPagoId: number, formaPagoData: Partial<FormasPago>): Promise<FormasPago> => {
    return await ipcRenderer.invoke('updateFormaPago', formaPagoId, formaPagoData);
  },
  deleteFormaPago: async (formaPagoId: number): Promise<boolean> => {
    return await ipcRenderer.invoke('deleteFormaPago', formaPagoId);
  },
  updateFormasPagoOrder: async (updates: { id: number, orden: number }[]) => {
    return await ipcRenderer.invoke('updateFormasPagoOrder', updates);
  },

  // PrecioDelivery methods
  getPreciosDelivery: async (): Promise<PrecioDelivery[]> => {
    return await ipcRenderer.invoke('getPreciosDelivery');
  },
  getPrecioDelivery: async (precioDeliveryId: number): Promise<PrecioDelivery> => {
    return await ipcRenderer.invoke('getPrecioDelivery', precioDeliveryId);
  },
  createPrecioDelivery: async (precioDeliveryData: Partial<PrecioDelivery>): Promise<PrecioDelivery> => {
    return await ipcRenderer.invoke('createPrecioDelivery', precioDeliveryData);
  },
  updatePrecioDelivery: async (precioDeliveryId: number, precioDeliveryData: Partial<PrecioDelivery>): Promise<any> => {
    return await ipcRenderer.invoke('updatePrecioDelivery', precioDeliveryId, precioDeliveryData);
  },
  deletePrecioDelivery: async (precioDeliveryId: number): Promise<any> => {
    return await ipcRenderer.invoke('deletePrecioDelivery', precioDeliveryId);
  },

  // Delivery methods
  getDeliveries: async (): Promise<Delivery[]> => {
    return await ipcRenderer.invoke('getDeliveries');
  },
  getDeliveriesByEstado: async (estado: DeliveryEstado): Promise<Delivery[]> => {
    return await ipcRenderer.invoke('getDeliveriesByEstado', estado);
  },
  getDelivery: async (deliveryId: number): Promise<Delivery> => {
    return await ipcRenderer.invoke('getDelivery', deliveryId);
  },
  createDelivery: async (deliveryData: Partial<Delivery>): Promise<Delivery> => {
    return await ipcRenderer.invoke('createDelivery', deliveryData);
  },
  updateDelivery: async (deliveryId: number, deliveryData: Partial<Delivery>): Promise<any> => {
    return await ipcRenderer.invoke('updateDelivery', deliveryId, deliveryData);
  },
  deleteDelivery: async (deliveryId: number): Promise<any> => {
    return await ipcRenderer.invoke('deleteDelivery', deliveryId);
  },

  // Delivery del PdV — maquina de estados y operaciones transaccionales.
  // Los CRUD genericos de arriba quedan para lectura y datos sueltos: el
  // estado, la cancelacion y el alta van SIEMPRE por estos canales.
  comandaItemsListos: async (params: { ventaId: number; ventaItemIds: number[] }): Promise<any> => {
    return await ipcRenderer.invoke('comanda-items-listos', params);
  },
  reimprimirComandaItemModificado: async (params: { ventaId: number; ventaItemIds: number[] }): Promise<any> => {
    return await ipcRenderer.invoke('reimprimir-comanda-item-modificado', params);
  },
  deliveryListarPdv: async (cajaId: number, filtros?: any): Promise<{ data: any[]; total: number }> => {
    return await ipcRenderer.invoke('delivery-listar-pdv', cajaId, filtros);
  },
  deliveryListarRepartidores: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('delivery-listar-repartidores');
  },
  deliveryCrear: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('delivery-crear', payload);
  },
  deliveryActualizarDatos: async (deliveryId: number, payload: any): Promise<any> => {
    return await ipcRenderer.invoke('delivery-actualizar-datos', deliveryId, payload);
  },
  deliveryCambiarEstado: async (deliveryId: number, nuevoEstado: string, opts?: any): Promise<any> => {
    return await ipcRenderer.invoke('delivery-cambiar-estado', deliveryId, nuevoEstado, opts);
  },
  deliveryAsignarRepartidor: async (deliveryId: number, funcionarioId: number | null): Promise<any> => {
    return await ipcRenderer.invoke('delivery-asignar-repartidor', deliveryId, funcionarioId);
  },
  deliveryCancelar: async (deliveryId: number, motivo: string, decisionPago?: any): Promise<any> => {
    return await ipcRenderer.invoke('delivery-cancelar', deliveryId, motivo, decisionPago);
  },
  deliveryConvertirModo: async (deliveryId: number, payload: any): Promise<any> => {
    return await ipcRenderer.invoke('delivery-convertir-modo', deliveryId, payload);
  },
  deliveryImprimirTicket: async (deliveryId: number, printerId?: number): Promise<any> => {
    return await ipcRenderer.invoke('delivery-imprimir-ticket', deliveryId, printerId);
  },
  getDeliveriesByCaja: async (cajaId: number, filtros?: any): Promise<{ data: any[], total: number }> => {
    return await ipcRenderer.invoke('getDeliveriesByCaja', cajaId, filtros);
  },
  buscarClientePorTelefono: async (telefono: string): Promise<any> => {
    return await ipcRenderer.invoke('buscar-cliente-por-telefono', telefono);
  },
  buscarClientesPorTelefono: async (telefono: string): Promise<any[]> => {
    return await ipcRenderer.invoke('buscar-clientes-por-telefono', telefono);
  },
  crearClienteRapido: async (data: { telefono: string; nombre?: string; direccion?: string }): Promise<any> => {
    return await ipcRenderer.invoke('crear-cliente-rapido', data);
  },

  // Cerrar ventas abiertas de una mesa
  cerrarVentasAbiertasMesa: async (mesaId: number, estado: string, opts?: { validarDispositivoCaja?: boolean }): Promise<number> => {
    return await ipcRenderer.invoke('cerrarVentasAbiertasMesa', mesaId, estado, opts);
  },

  // Venta methods
  getVentas: async (): Promise<Venta[]> => {
    return await ipcRenderer.invoke('getVentas');
  },
  getBuffetMetricas: async (filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-buffet-metricas', filtros);
  },
  getVentasByDateRange: async (desde: string, hasta: string, filtros?: any): Promise<Venta[]> => {
    return await ipcRenderer.invoke('getVentasByDateRange', desde, hasta, filtros);
  },
  getVentasByCaja: async (cajaId: number): Promise<Venta[]> => {
    return await ipcRenderer.invoke('getVentasByCaja', cajaId);
  },
  getResumenCaja: async (cajaId: number): Promise<any> => {
    return await ipcRenderer.invoke('getResumenCaja', cajaId);
  },
  getVentasTotalByCaja: async (cajaId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('getVentasTotalByCaja', cajaId);
  },
  getVentasByEstado: async (estado: VentaEstado): Promise<Venta[]> => {
    return await ipcRenderer.invoke('getVentasByEstado', estado);
  },
  getVenta: async (ventaId: number): Promise<Venta> => {
    return await ipcRenderer.invoke('getVenta', ventaId);
  },
  createVenta: async (ventaData: Partial<Venta>): Promise<Venta> => {
    return await ipcRenderer.invoke('createVenta', ventaData);
  },
  updateVenta: async (ventaId: number, ventaData: Partial<Venta>): Promise<any> => {
    return await ipcRenderer.invoke('updateVenta', ventaId, ventaData);
  },
  deleteVenta: async (ventaId: number): Promise<any> => {
    return await ipcRenderer.invoke('deleteVenta', ventaId);
  },

  // VentaItem methods
  getVentaItems: async (ventaId: number): Promise<VentaItem[]> => {
    return await ipcRenderer.invoke('getVentaItems', ventaId);
  },
  getVentaItem: async (ventaItemId: number): Promise<VentaItem> => {
    return await ipcRenderer.invoke('getVentaItem', ventaItemId);
  },
  createVentaItem: async (ventaItemData: Partial<VentaItem>): Promise<VentaItem> => {
    return await ipcRenderer.invoke('createVentaItem', ventaItemData);
  },
  updateVentaItem: async (ventaItemId: number, ventaItemData: Partial<VentaItem>): Promise<any> => {
    return await ipcRenderer.invoke('updateVentaItem', ventaItemId, ventaItemData);
  },
  deleteVentaItem: async (ventaItemId: number): Promise<any> => {
    return await ipcRenderer.invoke('deleteVentaItem', ventaItemId);
  },

  // VentaItemObservacion methods
  getObservacionesByVentaItem: async (ventaItemId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('getObservacionesByVentaItem', ventaItemId);
  },
  createVentaItemObservacion: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('createVentaItemObservacion', data);
  },
  deleteVentaItemObservacion: async (id: number): Promise<boolean> => {
    return await ipcRenderer.invoke('deleteVentaItemObservacion', id);
  },

  // VentaItemAdicional methods
  getVentaItemAdicionales: async (ventaItemId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('getVentaItemAdicionales', ventaItemId);
  },
  createVentaItemAdicional: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('createVentaItemAdicional', data);
  },
  deleteVentaItemAdicional: async (id: number): Promise<boolean> => {
    return await ipcRenderer.invoke('deleteVentaItemAdicional', id);
  },

  // VentaItemIngredienteModificacion methods
  getVentaItemIngredienteModificaciones: async (ventaItemId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('getVentaItemIngredienteModificaciones', ventaItemId);
  },
  createVentaItemIngredienteModificacion: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('createVentaItemIngredienteModificacion', data);
  },
  deleteVentaItemIngredienteModificacion: async (id: number): Promise<boolean> => {
    return await ipcRenderer.invoke('deleteVentaItemIngredienteModificacion', id);
  },

  // VentaItemSabor methods (multi-sabor / variaciones)
  createVentaItemSabor: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('createVentaItemSabor', data);
  },
  getVentaItemSabores: async (ventaItemId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('getVentaItemSabores', ventaItemId);
  },
  deleteVentaItemSaboresByItem: async (ventaItemId: number): Promise<any> => {
    return await ipcRenderer.invoke('deleteVentaItemSaboresByItem', ventaItemId);
  },

  // PdvGrupoCategoria methods
  getPdvGrupoCategorias: async (): Promise<PdvGrupoCategoria[]> => {
    return await ipcRenderer.invoke('getPdvGrupoCategorias');
  },
  getPdvGrupoCategoria: async (grupoCategoriaId: number): Promise<PdvGrupoCategoria> => {
    return await ipcRenderer.invoke('getPdvGrupoCategoria', grupoCategoriaId);
  },
  createPdvGrupoCategoria: async (grupoCategoriaData: Partial<PdvGrupoCategoria>): Promise<PdvGrupoCategoria> => {
    return await ipcRenderer.invoke('createPdvGrupoCategoria', grupoCategoriaData);
  },
  updatePdvGrupoCategoria: async (grupoCategoriaId: number, grupoCategoriaData: Partial<PdvGrupoCategoria>): Promise<any> => {
    return await ipcRenderer.invoke('updatePdvGrupoCategoria', grupoCategoriaId, grupoCategoriaData);
  },
  deletePdvGrupoCategoria: async (grupoCategoriaId: number): Promise<any> => {
    return await ipcRenderer.invoke('deletePdvGrupoCategoria', grupoCategoriaId);
  },

  // PdvCategoria methods
  getPdvCategorias: async (): Promise<PdvCategoria[]> => {
    return await ipcRenderer.invoke('getPdvCategorias');
  },
  getPdvCategoriasByGrupo: async (grupoId: number): Promise<PdvCategoria[]> => {
    return await ipcRenderer.invoke('getPdvCategoriasByGrupo', grupoId);
  },
  getPdvCategoria: async (categoriaId: number): Promise<PdvCategoria> => {
    return await ipcRenderer.invoke('getPdvCategoria', categoriaId);
  },
  createPdvCategoria: async (categoriaData: Partial<PdvCategoria>): Promise<PdvCategoria> => {
    return await ipcRenderer.invoke('createPdvCategoria', categoriaData);
  },
  updatePdvCategoria: async (categoriaId: number, categoriaData: Partial<PdvCategoria>): Promise<any> => {
    return await ipcRenderer.invoke('updatePdvCategoria', categoriaId, categoriaData);
  },
  deletePdvCategoria: async (categoriaId: number): Promise<any> => {
    return await ipcRenderer.invoke('deletePdvCategoria', categoriaId);
  },

  // PdvCategoriaItem methods
  getPdvCategoriaItems: async (categoriaId: number): Promise<PdvCategoriaItem[]> => {
    return await ipcRenderer.invoke('getPdvCategoriaItems', categoriaId);
  },
  getPdvCategoriaItemsByCategoria: async (categoriaId: number): Promise<PdvCategoriaItem[]> => {
    return await ipcRenderer.invoke('getPdvCategoriaItemsByCategoria', categoriaId);
  },
  getPdvCategoriaItem: async (categoriaItemId: number): Promise<PdvCategoriaItem> => {
    return await ipcRenderer.invoke('getPdvCategoriaItem', categoriaItemId);
  },
  createPdvCategoriaItem: async (categoriaItemData: Partial<PdvCategoriaItem>): Promise<PdvCategoriaItem> => {
    return await ipcRenderer.invoke('createPdvCategoriaItem', categoriaItemData);
  },
  updatePdvCategoriaItem: async (categoriaItemId: number, categoriaItemData: Partial<PdvCategoriaItem>): Promise<any> => {
    return await ipcRenderer.invoke('updatePdvCategoriaItem', categoriaItemId, categoriaItemData);
  },
  deletePdvCategoriaItem: async (categoriaItemId: number): Promise<any> => {
    return await ipcRenderer.invoke('deletePdvCategoriaItem', categoriaItemId);
  },

  //PdvItemProducto methods
  getPdvItemProductos: async (itemProductoId: number): Promise<PdvItemProducto[]> => {
    return await ipcRenderer.invoke('getPdvItemProductos', itemProductoId);
  },
  getPdvItemProducto: async (itemProductoId: number): Promise<PdvItemProducto> => {
    return await ipcRenderer.invoke('getPdvItemProducto', itemProductoId);
  },
  createPdvItemProducto: async (itemProductoData: Partial<PdvItemProducto>): Promise<PdvItemProducto> => {
    return await ipcRenderer.invoke('createPdvItemProducto', itemProductoData);
  },
  updatePdvItemProducto: async (itemProductoId: number, itemProductoData: Partial<PdvItemProducto>): Promise<any> => {
    return await ipcRenderer.invoke('updatePdvItemProducto', itemProductoId, itemProductoData);
  },
  deletePdvItemProducto: async (itemProductoId: number): Promise<any> => {
    return await ipcRenderer.invoke('deletePdvItemProducto', itemProductoId);
  },

  // PDV Config methods
  getPdvConfig: () => ipcRenderer.invoke('getPdvConfig'),
  createPdvConfig: (data: Partial<PdvConfig>) => ipcRenderer.invoke('createPdvConfig', data),
  updatePdvConfig: (id: number, data: Partial<PdvConfig>) => ipcRenderer.invoke('updatePdvConfig', id, data),

  // Reserva methods
  getReservas: async (): Promise<Reserva[]> => {
    return await ipcRenderer.invoke('getReservas');
  },
  getReservasActivas: async (): Promise<Reserva[]> => {
    return await ipcRenderer.invoke('getReservasActivas');
  },
  getReserva: async (id: number): Promise<Reserva> => {
    return await ipcRenderer.invoke('getReserva', id);
  },
  createReserva: async (data: Partial<Reserva>): Promise<Reserva> => {
    return await ipcRenderer.invoke('createReserva', data);
  },
  updateReserva: async (id: number, data: Partial<Reserva>): Promise<Reserva> => {
    return await ipcRenderer.invoke('updateReserva', id, data);
  },
  deleteReserva: async (id: number): Promise<boolean> => {
    return await ipcRenderer.invoke('deleteReserva', id);
  },

  // PdvMesa methods
  getPdvMesas: async (): Promise<PdvMesa[]> => {
    return await ipcRenderer.invoke('getPdvMesas');
  },
  getPdvMesasActivas: async (): Promise<PdvMesa[]> => {
    return await ipcRenderer.invoke('getPdvMesasActivas');
  },
  getPdvMesasDisponibles: async (): Promise<PdvMesa[]> => {
    return await ipcRenderer.invoke('getPdvMesasDisponibles');
  },
  getPdvMesasBySector: async (sectorId: number): Promise<PdvMesa[]> => {
    return await ipcRenderer.invoke('getPdvMesasBySector', sectorId);
  },
  getPdvMesa: async (id: number): Promise<PdvMesa> => {
    return await ipcRenderer.invoke('getPdvMesa', id);
  },
  createPdvMesa: async (data: Partial<PdvMesa>): Promise<PdvMesa> => {
    return await ipcRenderer.invoke('createPdvMesa', data);
  },
  createBatchPdvMesas: async (batchData: Partial<PdvMesa>[]): Promise<PdvMesa[]> => {
    return await ipcRenderer.invoke('createBatchPdvMesas', batchData);
  },
  updatePdvMesa: async (id: number, data: Partial<PdvMesa>): Promise<PdvMesa> => {
    return await ipcRenderer.invoke('updatePdvMesa', id, data);
  },

  // Cambia SOLO el estado de una mesa (ocupar/liberar). Va aparte de
  // updatePdvMesa porque ese es el ABM y exige un permiso de configuracion.
  setPdvMesaEstado: async (mesaId: number, estado: string): Promise<any> => {
    return await ipcRenderer.invoke('set-pdv-mesa-estado', mesaId, estado);
  },
  transferirVentaPdv: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('transferir-venta-pdv', payload);
  },
  deletePdvMesa: async (id: number): Promise<boolean> => {
    return await ipcRenderer.invoke('deletePdvMesa', id);
  },

  // Sector methods
  getSectores: async (tipo?: string): Promise<Sector[]> => {
    return await ipcRenderer.invoke('getSectores', tipo);
  },
  getSectoresActivos: async (tipo?: string): Promise<Sector[]> => {
    return await ipcRenderer.invoke('getSectoresActivos', tipo);
  },
  getSector: async (id: number): Promise<Sector> => {
    return await ipcRenderer.invoke('getSector', id);
  },
  createSector: async (data: Partial<Sector>): Promise<Sector> => {
    return await ipcRenderer.invoke('createSector', data);
  },
  updateSector: async (id: number, data: Partial<Sector>): Promise<Sector> => {
    return await ipcRenderer.invoke('updateSector', id, data);
  },
  deleteSector: async (id: number): Promise<boolean> => {
    return await ipcRenderer.invoke('deleteSector', id);
  },

  // Comanda methods (tarjetas de cuenta individual)
  getComandas: async (): Promise<Comanda[]> => {
    return await ipcRenderer.invoke('getComandas');
  },
  getComandasActivas: async (): Promise<Comanda[]> => {
    return await ipcRenderer.invoke('getComandasActivas');
  },
  getComandasByMesa: async (mesaId: number): Promise<Comanda[]> => {
    return await ipcRenderer.invoke('getComandasByMesa', mesaId);
  },
  getComanda: async (id: number): Promise<Comanda> => {
    return await ipcRenderer.invoke('getComanda', id);
  },
  createComanda: async (data: Partial<Comanda>): Promise<Comanda> => {
    return await ipcRenderer.invoke('createComanda', data);
  },
  updateComanda: async (id: number, data: Partial<Comanda>): Promise<Comanda> => {
    return await ipcRenderer.invoke('updateComanda', id, data);
  },
  deleteComanda: async (id: number): Promise<boolean> => {
    return await ipcRenderer.invoke('deleteComanda', id);
  },
  getComandasDisponibles: async (): Promise<Comanda[]> => {
    return await ipcRenderer.invoke('getComandasDisponibles');
  },
  getComandasOcupadas: async (): Promise<Comanda[]> => {
    return await ipcRenderer.invoke('getComandasOcupadas');
  },
  getComandasBySector: async (sectorId: number): Promise<Comanda[]> => {
    return await ipcRenderer.invoke('getComandasBySector', sectorId);
  },
  abrirComanda: async (comandaId: number, data: { mesaId?: number, sectorId?: number, observacion?: string }): Promise<Comanda> => {
    return await ipcRenderer.invoke('abrirComanda', comandaId, data);
  },
  cerrarComanda: async (comandaId: number): Promise<Comanda> => {
    return await ipcRenderer.invoke('cerrarComanda', comandaId);
  },
  createBatchComandas: async (batchData: any[]): Promise<Comanda[]> => {
    return await ipcRenderer.invoke('createBatchComandas', batchData);
  },
  getComandaWithVenta: async (comandaId: number): Promise<Comanda | null> => {
    return await ipcRenderer.invoke('getComandaWithVenta', comandaId);
  },

  // New search methods
  searchIngredientes: async (query: string) => {
    return await ipcRenderer.invoke('searchIngredientes', query);
  },
  searchRecetas: async (query: string) => {
    return await ipcRenderer.invoke('searchRecetas', query);
  },

  // CostoPorProducto methods
  getCostosPorProducto: () => ipcRenderer.invoke('getCostosPorProducto'),
  getCostosPorProductoByProducto: (productoId: number) => ipcRenderer.invoke('getCostosPorProductoByProducto', productoId),
  getCostoPorProducto: (id: number) => ipcRenderer.invoke('getCostoPorProducto', id),
  createCostoPorProducto: (data: any) => ipcRenderer.invoke('createCostoPorProducto', data),
  updateCostoPorProducto: (id: number, data: any) => ipcRenderer.invoke('updateCostoPorProducto', id, data),
  deleteCostoPorProducto: (id: number) => ipcRenderer.invoke('deleteCostoPorProducto', id),

  // Observacion methods
  getObservaciones: async (): Promise<Observacion[]> => {
    return await ipcRenderer.invoke('getObservaciones');
  },
  searchObservaciones: async (search: string): Promise<Observacion[]> => {
    return await ipcRenderer.invoke('searchObservaciones', search);
  },
  getObservacion: async (id: number): Promise<Observacion> => {
    return await ipcRenderer.invoke('getObservacion', id);
  },
  createObservacion: async (data: Partial<Observacion>): Promise<Observacion> => {
    return await ipcRenderer.invoke('createObservacion', data);
  },
  updateObservacion: async (id: number, data: Partial<Observacion>): Promise<any> => {
    return await ipcRenderer.invoke('updateObservacion', id, data);
  },
  deleteObservacion: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('deleteObservacion', id);
  },
  getObservacionesByProducto: async (productoId: number): Promise<ProductoObservacion[]> => {
    return await ipcRenderer.invoke('get-observaciones-by-producto', productoId);
  },
  createProductoObservacion: async (data: Partial<ProductoObservacion>): Promise<ProductoObservacion> => {
    return await ipcRenderer.invoke('create-producto-observacion', data);
  },
  deleteProductoObservacion: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-producto-observacion', id);
  },

  // Combo methods
  getComboByProducto: async (productoId: number): Promise<any> => {
    return await ipcRenderer.invoke('getComboByProducto', productoId);
  },
  createCombo: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('createCombo', data);
  },
  updateCombo: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('updateCombo', id, data);
  },
  deleteCombo: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('deleteCombo', id);
  },
  getComboProductos: async (comboId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('getComboProductos', comboId);
  },
  createComboProducto: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('createComboProducto', data);
  },
  updateComboProducto: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('updateComboProducto', id, data);
  },
  deleteComboProducto: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('deleteComboProducto', id);
  },

  // Adicional methods (Nueva Arquitectura)
  getAdicionales: async (): Promise<Adicional[]> => {
    return await ipcRenderer.invoke('get-adicionales');
  },
  getAdicionalesWithFilters: async (filters: {
    search?: string;
    activo?: boolean | null;
    categoria?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{items: Adicional[], total: number, page: number, pageSize: number}> => {
    return await ipcRenderer.invoke('get-adicionales-with-filters', filters);
  },
  getAdicional: async (adicionalId: number): Promise<Adicional> => {
    return await ipcRenderer.invoke('get-adicional', adicionalId);
  },
  createAdicional: async (data: Partial<Adicional>): Promise<Adicional> => {
    return await ipcRenderer.invoke('create-adicional', data);
  },
  updateAdicional: async (id: number, data: Partial<Adicional>): Promise<any> => {
    return await ipcRenderer.invoke('update-adicional', id, data);
  },
  deleteAdicional: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-adicional', id);
  },

  // RecetaAdicionalVinculacion methods (Nueva Arquitectura)
  getRecetaAdicionalVinculaciones: async (recetaId: number): Promise<RecetaAdicionalVinculacion[]> => {
    return await ipcRenderer.invoke('get-receta-adicional-vinculaciones', recetaId);
  },
  getRecetaAdicionalVinculacion: async (vinculacionId: number): Promise<RecetaAdicionalVinculacion> => {
    return await ipcRenderer.invoke('get-receta-adicional-vinculacion', vinculacionId);
  },
  createRecetaAdicionalVinculacion: async (data: Partial<RecetaAdicionalVinculacion>): Promise<RecetaAdicionalVinculacion> => {
    return await ipcRenderer.invoke('create-receta-adicional-vinculacion', data);
  },
  updateRecetaAdicionalVinculacion: async (id: number, data: Partial<RecetaAdicionalVinculacion>): Promise<any> => {
    return await ipcRenderer.invoke('update-receta-adicional-vinculacion', id, data);
  },
  deleteRecetaAdicionalVinculacion: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-receta-adicional-vinculacion', id);
  },

  // RecetaIngredienteIntercambiable methods
  getRecetaIngredientesIntercambiables: async (recetaIngredienteId: number): Promise<RecetaIngredienteIntercambiable[]> => {
    return await ipcRenderer.invoke('get-receta-ingredientes-intercambiables', recetaIngredienteId);
  },
  createRecetaIngredienteIntercambiable: async (data: Partial<RecetaIngredienteIntercambiable>): Promise<RecetaIngredienteIntercambiable> => {
    return await ipcRenderer.invoke('create-receta-ingrediente-intercambiable', data);
  },
  updateRecetaIngredienteIntercambiable: async (id: number, data: Partial<RecetaIngredienteIntercambiable>): Promise<any> => {
    return await ipcRenderer.invoke('update-receta-ingrediente-intercambiable', id, data);
  },
  deleteRecetaIngredienteIntercambiable: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-receta-ingrediente-intercambiable', id);
  },

  // === PRODUCTOS METHODS ===

  // Familia methods
  getFamilias: async (): Promise<Familia[]> => {
    return await ipcRenderer.invoke('get-familias');
  },
  getFamilia: async (familiaId: number): Promise<Familia> => {
    return await ipcRenderer.invoke('get-familia', familiaId);
  },
  createFamilia: async (familiaData: any): Promise<Familia> => {
    return await ipcRenderer.invoke('create-familia', familiaData);
  },
  updateFamilia: async (familiaId: number, familiaData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-familia', familiaId, familiaData);
  },
  deleteFamilia: async (familiaId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-familia', familiaId);
  },

  // Subfamilia methods
  getSubfamilias: async (): Promise<Subfamilia[]> => {
    return await ipcRenderer.invoke('get-subfamilias');
  },
  getSubfamiliasByFamilia: async (familiaId: number): Promise<Subfamilia[]> => {
    return await ipcRenderer.invoke('get-subfamilias-by-familia', familiaId);
  },
  getSubfamilia: async (subfamiliaId: number): Promise<Subfamilia> => {
    return await ipcRenderer.invoke('get-subfamilia', subfamiliaId);
  },
  createSubfamilia: async (subfamiliaData: any): Promise<Subfamilia> => {
    return await ipcRenderer.invoke('create-subfamilia', subfamiliaData);
  },
  updateSubfamilia: async (subfamiliaId: number, subfamiliaData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-subfamilia', subfamiliaId, subfamiliaData);
  },
  deleteSubfamilia: async (subfamiliaId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-subfamilia', subfamiliaId);
  },

  // Producto methods
  getProductos: async (): Promise<Producto[]> => {
    return await ipcRenderer.invoke('get-productos');
  },
  getProductosWithFilters: async (filters: {
    search?: string;
    tipo?: string;
    activo?: string;
    esVendible?: string;
    esComprable?: string;
    controlaStock?: string;
    esIngrediente?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{items: Producto[], total: number}> => {
    return await ipcRenderer.invoke('get-productos-with-filters', filters);
  },
  getProducto: async (productoId: number): Promise<Producto> => {
    return await ipcRenderer.invoke('get-producto', productoId);
  },
  createProducto: async (productoData: any): Promise<Producto> => {
    return await ipcRenderer.invoke('create-producto', productoData);
  },
  updateProducto: async (productoId: number, productoData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-producto', productoId, productoData);
  },
  deleteProducto: async (productoId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-producto', productoId);
  },

  // Pedidos online (bandeja en el PdV)
  getPedidosOnlineAdmin: async (filtros: any = {}): Promise<any[]> => {
    return await ipcRenderer.invoke('get-pedidos-online-admin', filtros);
  },
  contarPedidosOnlinePendientes: async (): Promise<any> => {
    return await ipcRenderer.invoke('contar-pedidos-online-pendientes');
  },
  aceptarPedidoOnline: async (pedidoId: number, data?: any): Promise<any> => {
    return await ipcRenderer.invoke('aceptar-pedido-online', pedidoId, data);
  },
  rechazarPedidoOnline: async (pedidoId: number, motivo: string, decisionPago?: any): Promise<any> => {
    return await ipcRenderer.invoke('rechazar-pedido-online', pedidoId, motivo, decisionPago);
  },
  resolverCancelacionPedidoOnline: async (pedidoId: number, aprobar: boolean, respuesta?: string, decisionPago?: any): Promise<any> => {
    return await ipcRenderer.invoke('resolver-cancelacion-pedido-online', pedidoId, aprobar, respuesta, decisionPago);
  },
  avanzarEstadoPedidoOnline: async (pedidoId: number, nuevoEstado: string): Promise<any> => {
    return await ipcRenderer.invoke('avanzar-estado-pedido-online', pedidoId, nuevoEstado);
  },
  vincularVentaPedidoOnline: async (pedidoId: number, ventaId: number): Promise<any> => {
    return await ipcRenderer.invoke('vincular-venta-pedido-online', pedidoId, ventaId);
  },
  getDetalleVariacionItems: async (itemIds: number[]): Promise<any> => {
    return await ipcRenderer.invoke('get-detalle-variacion-items', itemIds);
  },
  getTiendaOnlineConfig: async (): Promise<any> => {
    return await ipcRenderer.invoke('get-tienda-online-config');
  },
  updateTiendaOnlineConfig: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-tienda-online-config', data);
  },
  probarTiendaWhatsapp: async (data: { telefono: string }): Promise<any> => {
    return await ipcRenderer.invoke('probar-tienda-whatsapp', data);
  },
  probarTiendaUpay: async (): Promise<any> => {
    return await ipcRenderer.invoke('probar-tienda-upay');
  },
  probarTiendaPago: async (proveedorId?: string): Promise<any> => {
    return await ipcRenderer.invoke('probar-tienda-pago', proveedorId);
  },
  marcarPagoDevueltoPedidoOnline: async (pedidoId: number): Promise<any> => {
    return await ipcRenderer.invoke('marcar-pago-devuelto-pedido-online', pedidoId);
  },
  // F8b: cuentas de la tienda y su vínculo con el Cliente interno.
  // Formas de pago online = cuentas de los proveedores (PLAN-tienda-pagos-multi-icpay).
  getFormasPagoOnline: async (): Promise<any> => {
    return await ipcRenderer.invoke('get-formas-pago-online');
  },
  guardarFormaPagoOnline: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('guardar-forma-pago-online', data);
  },
  eliminarFormaPagoOnline: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('eliminar-forma-pago-online', id);
  },
  moverFormaPagoOnline: async (id: number, direccion: number): Promise<any> => {
    return await ipcRenderer.invoke('mover-forma-pago-online', id, direccion);
  },
  probarFormaPagoOnline: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('probar-forma-pago-online', id);
  },
  getCuentasTienda: async (filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-cuentas-tienda', filtros);
  },
  getVinculosCuentaTienda: async (cuentaId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-vinculos-cuenta-tienda', cuentaId);
  },
  vincularCuentaTienda: async (cuentaId: number, clienteId: number, motivo?: string): Promise<any> => {
    return await ipcRenderer.invoke('vincular-cuenta-tienda', cuentaId, clienteId, motivo);
  },
  desvincularCuentaTienda: async (cuentaId: number, motivo: string): Promise<any> => {
    return await ipcRenderer.invoke('desvincular-cuenta-tienda', cuentaId, motivo);
  },
  getCuentaTiendaDeCliente: async (clienteId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cuenta-tienda-de-cliente', clienteId);
  },
  resolverPagoPedidoOnline: async (pedidoId: number, decisionPago: any): Promise<any> => {
    return await ipcRenderer.invoke('resolver-pago-pedido-online', pedidoId, decisionPago);
  },
  pedidosOnlinePagadosDeVenta: async (ventaId: number): Promise<any> => {
    return await ipcRenderer.invoke('pedidos-online-pagados-de-venta', ventaId);
  },
  getZonasDeliveryAdmin: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-zonas-delivery-admin');
  },
  getDashboardZonasDelivery: async (params?: { rango?: string }): Promise<any> => {
    return await ipcRenderer.invoke('get-dashboard-zonas-delivery', params);
  },
  guardarZonaDelivery: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('guardar-zona-delivery', data);
  },
  eliminarZonaDelivery: async (zonaId: number): Promise<any> => {
    return await ipcRenderer.invoke('eliminar-zona-delivery', zonaId);
  },
  // Tienda online F6: categorías propias de la carta
  getTiendaCategoriasAdmin: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-tienda-categorias-admin');
  },
  guardarTiendaCategoria: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('guardar-tienda-categoria', data);
  },
  eliminarTiendaCategoria: async (categoriaId: number): Promise<any> => {
    return await ipcRenderer.invoke('eliminar-tienda-categoria', categoriaId);
  },
  reordenarTiendaCategorias: async (ids: number[]): Promise<any> => {
    return await ipcRenderer.invoke('reordenar-tienda-categorias', ids);
  },

  // Producción (buffet)
  crearProduccion: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('crear-produccion', data);
  },
  getProducciones: async (filtros: any = {}): Promise<any[]> => {
    return await ipcRenderer.invoke('get-producciones', filtros);
  },

  // Presentacion methods
  getPresentaciones: async (): Promise<Presentacion[]> => {
    return await ipcRenderer.invoke('get-presentaciones');
  },
  getPresentacionesByProducto: async (productoId: number, page = 0, pageSize = 10, filtroActivo = 'activos'): Promise<any> => {
    return await ipcRenderer.invoke('get-presentaciones-by-producto', productoId, page, pageSize, filtroActivo);
  },
  getPresentacion: async (presentacionId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-presentacion', presentacionId);
  },
  createPresentacion: async (presentacionData: any): Promise<Presentacion> => {
    return await ipcRenderer.invoke('create-presentacion', presentacionData);
  },
  updatePresentacion: async (presentacionId: number, presentacionData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-presentacion', presentacionId, presentacionData);
  },
  deletePresentacion: async (presentacionId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-presentacion', presentacionId);
  },
  setPresentacionPrincipal: async (presentacionId: number): Promise<any> => {
    return await ipcRenderer.invoke('set-presentacion-principal', presentacionId);
  },
  togglePresentacionActivo: async (presentacionId: number): Promise<any> => {
    return await ipcRenderer.invoke('toggle-presentacion-activo', presentacionId);
  },

  // CodigoBarra methods
  createCodigoBarra: async (codigoBarraData: any): Promise<CodigoBarra> => {
    return await ipcRenderer.invoke('create-codigo-barra', codigoBarraData);
  },
  updateCodigoBarra: async (codigoBarraId: number, codigoBarraData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-codigo-barra', codigoBarraId, codigoBarraData);
  },
  deleteCodigoBarra: async (codigoBarraId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-codigo-barra', codigoBarraId);
  },
  getCodigosBarraByPresentacion: async (presentacionId: number): Promise<CodigoBarra[]> => {
    return await ipcRenderer.invoke('get-codigos-barra-by-presentacion', presentacionId);
  },
  searchProductosByCodigo: async (codigo: string): Promise<any> => {
    return await ipcRenderer.invoke('search-productos-by-codigo', codigo);
  },

  // PrecioVenta methods
  getPreciosVenta: async (): Promise<PrecioVenta[]> => {
    return await ipcRenderer.invoke('get-precios-venta');
  },
  getPreciosVentaByPresentacion: async (presentacionId: number, activo: boolean): Promise<PrecioVenta[]> => {
    return await ipcRenderer.invoke('get-precios-venta-by-presentacion', presentacionId, activo);
  },
  getPreciosVentaByReceta: async (recetaId: number, activo: boolean): Promise<PrecioVenta[]> => {
    return await ipcRenderer.invoke('get-precios-venta-by-receta', recetaId, activo);
  },
  getPreciosVentaByProducto: async (productoId: number, activo: boolean): Promise<PrecioVenta[]> => {
    return await ipcRenderer.invoke('get-precios-venta-by-producto', productoId, activo);
  },
  createPrecioVenta: async (precioVentaData: any): Promise<PrecioVenta> => {
    return await ipcRenderer.invoke('create-precio-venta', precioVentaData);
  },
  updatePrecioVenta: async (precioVentaId: number, precioVentaData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-precio-venta', precioVentaId, precioVentaData);
  },
  deletePrecioVenta: async (precioVentaId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-precio-venta', precioVentaId);
  },

  // PrecioCosto methods
  getPreciosCosto: async (): Promise<PrecioCosto[]> => {
    return await ipcRenderer.invoke('get-precios-costo');
  },
  getPreciosCostoByProducto: async (productoId: number): Promise<PrecioCosto[]> => {
    return await ipcRenderer.invoke('get-precios-costo-by-producto', productoId);
  },
  createPrecioCosto: async (precioCostoData: any): Promise<PrecioCosto> => {
    return await ipcRenderer.invoke('create-precio-costo', precioCostoData);
  },
  updatePrecioCosto: async (precioCostoId: number, precioCostoData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-precio-costo', precioCostoId, precioCostoData);
  },
  deletePrecioCosto: async (precioCostoId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-precio-costo', precioCostoId);
  },

  // Receta methods
  getRecetas: async (): Promise<Receta[]> => {
    return await ipcRenderer.invoke('get-recetas');
  },
  getRecetasWithFilters: async (filters: {
    search?: string;
    activo?: boolean | null;
    page?: number;
    pageSize?: number;
  }): Promise<{items: Receta[], total: number, page: number, pageSize: number}> => {
    return await ipcRenderer.invoke('get-recetas-with-filters', filters);
  },
  getRecetasAsignables: async (params: {
    productoId?: number | null;
    search?: string;
    activo?: boolean | null;
    page?: number;
    pageSize?: number;
  }): Promise<{items: Receta[], total: number, page: number, pageSize: number}> => {
    return await ipcRenderer.invoke('get-recetas-asignables', params);
  },
  vincularRecetaAProducto: async (productoId: number, recetaId: number): Promise<any> => {
    return await ipcRenderer.invoke('vincular-receta-a-producto', productoId, recetaId);
  },
  desvincularRecetaDeProducto: async (productoId: number): Promise<any> => {
    return await ipcRenderer.invoke('desvincular-receta-de-producto', productoId);
  },
  getReceta: async (recetaId: number): Promise<Receta> => {
    return await ipcRenderer.invoke('get-receta', recetaId);
  },
  createReceta: async (recetaData: any): Promise<Receta> => {
    return await ipcRenderer.invoke('create-receta', recetaData);
  },
  updateReceta: async (recetaId: number, recetaData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-receta', recetaId, recetaData);
  },
  checkRecetaDependencies: async (recetaId: number): Promise<{
    receta: { id: number; nombre: string };
    productosVinculados: Array<{ id: number; nombre: string; tipo: string; activo: boolean }>;
  }> => {
    return await ipcRenderer.invoke('check-receta-dependencies', recetaId);
  },
  deleteReceta: async (recetaId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-receta', recetaId);
  },

  // Receta additional methods
  getRecetasByEstado: async (activo: boolean | null): Promise<Receta[]> => {
    return await ipcRenderer.invoke('get-recetas-by-estado', activo);
  },
  searchRecetasByNombre: async (nombre: string): Promise<Receta[]> => {
    return await ipcRenderer.invoke('search-recetas-by-nombre', nombre);
  },
  getRecetasWithIngredientes: async (): Promise<Receta[]> => {
    return await ipcRenderer.invoke('get-recetas-with-ingredientes');
  },
  calcularCostoReceta: async (recetaId: number): Promise<number> => {
    return await ipcRenderer.invoke('calcular-costo-receta', recetaId);
  },
  actualizarCostoReceta: async (recetaId: number): Promise<any> => {
    return await ipcRenderer.invoke('actualizar-costo-receta', recetaId);
  },

  // RecetaIngrediente methods
  getRecetaIngredientes: async (recetaId: number): Promise<RecetaIngrediente[]> => {
    return await ipcRenderer.invoke('get-receta-ingredientes', recetaId);
  },
  createRecetaIngrediente: async (recetaIngredienteData: any): Promise<RecetaIngrediente> => {
    return await ipcRenderer.invoke('create-receta-ingrediente', recetaIngredienteData);
  },
  updateRecetaIngrediente: async (recetaIngredienteId: number, recetaIngredienteData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-receta-ingrediente', recetaIngredienteId, recetaIngredienteData);
  },
  deleteRecetaIngrediente: async (recetaIngredienteId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-receta-ingrediente', recetaIngredienteId);
  },
  deleteRecetaIngredienteMultiplesVariaciones: async (data: {
    recetaIngredienteId: number;
    eliminarDeOtrasVariaciones: boolean;
  }): Promise<any> => {
    return await ipcRenderer.invoke('delete-receta-ingrediente-multiples-variaciones', data);
  },
  agregarIngredienteMultiplesVariaciones: async (data: {
    recetaIngredienteId: number;
    variaciones: Array<{ variacionId: number; cantidad: number }>;
  }): Promise<any> => {
    return await ipcRenderer.invoke('agregar-ingrediente-multiples-variaciones', data);
  },
  getRecetasConIngrediente: async (data: {
    recetaIds: number[];
    ingredienteId?: number | null;
    descripcion?: string | null;
  }): Promise<number[]> => {
    return await ipcRenderer.invoke('get-recetas-con-ingrediente', data);
  },

  // RecetaIngrediente additional methods
  getRecetaIngredientesActivos: async (recetaId: number): Promise<RecetaIngrediente[]> => {
    return await ipcRenderer.invoke('get-receta-ingredientes-activos', recetaId);
  },
  calcularCostoIngrediente: async (recetaIngredienteId: number): Promise<number> => {
    return await ipcRenderer.invoke('calcular-costo-ingrediente', recetaIngredienteId);
  },
  validarStockIngrediente: async (recetaIngredienteId: number): Promise<boolean> => {
    return await ipcRenderer.invoke('validar-stock-ingrediente', recetaIngredienteId);
  },
  recalculateAllRecipeCosts: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('recalculate-all-recipe-costs');
  },
  recalculateRecipeCost: async (recetaId: number): Promise<any> => {
    return await ipcRenderer.invoke('recalculate-recipe-cost', recetaId);
  },
  // Receta fases (modo de preparo) y materiales
  getRecetaFases: async (recetaId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-receta-fases', recetaId);
  },
  createRecetaFase: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-receta-fase', data);
  },
  updateRecetaFase: async (faseId: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-receta-fase', faseId, data);
  },
  deleteRecetaFase: async (faseId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-receta-fase', faseId);
  },
  reorderRecetaFases: async (recetaId: number, ordenIds: number[]): Promise<any> => {
    return await ipcRenderer.invoke('reorder-receta-fases', recetaId, ordenIds);
  },
  setRecetaFaseIngredientes: async (faseId: number, recetaIngredienteIds: number[]): Promise<any> => {
    return await ipcRenderer.invoke('set-receta-fase-ingredientes', faseId, recetaIngredienteIds);
  },
  getRecetaMateriales: async (recetaId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-receta-materiales', recetaId);
  },
  createRecetaMaterial: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-receta-material', data);
  },
  updateRecetaMaterial: async (materialId: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-receta-material', materialId, data);
  },
  deleteRecetaMaterial: async (materialId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-receta-material', materialId);
  },
  exportRecetaPdf: async (recetaId: number): Promise<any> => {
    return await ipcRenderer.invoke('export-receta-pdf', recetaId);
  },
  // StockMovimiento methods
  getStockMovimientos: async (): Promise<StockMovimiento[]> => {
    return await ipcRenderer.invoke('get-stock-movimientos');
  },
  getStockMovimientosByProducto: async (productoId: number): Promise<StockMovimiento[]> => {
    return await ipcRenderer.invoke('get-stock-movimientos-by-producto', productoId);
  },
  createStockMovimiento: async (stockMovimientoData: any): Promise<StockMovimiento> => {
    return await ipcRenderer.invoke('create-stock-movimiento', stockMovimientoData);
  },
  updateStockMovimiento: async (stockMovimientoId: number, stockMovimientoData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-stock-movimiento', stockMovimientoId, stockMovimientoData);
  },
  deleteStockMovimiento: async (stockMovimientoId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-stock-movimiento', stockMovimientoId);
  },
  procesarStockVenta: async (ventaId: number): Promise<any> => {
    return await ipcRenderer.invoke('procesarStockVenta', ventaId);
  },
  revertirStockVenta: async (ventaId: number): Promise<any> => {
    return await ipcRenderer.invoke('revertirStockVenta', ventaId);
  },
  getVentaRapidaAbierta: async (cajaId: number): Promise<any> => {
    return await ipcRenderer.invoke('getVentaRapidaAbierta', cajaId);
  },
  getEstadoCobroVenta: async (ventaId: number): Promise<any> => {
    return await ipcRenderer.invoke('getEstadoCobroVenta', ventaId);
  },
  registrarCobroParcial: async (ventaId: number, payload: any): Promise<any> => {
    return await ipcRenderer.invoke('registrarCobroParcial', ventaId, payload);
  },
  anularCobroParcial: async (cobroParcialId: number): Promise<any> => {
    return await ipcRenderer.invoke('anularCobroParcial', cobroParcialId);
  },

  // Additional helper methods
  searchProductosByNombre: async (nombre: string, mode: 'venta' | 'compra' = 'venta'): Promise<Producto[]> => {
    return await ipcRenderer.invoke('search-productos-by-nombre', nombre, mode);
  },
  getProductosByTipo: async (tipo: string): Promise<Producto[]> => {
    return await ipcRenderer.invoke('get-productos-by-tipo', tipo);
  },
  getProductosWithStock: async (): Promise<Producto[]> => {
    return await ipcRenderer.invoke('get-productos-with-stock');
  },

  // Conversion Moneda methods
  getConversionesMoneda: async (): Promise<ConversionMoneda[]> => {
    return await ipcRenderer.invoke('get-conversiones-moneda');
  },
  createConversionMoneda: async (conversionData: any): Promise<ConversionMoneda> => {
    return await ipcRenderer.invoke('create-conversion-moneda', conversionData);
  },
  updateConversionMoneda: async (conversionId: number, conversionData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-conversion-moneda', conversionId, conversionData);
  },
  deleteConversionMoneda: async (conversionId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-conversion-moneda', conversionId);
  },

  // Configuracion Monetaria methods
  getConfiguracionMonetaria: async (): Promise<ConfiguracionMonetaria> => {
    return await ipcRenderer.invoke('get-configuracion-monetaria');
  },
  createConfiguracionMonetaria: async (configData: any): Promise<ConfiguracionMonetaria> => {
    return await ipcRenderer.invoke('create-configuracion-monetaria', configData);
  },
  updateConfiguracionMonetaria: async (configId: number, configData: any): Promise<any> => {
    return await ipcRenderer.invoke('update-configuracion-monetaria', configId, configData);
  },

  // Sabor methods
  getSabores: async (): Promise<string[]> => {
    return await ipcRenderer.invoke('get-sabores');
  },
  createOrUpdateSabor: async (saborData: any): Promise<{ success: boolean, message: string }> => {
    return await ipcRenderer.invoke('create-or-update-sabor', saborData);
  },
  getSaborDetails: async (categoria: string): Promise<any> => {
    return await ipcRenderer.invoke('get-sabor-details', categoria);
  },

  // ✅ Nuevos métodos para Arquitectura con Variaciones
  // Sabores por producto
  getSaboresByProducto: async (productoId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-sabores-by-producto', productoId);
  },
  getAllSabores: async (filtros?: { productoId?: number | null; categoria?: string | null; activo?: boolean | null; texto?: string | null; }): Promise<any[]> => {
    return await ipcRenderer.invoke('get-all-sabores', filtros);
  },
  repararRecetasCompartidas: async (): Promise<{ recetasCompartidas: number; variacionesReparadas: number }> => {
    return await ipcRenderer.invoke('reparar-recetas-compartidas');
  },
  createSabor: async (saborData: { nombre: string; categoria: string; descripcion?: string; productoId: number; }): Promise<any> => {
    return await ipcRenderer.invoke('create-sabor', saborData);
  },
  updateSabor: async (saborId: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-sabor', saborId, data);
  },
  deleteSabor: async (saborId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-sabor', saborId);
  },
  getSaboresEstadisticas: async (productoId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-sabores-estadisticas', productoId);
  },

  // Variaciones (RecetaPresentacion)
  getVariacionesByProducto: async (productoId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-variaciones-by-producto', productoId);
  },
  getVariacionesByProductoAndPresentacion: async (productoId: number, presentacionId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-variaciones-by-producto-and-presentacion', productoId, presentacionId);
  },
  getVariacionesByReceta: async (recetaId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-variaciones-by-receta', recetaId);
  },
  createRecetaPresentacion: async (variacionData: any): Promise<any> => {
    return await ipcRenderer.invoke('create-receta-presentacion', variacionData);
  },
  updateRecetaPresentacion: async (variacionId: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-receta-presentacion', variacionId, data);
  },
  deleteRecetaPresentacion: async (variacionId: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-receta-presentacion', variacionId);
  },
  bulkUpdateVariaciones: async (updates: Array<{ variacionId: number; precio_ajuste?: number; activo?: boolean; }>): Promise<any> => {
    return await ipcRenderer.invoke('bulk-update-variaciones', updates);
  },
  recalcularCostoVariacion: async (variacionId: number): Promise<any> => {
    return await ipcRenderer.invoke('recalcular-costo-variacion', variacionId);
  },
  generateVariacionesFaltantes: async (productoId: number): Promise<any> => {
    return await ipcRenderer.invoke('generate-variaciones-faltantes', productoId);
  },

  // ✅ NUEVO: Método para el asistente de ingredientes
  getRecetasIdsPorVariacionIds: async (variacionIds: number[]): Promise<{ [variacionId: number]: number }> => {
    return await ipcRenderer.invoke('get-recetas-ids-por-variacion-ids', variacionIds);
  },

  // =============================================
  // PdvAtajoGrupo
  // =============================================
  getPdvAtajoGrupos: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('getPdvAtajoGrupos');
  },
  getPdvAtajoGrupo: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('getPdvAtajoGrupo', id);
  },
  createPdvAtajoGrupo: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('createPdvAtajoGrupo', data);
  },
  updatePdvAtajoGrupo: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('updatePdvAtajoGrupo', id, data);
  },
  deletePdvAtajoGrupo: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('deletePdvAtajoGrupo', id);
  },
  reorderPdvAtajoGrupos: async (orderedIds: number[]): Promise<any> => {
    return await ipcRenderer.invoke('reorderPdvAtajoGrupos', orderedIds);
  },

  // =============================================
  // PdvAtajoItem
  // =============================================
  getPdvAtajoItems: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('getPdvAtajoItems');
  },
  getPdvAtajoItem: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('getPdvAtajoItem', id);
  },
  getPdvAtajoItemsByGrupo: async (grupoId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('getPdvAtajoItemsByGrupo', grupoId);
  },
  createPdvAtajoItem: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('createPdvAtajoItem', data);
  },
  updatePdvAtajoItem: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('updatePdvAtajoItem', id, data);
  },
  deletePdvAtajoItem: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('deletePdvAtajoItem', id);
  },

  // =============================================
  // PdvAtajoGrupoItem (join table)
  // =============================================
  assignAtajoItemToGrupo: async (grupoId: number, itemId: number, posicion: number): Promise<any> => {
    return await ipcRenderer.invoke('assignAtajoItemToGrupo', grupoId, itemId, posicion);
  },
  removeAtajoItemFromGrupo: async (grupoId: number, itemId: number): Promise<any> => {
    return await ipcRenderer.invoke('removeAtajoItemFromGrupo', grupoId, itemId);
  },
  reorderAtajoItemsInGrupo: async (grupoId: number, orderedItemIds: number[]): Promise<any> => {
    return await ipcRenderer.invoke('reorderAtajoItemsInGrupo', grupoId, orderedItemIds);
  },

  // =============================================
  // PdvAtajoItemProducto (join table)
  // =============================================
  getPdvAtajoItemProductos: async (atajoItemId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('getPdvAtajoItemProductos', atajoItemId);
  },
  assignProductoToAtajoItem: async (atajoItemId: number, productoId: number, data?: any): Promise<any> => {
    return await ipcRenderer.invoke('assignProductoToAtajoItem', atajoItemId, productoId, data);
  },
  removeProductoFromAtajoItem: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('removeProductoFromAtajoItem', id);
  },
  reorderProductosInAtajoItem: async (atajoItemId: number, orderedIds: number[]): Promise<any> => {
    return await ipcRenderer.invoke('reorderProductosInAtajoItem', atajoItemId, orderedIds);
  },

  // =============================================
  // Caja Mayor
  // =============================================
  getCajasMayor: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-cajas-mayor');
  },
  getCajaMayor: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-caja-mayor', id);
  },
  createCajaMayor: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-caja-mayor', data);
  },
  updateCajaMayor: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-caja-mayor', id, data);
  },
  cerrarCajaMayor: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('cerrar-caja-mayor', id);
  },

  // Caja Mayor Saldos
  getCajaMayorSaldos: async (cajaMayorId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-caja-mayor-saldos', cajaMayorId);
  },
  recalcularSaldos: async (cajaMayorId: number): Promise<any> => {
    return await ipcRenderer.invoke('recalcular-saldos', cajaMayorId);
  },

  // Caja Mayor Movimientos
  getCajaMayorMovimientos: async (cajaMayorId: number, filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-caja-mayor-movimientos', cajaMayorId, filtros);
  },
  getCajaMayorMovimientosConsolidados: async (cajaMayorId: number, filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-movimientos-caja-mayor-consolidados', cajaMayorId, filtros);
  },
  createCajaMayorMovimiento: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-caja-mayor-movimiento', data);
  },
  anularCajaMayorMovimiento: async (id: number, motivo: string): Promise<any> => {
    return await ipcRenderer.invoke('anular-caja-mayor-movimiento', id, motivo);
  },

  // Configuracion Caja Mayor
  getCajaMayorConfiguracion: async (cajaMayorId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-caja-mayor-configuracion', cajaMayorId);
  },
  saveCajaMayorConfiguracion: async (
    cajaMayorId: number,
    data: {
      formaPagoIds?: number[];
      cuentaBancariaIds: number[];
      mostrarCuentasPorPagar?: boolean;
      mostrarCuentasPorCobrar?: boolean;
      /** Tope de descuento al cobrar CPC, en % del cobro. null = sin tope. */
      descuentoCpcMaxPorcentaje?: number | null;
    }
  ): Promise<any> => {
    return await ipcRenderer.invoke('save-caja-mayor-configuracion', cajaMayorId, data);
  },
  getCuentaBancariaResumen: async (cuentaBancariaId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cuenta-bancaria-resumen', cuentaBancariaId);
  },
  getCuentasBancariasResumenes: async (ids: number[]): Promise<any[]> => {
    return await ipcRenderer.invoke('get-cuentas-bancarias-resumenes', ids);
  },
  getCajaMayorCppResumen: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-caja-mayor-cpp-resumen');
  },
  getCajaMayorCpcResumen: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-caja-mayor-cpc-resumen');
  },

  // Gasto Categorias
  getGastoCategorias: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-gasto-categorias');
  },
  getGastoCategoria: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-gasto-categoria', id);
  },
  createGastoCategoria: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-gasto-categoria', data);
  },
  updateGastoCategoria: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-gasto-categoria', id, data);
  },
  deleteGastoCategoria: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-gasto-categoria', id);
  },

  // Gastos
  getGastos: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-gastos', filtros);
  },
  getGasto: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-gasto', id);
  },
  createGasto: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-gasto', data);
  },
  anularGasto: async (id: number, motivo: string): Promise<any> => {
    return await ipcRenderer.invoke('anular-gasto', id, motivo);
  },
  editGasto: async (gastoId: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('edit-gasto', gastoId, data);
  },
  // Pago de jornal en el PdV (jornaleros y entregadores)
  createPagoJornal: async (data: any): Promise<any[]> => {
    return await ipcRenderer.invoke('create-pago-jornal', data);
  },
  // Solicitudes del funcionario y ficha completa (PLAN-solicitudes-funcionario)
  solBandeja: async (filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('sol-bandeja', filtros);
  },
  solConsultar: async (id: number, texto: string): Promise<any> => {
    return await ipcRenderer.invoke('sol-consultar', id, texto);
  },
  solRechazar: async (id: number, motivo: string): Promise<any> => {
    return await ipcRenderer.invoke('sol-rechazar', id, motivo);
  },
  solAprobar: async (id: number, comentario?: string): Promise<any> => {
    return await ipcRenderer.invoke('sol-aprobar', id, comentario);
  },
  fichaGet: async (funcionarioId: number): Promise<any> => {
    return await ipcRenderer.invoke('ficha-get', funcionarioId);
  },
  fichaGuardar: async (funcionarioId: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('ficha-guardar', funcionarioId, data);
  },
  fichaVerificar: async (funcionarioId: number): Promise<any> => {
    return await ipcRenderer.invoke('ficha-verificar', funcionarioId);
  },
  getJornalerosPdv: async (): Promise<any> => {
    return await ipcRenderer.invoke('get-jornaleros-pdv');
  },
  getReporteJornales: async (filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-jornales', filtros);
  },
  createGastoCaja: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-gasto-caja', data);
  },
  getGastosCaja: async (cajaId: number, incluirAnulados?: boolean): Promise<any[]> => {
    return await ipcRenderer.invoke('get-gastos-caja', cajaId, incluirAnulados);
  },
  getGastoCaja: async (gastoId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-gasto-caja', gastoId);
  },
  editGastoCaja: async (gastoId: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('edit-gasto-caja', gastoId, data);
  },
  // `opts.ajuste` es la llave para anular un gasto de una caja YA CERRADA
  // (D6): sin ella el handler rechaza con CAJA_CERRADA. Es opcional y va al
  // final, así que los llamadores de dos argumentos no cambian (M13).
  anularGastoCaja: async (gastoId: number, motivo?: string, opts?: { ajuste?: { motivo?: string } }): Promise<any> => {
    return await ipcRenderer.invoke('anular-gasto-caja', gastoId, motivo, opts);
  },
  // Egresos de caja PdV (vales/compras pagados desde el cajón)
  crearValeCaja: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('crear-vale-caja', data);
  },
  pagarValeCaja: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('pagar-vale-caja', data);
  },
  crearCompraSimplificadaCaja: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('crear-compra-simplificada-caja', data);
  },
  pagarCompraCuotaCaja: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('pagar-compra-cuota-caja', data);
  },
  anularEgresoCaja: async (egresoId: number, motivo?: string): Promise<any> => {
    return await ipcRenderer.invoke('anular-egreso-caja', egresoId, motivo);
  },
  getEgresosCaja: async (cajaId: number, incluirAnulados?: boolean): Promise<any[]> => {
    return await ipcRenderer.invoke('get-egresos-caja', cajaId, incluirAnulados);
  },
  getValesPendientesFuncionario: async (funcionarioId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-vales-pendientes-funcionario', funcionarioId);
  },
  // Buscador global
  buscarGlobal: async (termino: string): Promise<any> => {
    return await ipcRenderer.invoke('buscar-global', termino);
  },
  // Config del menú (overrides del ADMIN sobre menu-tree)
  getMenuConfig: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-menu-config');
  },
  saveMenuConfig: async (items: any[]): Promise<any> => {
    return await ipcRenderer.invoke('save-menu-config', items);
  },
  editCajaMayorMovimiento: async (movId: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('edit-caja-mayor-movimiento', movId, data);
  },
  getGastosProgramados: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-gastos-programados');
  },

  // Retiros de Caja
  getRetirosCaja: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-retiros-caja', filtros);
  },
  getRetiroCaja: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-retiro-caja', id);
  },
  createRetiroCaja: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-retiro-caja', data);
  },
  ingresarRetiroCaja: async (retiroId: number, cajaMayorId: number): Promise<any> => {
    return await ipcRenderer.invoke('ingresar-retiro-caja', retiroId, cajaMayorId);
  },
  generarRetiroCierreCaja: async (cajaId: number): Promise<any> => {
    return await ipcRenderer.invoke('generar-retiro-cierre-caja', cajaId);
  },
  puedeAjustarCaja: async (cajaId: number): Promise<any> => {
    return await ipcRenderer.invoke('puede-ajustar-caja', cajaId);
  },
  finalizarAjusteCaja: async (cajaId: number, motivo?: string): Promise<any> => {
    return await ipcRenderer.invoke('finalizar-ajuste-caja', cajaId, motivo);
  },
  egresoCajaInicial: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('egreso-caja-inicial', data);
  },
  abrirCajaDesdeConteo: async (conteoId: number, dispositivoId: number): Promise<any> => {
    return await ipcRenderer.invoke('abrir-caja-desde-conteo', conteoId, dispositivoId);
  },

  // Banking - Cuentas Bancarias
  getCuentasBancarias: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-cuentas-bancarias');
  },
  getCuentaBancaria: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cuenta-bancaria', id);
  },
  createCuentaBancaria: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-cuenta-bancaria', data);
  },
  updateCuentaBancaria: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-cuenta-bancaria', id, data);
  },
  deleteCuentaBancaria: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-cuenta-bancaria', id);
  },

  // Banking - Maquinas POS
  getMaquinasPos: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-maquinas-pos');
  },
  getMaquinaPos: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-maquina-pos', id);
  },
  createMaquinaPos: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-maquina-pos', data);
  },
  updateMaquinaPos: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-maquina-pos', id, data);
  },
  deleteMaquinaPos: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-maquina-pos', id);
  },

  // Banking - Acreditaciones POS
  getAcreditacionesPos: async (filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-acreditaciones-pos', filtros);
  },
  getAcreditacionPos: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-acreditacion-pos', id);
  },
  createAcreditacionPos: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-acreditacion-pos', data);
  },
  getMaquinaPosReglas: async (maquinaPosId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-maquina-pos-reglas', maquinaPosId);
  },
  saveMaquinaPosRegla: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('save-maquina-pos-regla', data);
  },
  deleteMaquinaPosRegla: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-maquina-pos-regla', id);
  },
  cargarReglasObservadasPos: async (maquinaPosId: number, proveedor: string): Promise<any> => {
    return await ipcRenderer.invoke('cargar-reglas-observadas-pos', maquinaPosId, proveedor);
  },
  sugerirConciliacionPos: async (params: any): Promise<any> => {
    return await ipcRenderer.invoke('sugerir-conciliacion-pos', params);
  },
  conciliarAcreditacionesPos: async (params: any): Promise<any> => {
    return await ipcRenderer.invoke('conciliar-acreditaciones-pos', params);
  },
  deshacerConciliacionPos: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('deshacer-conciliacion-pos', id);
  },
  getConciliacionesPos: async (cuentaBancariaId?: number): Promise<any> => {
    return await ipcRenderer.invoke('get-conciliaciones-pos', cuentaBancariaId);
  },
  getResumenAcreditacionesPos: async (params: any): Promise<any> => {
    return await ipcRenderer.invoke('get-resumen-acreditaciones-pos', params);
  },

  procesarAcreditacionesAuto: async (): Promise<any> => {
    return await ipcRenderer.invoke('procesar-acreditaciones-auto');
  },
  verificarAcreditacionPos: async (id: number, montoAcreditado: number): Promise<any> => {
    return await ipcRenderer.invoke('verificar-acreditacion-pos', id, montoAcreditado);
  },
  getAcreditacionesPendientes: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-acreditaciones-pendientes');
  },
  acreditarTransferenciaBancaria: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('acreditar-transferencia-bancaria', payload);
  },

  // Movimientos bancarios (historico unificado + manuales)
  getMovimientosCuentaBancaria: async (cuentaBancariaId: number, filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-movimientos-cuenta-bancaria', cuentaBancariaId, filtros);
  },
  createMovimientoBancario: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-movimiento-bancario', data);
  },

  // Compra Categorias
  // Clasificación de ítems de compra (PLAN-clasificacion-items-compras)
  getCompraItemClases: async (opts?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-compra-item-clases', opts);
  },
  createCompraItemClase: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-compra-item-clase', data);
  },
  updateCompraItemClase: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-compra-item-clase', id, data);
  },
  getAliasProductosProveedor: async (proveedorId: number, opts?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-alias-productos-proveedor', proveedorId, opts);
  },
  upsertAliasProducto: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('upsert-alias-producto', data);
  },
  getReporteComprasPorClase: async (params: any): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-compras-por-clase', params);
  },
  getCompraCategorias: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-compra-categorias');
  },
  createCompraCategoria: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-compra-categoria', data);
  },
  updateCompraCategoria: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-compra-categoria', id, data);
  },
  deleteCompraCategoria: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-compra-categoria', id);
  },

  // Compra Cuotas
  getCompraCuotas: async (compraId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-compra-cuotas', compraId);
  },
  setCompraCuotas: async (compraId: number, cuotas: any[]): Promise<any[]> => {
    return await ipcRenderer.invoke('set-compra-cuotas', compraId, cuotas);
  },
  pagarCompraCuota: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('pagar-compra-cuota', payload);
  },

  // Cuentas Por Pagar
  getCuentasPorPagar: async (filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-cuentas-por-pagar', filtros);
  },
  getCuentaPorPagar: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cuenta-por-pagar', id);
  },
  createCuentaPorPagar: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-cuenta-por-pagar', data);
  },
  updateCuentaPorPagar: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-cuenta-por-pagar', id, data);
  },
  cancelarCuentaPorPagar: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('cancelar-cuenta-por-pagar', id);
  },
  getCuentaPorPagarCuotas: async (cppId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-cuenta-por-pagar-cuotas', cppId);
  },
  pagarCppCuota: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('pagar-cpp-cuota', payload);
  },
  pagarCppCuotaMixto: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('pagar-cpp-cuota-mixto', payload);
  },
  anularPagoMixtoCuota: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('anular-pago-mixto-cuota', payload);
  },
  getCuotasConPagoMixto: async (cuentaPorPagarId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cuotas-con-pago-mixto', cuentaPorPagarId);
  },
  pagarCuotasComprasLote: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('pagar-cuotas-compras-lote', payload);
  },

  // ── Pago consolidado de obligaciones (Caja Mayor) ──
  getObligacionesPendientes: async (concepto: string, filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-obligaciones-pendientes', concepto, filtros);
  },
  registrarPagoConsolidado: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('registrar-pago-consolidado', payload);
  },
  getPagoConsolidadoDetalle: async (pagoId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-pago-consolidado-detalle', pagoId);
  },
  anularPagoConsolidado: async (pagoId: number, motivo?: string): Promise<any> => {
    return await ipcRenderer.invoke('anular-pago-consolidado', pagoId, motivo);
  },
  getCuotasPendientesCompras: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-cuotas-pendientes-compras', filtros);
  },
  cancelarCppCuota: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('cancelar-cpp-cuota', payload);
  },

  // Dashboard Shortcuts
  getDashboardShortcuts: async (dashboardKey?: string): Promise<any[]> => {
    return await ipcRenderer.invoke('get-dashboard-shortcuts', dashboardKey);
  },
  createDashboardShortcut: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-dashboard-shortcut', data);
  },
  updateDashboardShortcut: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-dashboard-shortcut', id, data);
  },
  deleteDashboardShortcut: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-dashboard-shortcut', id);
  },

  // Onboarding tasks (lista guiada en Home)
  getOnboardingStatus: async (): Promise<any> => {
    return await ipcRenderer.invoke('get-onboarding-status');
  },
  markOnboardingTask: async (payload: { taskKey: string; action: 'MANUAL' | 'SKIPPED' | 'RESET' }): Promise<any> => {
    return await ipcRenderer.invoke('mark-onboarding-task', payload);
  },

  // Empresa (singleton: datos legales/branding/fiscales)
  getEmpresa: async (): Promise<any> => {
    return await ipcRenderer.invoke('get-empresa');
  },
  updateEmpresa: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-empresa', data);
  },

  // Scraping de cotizaciones de mercado (on-demand)
  getCotizacionMercado: async (): Promise<any> => {
    return await ipcRenderer.invoke('get-cotizacion-mercado');
  },

  // =============================================
  // Fase 4: Entradas Varias
  // =============================================
  getEntradaVariaCategorias: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-entrada-varia-categorias');
  },
  getEntradaVariaCategoria: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-entrada-varia-categoria', id);
  },
  createEntradaVariaCategoria: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-entrada-varia-categoria', data);
  },
  updateEntradaVariaCategoria: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-entrada-varia-categoria', id, data);
  },
  deleteEntradaVariaCategoria: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-entrada-varia-categoria', id);
  },
  getEntradasVarias: async (filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-entradas-varias', filtros);
  },
  getEntradaVaria: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-entrada-varia', id);
  },
  createEntradaVaria: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-entrada-varia', data);
  },
  anularEntradaVaria: async (id: number, motivo: string): Promise<any> => {
    return await ipcRenderer.invoke('anular-entrada-varia', id, motivo);
  },

  // =============================================
  // Fase 4: Operaciones Financieras
  // =============================================
  getOperacionFinancieraCategorias: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-operacion-financiera-categorias');
  },
  getOperacionFinancieraCategoria: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-operacion-financiera-categoria', id);
  },
  createOperacionFinancieraCategoria: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-operacion-financiera-categoria', data);
  },
  updateOperacionFinancieraCategoria: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-operacion-financiera-categoria', id, data);
  },
  deleteOperacionFinancieraCategoria: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-operacion-financiera-categoria', id);
  },
  getOperacionesFinancieras: async (filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-operaciones-financieras', filtros);
  },
  getOperacionFinanciera: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-operacion-financiera', id);
  },
  createOperacionFinanciera: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-operacion-financiera', data);
  },
  anularOperacionFinanciera: async (id: number, motivo: string): Promise<any> => {
    return await ipcRenderer.invoke('anular-operacion-financiera', id, motivo);
  },

  // =============================================
  // Fase 4: Chequeras + Cheques
  // =============================================
  getChequeras: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-chequeras');
  },
  getChequera: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-chequera', id);
  },
  createChequera: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-chequera', data);
  },
  updateChequera: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-chequera', id, data);
  },
  deleteChequera: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-chequera', id);
  },
  getCheques: async (filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-cheques', filtros);
  },
  getCheque: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cheque', id);
  },
  emitirCheque: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('emitir-cheque', data);
  },
  cobrarCheque: async (id: number, data?: any): Promise<any> => {
    return await ipcRenderer.invoke('cobrar-cheque', id, data);
  },
  anularCheque: async (id: number, motivo: string): Promise<any> => {
    return await ipcRenderer.invoke('anular-cheque', id, motivo);
  },

  // =============================================
  // RRHH - Permisos
  // =============================================
  getPermissions: async (modulo?: string): Promise<any[]> => {
    return await ipcRenderer.invoke('get-permissions', modulo);
  },
  getAllPermissions: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-all-permissions');
  },
  createPermission: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-permission', data);
  },
  updatePermission: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-permission', id, data);
  },
  deletePermission: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-permission', id);
  },
  getRolePermissions: async (roleId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-role-permissions', roleId);
  },
  setRolePermissions: async (roleId: number, permissionIds: number[]): Promise<any> => {
    return await ipcRenderer.invoke('set-role-permissions', roleId, permissionIds);
  },
  getPermissionsByUser: async (userId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-permissions-by-user', userId);
  },
  seedPermissions: async (): Promise<any> => {
    return await ipcRenderer.invoke('seed-permissions');
  },

  // =============================================
  // RRHH - Configuracion
  // =============================================
  getConfiguracionesRrhh: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-configuraciones-rrhh');
  },
  getConfiguracionRrhh: async (clave: string): Promise<any> => {
    return await ipcRenderer.invoke('get-configuracion-rrhh', clave);
  },
  createConfiguracionRrhh: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-configuracion-rrhh', data);
  },
  updateConfiguracionRrhh: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-configuracion-rrhh', id, data);
  },
  deleteConfiguracionRrhh: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-configuracion-rrhh', id);
  },
  seedConfiguracionRrhh: async (): Promise<any> => {
    return await ipcRenderer.invoke('seed-configuracion-rrhh');
  },

  // =============================================
  // RRHH - Cargos
  // =============================================
  getCargos: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-cargos');
  },
  getCargo: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cargo', id);
  },
  createCargo: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-cargo', data);
  },
  updateCargo: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-cargo', id, data);
  },
  deleteCargo: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-cargo', id);
  },

  // =============================================
  // RRHH - Funcionarios
  // =============================================
  getFuncionarios: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-funcionarios', filtros);
  },
  getFuncionario: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-funcionario', id);
  },
  createFuncionario: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-funcionario', data);
  },
  updateFuncionario: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-funcionario', id, data);
  },
  cambiarCargoFuncionario: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('cambiar-cargo-funcionario', id, data);
  },
  cambiarSalarioFuncionario: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('cambiar-salario-funcionario', id, data);
  },
  egresarFuncionario: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('egresar-funcionario', id, data);
  },
  getHistoricoCargos: async (funcionarioId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-historico-cargos', funcionarioId);
  },
  getHistoricoSalarios: async (funcionarioId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-historico-salarios', funcionarioId);
  },
  getFuncionarioResumenFinanciero: async (funcionarioId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-funcionario-resumen-financiero', funcionarioId);
  },
  getFuncionarioDeCliente: async (clienteId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-funcionario-de-cliente', clienteId);
  },

  // =============================================
  // RRHH - Documentos del funcionario
  // =============================================
  getFuncionarioDocumentos: async (funcionarioId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-funcionario-documentos', funcionarioId);
  },
  uploadFuncionarioDocumento: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('upload-funcionario-documento', payload);
  },
  deleteFuncionarioDocumento: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-funcionario-documento', id);
  },
  getFuncionarioDocumentoBase64: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-funcionario-documento-base64', id);
  },
  updateFuncionarioDocumento: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-funcionario-documento', id, data);
  },

  // =============================================
  // RRHH - Turnos
  // =============================================
  getTurnos: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-turnos');
  },
  getTurno: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-turno', id);
  },
  createTurno: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-turno', data);
  },
  updateTurno: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-turno', id, data);
  },
  deleteTurno: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-turno', id);
  },
  asignarTurnoFuncionario: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('asignar-turno-funcionario', data);
  },
  cerrarFuncionarioTurno: async (id: number, fechaHasta?: Date): Promise<any> => {
    return await ipcRenderer.invoke('cerrar-funcionario-turno', id, fechaHasta);
  },
  updateFuncionarioTurno: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-funcionario-turno', id, data);
  },
  getFuncionarioTurnos: async (funcionarioId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-funcionario-turnos', funcionarioId);
  },

  // =============================================
  // RRHH - Asistencias
  // =============================================
  getAsistencias: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-asistencias', filtros);
  },
  getAsistencia: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-asistencia', id);
  },
  createAsistencia: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-asistencia', data);
  },
  updateAsistencia: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-asistencia', id, data);
  },
  justificarAsistencia: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('justificar-asistencia', id, data);
  },
  marcarAsistenciaMasiva: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('marcar-asistencia-masiva', payload);
  },

  // =============================================
  // RRHH - Reconocimiento facial (rostros + fichaje)
  // =============================================
  enrolarRostro: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('enrolar-rostro', data);
  },
  getRostrosFuncionario: async (funcionarioId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-rostros-funcionario', funcionarioId);
  },
  eliminarRostro: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('eliminar-rostro', id);
  },
  ficharFacial: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('fichar-facial', payload);
  },
  getFaceModelsStatus: async (): Promise<any> => {
    return await ipcRenderer.invoke('get-face-models-status');
  },
  downloadFaceModels: async (): Promise<any> => {
    return await ipcRenderer.invoke('download-face-models');
  },
  getFaceModelsBaseUrl: async (): Promise<any> => {
    return await ipcRenderer.invoke('get-face-models-base-url');
  },
  onFaceModelsProgress: (handler: (p: { model: string; index: number; total: number }) => void) => {
    const listener = (_event: any, p: any) => handler(p);
    ipcRenderer.on('face-models-progress', listener);
    return () => ipcRenderer.removeListener('face-models-progress', listener);
  },

  // =============================================
  // RRHH - Penalizaciones
  // =============================================
  getPenalizaciones: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-penalizaciones', filtros);
  },
  createPenalizacion: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-penalizacion', data);
  },
  updatePenalizacion: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-penalizacion', data);
  },
  anularPenalizacion: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('anular-penalizacion', id);
  },

  // =============================================
  // RRHH - Feriados
  // =============================================
  getFeriados: async (anio?: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-feriados', anio);
  },
  createFeriado: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-feriado', data);
  },
  updateFeriado: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-feriado', id, data);
  },
  deleteFeriado: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-feriado', id);
  },

  // =============================================
  // RRHH - Horas extra
  // =============================================
  getHorasExtra: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-horas-extra', filtros);
  },
  createHoraExtra: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-hora-extra', data);
  },
  anularHoraExtra: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('anular-hora-extra', id);
  },

  // =============================================
  // RRHH - Vales + Motivos
  // =============================================
  getMotivosVale: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-motivos-vale');
  },
  createMotivoVale: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-motivo-vale', data);
  },
  updateMotivoVale: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-motivo-vale', id, data);
  },
  deleteMotivoVale: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-motivo-vale', id);
  },
  getVales: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-vales', filtros);
  },
  getValesPendientesDescuento: async (funcionarioId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-vales-pendientes-descuento', funcionarioId);
  },
  createVale: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-vale', data);
  },
  crearValeConfirmado: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('crear-vale-confirmado', data);
  },
  confirmarVale: async (id: number, payload: any): Promise<any> => {
    return await ipcRenderer.invoke('confirmar-vale', id, payload);
  },
  anularVale: async (id: number, motivo: string): Promise<any> => {
    return await ipcRenderer.invoke('anular-vale', id, motivo);
  },
  marcarValeDescontado: async (id: number, liquidacionId: number): Promise<any> => {
    return await ipcRenderer.invoke('marcar-vale-descontado', id, liquidacionId);
  },

  // =============================================
  // RRHH - Liquidacion conceptos
  // =============================================
  getLiquidacionConceptos: async (): Promise<any[]> => {
    return await ipcRenderer.invoke('get-liquidacion-conceptos');
  },
  seedLiquidacionConceptos: async (): Promise<any> => {
    return await ipcRenderer.invoke('seed-liquidacion-conceptos');
  },
  updateLiquidacionConcepto: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-liquidacion-concepto', id, data);
  },

  // =============================================
  // RRHH - Liquidaciones de sueldo
  // =============================================
  getLiquidacionesSueldo: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-liquidaciones-sueldo', filtros);
  },
  getLiquidacionSueldo: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-liquidacion-sueldo', id);
  },
  generarLiquidacionBorrador: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('generar-liquidacion-borrador', payload);
  },
  agregarItemLiquidacion: async (liquidacionId: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('agregar-item-liquidacion', liquidacionId, data);
  },
  getCpcCuotasAbiertasFuncionario: async (funcionarioId: number, liquidacionId?: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cpc-cuotas-abiertas-funcionario', funcionarioId, liquidacionId);
  },
  cobrarCpcPorLiquidacion: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('cobrar-cpc-por-liquidacion', payload);
  },
  revertirCobroCpcPorLiquidacion: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('revertir-cobro-cpc-por-liquidacion', payload);
  },
  eliminarItemLiquidacion: async (itemId: number): Promise<any> => {
    return await ipcRenderer.invoke('eliminar-item-liquidacion', itemId);
  },
  aprobarLiquidacionSueldo: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('aprobar-liquidacion-sueldo', id);
  },
  volverBorradorLiquidacionSueldo: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('volver-borrador-liquidacion-sueldo', id);
  },
  marcarRevisadoLiquidacion: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('marcar-revisado-liquidacion', id);
  },
  quitarRevisadoLiquidacion: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('quitar-revisado-liquidacion', id);
  },
  ejecutarAprobacionAutomaticaLiquidaciones: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('ejecutar-aprobacion-automatica-liquidaciones', payload);
  },
  pagarLiquidacionSueldo: async (id: number, payload: any): Promise<any> => {
    return await ipcRenderer.invoke('pagar-liquidacion-sueldo', id, payload);
  },
  anularLiquidacionSueldo: async (id: number, motivo: string): Promise<any> => {
    return await ipcRenderer.invoke('anular-liquidacion-sueldo', id, motivo);
  },

  // =============================================
  // RRHH - Bonos
  // =============================================
  getBonos: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-bonos', filtros);
  },
  createBono: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-bono', data);
  },
  anularBono: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('anular-bono', id);
  },

  // =============================================
  // RRHH - Aguinaldos
  // =============================================
  getAguinaldos: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-aguinaldos', filtros);
  },
  calcularAguinaldosAnio: async (anio: number): Promise<any> => {
    return await ipcRenderer.invoke('calcular-aguinaldos-anio', anio);
  },
  aprobarAguinaldo: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('aprobar-aguinaldo', id);
  },
  volverCalculadoAguinaldo: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('volver-calculado-aguinaldo', id);
  },
  pagarAguinaldo: async (id: number, payload: any): Promise<any> => {
    return await ipcRenderer.invoke('pagar-aguinaldo', id, payload);
  },
  anularPagoAguinaldo: async (id: number, motivo?: string | { pagoId?: number; motivo?: string }): Promise<any> => {
    return await ipcRenderer.invoke('anular-pago-aguinaldo', id, motivo);
  },
  fijarMontoAguinaldo: async (id: number, payload: { monto: number | null; motivo?: string }): Promise<any> => {
    return await ipcRenderer.invoke('fijar-monto-aguinaldo', id, payload);
  },
  crearAguinaldoManual: async (payload: { funcionarioId: number; anio: number; monto: number; motivo: string }): Promise<any> => {
    return await ipcRenderer.invoke('crear-aguinaldo-manual', payload);
  },
  getMovimientosAguinaldoSinEnlazar: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-movimientos-aguinaldo-sin-enlazar', filtros);
  },
  marcarAguinaldoPagadoExterno: async (id: number, payload: any): Promise<any> => {
    return await ipcRenderer.invoke('marcar-aguinaldo-pagado-externo', id, payload);
  },

  // =============================================
  // RRHH - Vacaciones
  // =============================================
  getVacaciones: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-vacaciones', filtros);
  },
  getVacacion: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-vacacion', id);
  },
  generarVacacionesFuncionario: async (funcionarioId: number): Promise<any> => {
    return await ipcRenderer.invoke('generar-vacaciones-funcionario', funcionarioId);
  },
  programarVacacionPeriodo: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('programar-vacacion-periodo', payload);
  },
  marcarPeriodoGozado: async (periodoId: number): Promise<any> => {
    return await ipcRenderer.invoke('marcar-periodo-gozado', periodoId);
  },
  cancelarVacacionPeriodo: async (periodoId: number): Promise<any> => {
    return await ipcRenderer.invoke('cancelar-vacacion-periodo', periodoId);
  },
  venderDiasVacacion: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('vender-dias-vacacion', payload);
  },
  anularVentaVacacion: async (ventaId: number): Promise<any> => {
    return await ipcRenderer.invoke('anular-venta-vacacion', ventaId);
  },

  // =============================================
  // RRHH - Liquidacion final
  // =============================================
  getLiquidacionesFinal: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-liquidaciones-final', filtros);
  },
  getLiquidacionFinal: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-liquidacion-final', id);
  },
  generarLiquidacionFinal: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('generar-liquidacion-final', payload);
  },
  aprobarLiquidacionFinal: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('aprobar-liquidacion-final', id);
  },
  pagarLiquidacionFinal: async (id: number, payload: any): Promise<any> => {
    return await ipcRenderer.invoke('pagar-liquidacion-final', id, payload);
  },

  // =============================================
  // Comisiones - Reglas
  // =============================================
  getReglasComision: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-reglas-comision', filtros);
  },
  getReglaComision: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-regla-comision', id);
  },
  createReglaComision: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-regla-comision', data);
  },
  updateReglaComision: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-regla-comision', id, data);
  },
  deleteReglaComision: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-regla-comision', id);
  },
  getFuncionariosRegla: async (reglaId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-funcionarios-regla', reglaId);
  },
  asignarFuncionarioRegla: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('asignar-funcionario-regla', data);
  },
  desasignarFuncionarioRegla: async (asignacionId: number): Promise<any> => {
    return await ipcRenderer.invoke('desasignar-funcionario-regla', asignacionId);
  },

  // =============================================
  // Comisiones - Liquidaciones
  // =============================================
  getLiquidacionesComision: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-liquidaciones-comision', filtros);
  },
  getLiquidacionComision: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-liquidacion-comision', id);
  },
  generarLiquidacionComision: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('generar-liquidacion-comision', payload);
  },
  generarLiquidacionesComisionMes: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('generar-liquidaciones-comision-mes', periodo);
  },
  aprobarLiquidacionComision: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('aprobar-liquidacion-comision', id);
  },
  agregarItemManualLiquidacionComision: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('agregar-item-manual-liquidacion-comision', payload);
  },
  eliminarItemLiquidacionComision: async (itemId: number): Promise<any> => {
    return await ipcRenderer.invoke('eliminar-item-liquidacion-comision', itemId);
  },
  anularLiquidacionComision: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('anular-liquidacion-comision', id);
  },

  // =============================================
  // Comisiones - Equipos
  // =============================================
  getEquiposComision: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-equipos-comision', filtros);
  },
  getEquipoComision: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-equipo-comision', id);
  },
  createEquipoComision: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-equipo-comision', data);
  },
  updateEquipoComision: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-equipo-comision', id, data);
  },
  deleteEquipoComision: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-equipo-comision', id);
  },
  agregarMiembroEquipo: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('agregar-miembro-equipo', payload);
  },
  eliminarMiembroEquipo: async (miembroId: number): Promise<any> => {
    return await ipcRenderer.invoke('eliminar-miembro-equipo', miembroId);
  },
  actualizarPorcentajeMiembro: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('actualizar-porcentaje-miembro', payload);
  },
  asignarReglaEquipo: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('asignar-regla-equipo', payload);
  },
  desasignarReglaEquipo: async (asignacionId: number): Promise<any> => {
    return await ipcRenderer.invoke('desasignar-regla-equipo', asignacionId);
  },
  evaluarEquipoPeriodo: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('evaluar-equipo-periodo', payload);
  },

  // === Cuentas por Cobrar (Fase 7) ===
  getCuentasPorCobrar: async (filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-cuentas-por-cobrar', filtros);
  },
  getCuentaPorCobrar: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cuenta-por-cobrar', id);
  },
  createCuentaPorCobrar: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-cuenta-por-cobrar', data);
  },
  updateCuentaPorCobrar: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-cuenta-por-cobrar', id, data);
  },
  cancelarCuentaPorCobrar: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('cancelar-cuenta-por-cobrar', payload);
  },
  cancelarCpcLote: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('cancelar-cpc-lote', payload);
  },
  reactivarCuentaPorCobrar: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('reactivar-cuenta-por-cobrar', payload);
  },
  reactivarCpcLote: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('reactivar-cpc-lote', payload);
  },
  fusionarClientes: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('fusionar-clientes', payload);
  },
  getCuentaPorCobrarCuotas: async (cpcId: number): Promise<any[]> => {
    return await ipcRenderer.invoke('get-cuenta-por-cobrar-cuotas', cpcId);
  },
  cobrarCpcCuota: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('cobrar-cpc-cuota', payload);
  },
  anularCobroCpcCuota: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('anular-cobro-cpc-cuota', payload);
  },
  recalcularSaldoCliente: async (clienteId: number): Promise<any> => {
    return await ipcRenderer.invoke('recalcular-saldo-cliente', clienteId);
  },

  // Convenios + cobro consolidado
  getConvenios: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-convenios', filtros);
  },
  getConvenio: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-convenio', id);
  },
  createConvenio: async (data: any): Promise<any> => {
    return await ipcRenderer.invoke('create-convenio', data);
  },
  updateConvenio: async (id: number, data: any): Promise<any> => {
    return await ipcRenderer.invoke('update-convenio', id, data);
  },
  deleteConvenio: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('delete-convenio', id);
  },
  setConvenioClientes: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('set-convenio-clientes', payload);
  },
  getCobroConsolidadoPreview: async (convenioId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cobro-consolidado-preview', convenioId);
  },
  registrarCobroConsolidado: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('registrar-cobro-consolidado', payload);
  },
  getCobrosConsolidados: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-cobros-consolidados', filtros);
  },
  getCobroConsolidado: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cobro-consolidado', id);
  },
  exportCobroConsolidadoPreviewPdf: async (convenioId: number): Promise<any> => {
    return await ipcRenderer.invoke('export-cobro-consolidado-preview-pdf', convenioId);
  },
  exportReciboCobroConsolidadoPdf: async (cobroConsolidadoId: number): Promise<any> => {
    return await ipcRenderer.invoke('export-recibo-cobro-consolidado-pdf', cobroConsolidadoId);
  },

  // === Movimientos Cliente (Fase 7) ===
  getMovimientosCliente: async (clienteId: number, filtros?: any): Promise<any> => {
    return await ipcRenderer.invoke('get-movimientos-cliente', clienteId, filtros);
  },
  getSaldoCliente: async (clienteId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-saldo-cliente', clienteId);
  },
  getClienteEstadoCuenta: async (clienteId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-cliente-estado-cuenta', clienteId);
  },
  getMovimientosClienteStats: async (clienteId: number): Promise<any> => {
    return await ipcRenderer.invoke('get-movimientos-cliente-stats', clienteId);
  },
  cobrarVentaCredito: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('cobrar-venta-credito', payload);
  },

  // === Notificaciones RRHH (Fase 8) ===
  getNotificacionesRrhh: async (filtros?: any): Promise<any[]> => {
    return await ipcRenderer.invoke('get-notificaciones-rrhh', filtros);
  },
  marcarNotificacionLeida: async (id: number): Promise<any> => {
    return await ipcRenderer.invoke('marcar-notificacion-leida', id);
  },
  marcarTodasNotificacionesLeidas: async (usuarioId?: number): Promise<any> => {
    return await ipcRenderer.invoke('marcar-todas-notificaciones-leidas', usuarioId);
  },
  generarNotificacionesRrhh: async (): Promise<any> => {
    return await ipcRenderer.invoke('generar-notificaciones-rrhh');
  },
  countNotificacionesNoLeidas: async (usuarioId?: number): Promise<any> => {
    return await ipcRenderer.invoke('count-notificaciones-no-leidas', usuarioId);
  },

  // === Dashboard RRHH (Fase 8) ===
  getDashboardRrhhKpis: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('get-dashboard-rrhh-kpis', periodo);
  },

  // === Dashboards por dominio ===
  getCajasSelector: async (params: { desde?: string; hasta?: string; limite?: number } = {}): Promise<any> => {
    return await ipcRenderer.invoke('get-cajas-selector', params);
  },
  getDashboardVentasKpis: async (param: any = 'week'): Promise<any> => {
    return await ipcRenderer.invoke('get-dashboard-ventas-kpis', param);
  },
  getDashboardComprasKpis: async (rango: string = 'month'): Promise<any> => {
    return await ipcRenderer.invoke('get-dashboard-compras-kpis', rango);
  },
  getDashboardProductosKpis: async (rango: string = 'month'): Promise<any> => {
    return await ipcRenderer.invoke('get-dashboard-productos-kpis', rango);
  },
  getDashboardFinancieroKpis: async (): Promise<any> => {
    return await ipcRenderer.invoke('get-dashboard-financiero-kpis');
  },
  getDashboardCajaMayorKpis: async (rango: string = 'month'): Promise<any> => {
    return await ipcRenderer.invoke('get-dashboard-caja-mayor-kpis', rango);
  },

  // === Hub de Reportes (cierre de mes) ===
  getReporteVentasCierre: async (params: any): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-ventas-cierre', params);
  },
  getReporteFinanzasCierre: async (params: any): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-finanzas-cierre', params);
  },
  enviarReporteWhatsapp: async (params: any): Promise<any> => {
    return await ipcRenderer.invoke('enviar-reporte-whatsapp', params);
  },

  // === Reportes RRHH (Fase 8) ===
  getReporteLiquidacionesMesData: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-liquidaciones-mes-data', periodo);
  },
  exportReporteLiquidacionesMesExcel: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('export-reporte-liquidaciones-mes-excel', periodo);
  },
  exportReporteLiquidacionesMesPdf: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('export-reporte-liquidaciones-mes-pdf', periodo);
  },
  getReporteAsistenciaMesData: async (periodo: string, funcionarioId?: number): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-asistencia-mes-data', periodo, funcionarioId);
  },
  exportReporteAsistenciaMesExcel: async (periodo: string, funcionarioId?: number): Promise<any> => {
    return await ipcRenderer.invoke('export-reporte-asistencia-mes-excel', periodo, funcionarioId);
  },
  getReporteValesMesData: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-vales-mes-data', periodo);
  },
  exportReporteValesMesExcel: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('export-reporte-vales-mes-excel', periodo);
  },
  getReportePrestamosActivosData: async (): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-prestamos-activos-data');
  },
  exportReportePrestamosActivosExcel: async (): Promise<any> => {
    return await ipcRenderer.invoke('export-reporte-prestamos-activos-excel');
  },
  getReporteComisionesMesData: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-comisiones-mes-data', periodo);
  },
  exportReporteComisionesMesExcel: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('export-reporte-comisiones-mes-excel', periodo);
  },
  exportReciboLiquidacionPdf: async (liquidacionId: number): Promise<any> => {
    return await ipcRenderer.invoke('export-recibo-liquidacion-pdf', liquidacionId);
  },
  exportReciboAguinaldoPdf: async (aguinaldoId: number): Promise<any> => {
    return await ipcRenderer.invoke('export-recibo-aguinaldo-pdf', aguinaldoId);
  },
  getReporteAguinaldoAnualData: async (anio: number): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-aguinaldo-anual-data', anio);
  },
  exportReporteAguinaldoAnualExcel: async (anio: number): Promise<any> => {
    return await ipcRenderer.invoke('export-reporte-aguinaldo-anual-excel', anio);
  },
  exportReporteAguinaldoAnualPdf: async (anio: number): Promise<any> => {
    return await ipcRenderer.invoke('export-reporte-aguinaldo-anual-pdf', anio);
  },
  getReporteResumenIpsData: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('get-reporte-resumen-ips-data', periodo);
  },
  exportReporteResumenIpsExcel: async (periodo: string): Promise<any> => {
    return await ipcRenderer.invoke('export-reporte-resumen-ips-excel', periodo);
  },

  // ================== BACKUP & RESTORE ==================
  backupGetInfo: async (): Promise<any> => {
    return await ipcRenderer.invoke('backup-get-info');
  },
  backupCreate: async (opts: { includeImages?: boolean; customDir?: string; notes?: string }): Promise<any> => {
    return await ipcRenderer.invoke('backup-create', opts);
  },
  backupCreateAndExport: async (opts: { includeImages?: boolean; notes?: string }): Promise<any> => {
    return await ipcRenderer.invoke('backup-create-and-export', opts);
  },
  backupList: async (): Promise<any> => {
    return await ipcRenderer.invoke('backup-list');
  },
  backupDelete: async (fullPath: string): Promise<any> => {
    return await ipcRenderer.invoke('backup-delete', fullPath);
  },
  backupPickRestoreFile: async (): Promise<any> => {
    return await ipcRenderer.invoke('backup-pick-restore-file');
  },
  backupPickFolder: async (): Promise<any> => {
    return await ipcRenderer.invoke('backup-pick-folder');
  },
  backupRestore: async (opts: { filePath: string }): Promise<any> => {
    return await ipcRenderer.invoke('backup-restore', opts);
  },
  backupSendWhatsapp: async (opts: { fullPath: string; destino?: string; caption?: string }): Promise<any> => {
    return await ipcRenderer.invoke('backup-send-whatsapp', opts);
  },
  backupConfigGet: async (): Promise<any> => {
    return await ipcRenderer.invoke('backup-config-get');
  },
  backupConfigSet: async (partial: any): Promise<any> => {
    return await ipcRenderer.invoke('backup-config-set', partial);
  },
  backupTriggerAutoNow: async (): Promise<any> => {
    return await ipcRenderer.invoke('backup-trigger-auto-now');
  },
  backupDbReset: async (opts: { confirmation: string }): Promise<any> => {
    return await ipcRenderer.invoke('backup-db-reset', opts);
  },
  backupClearImages: async (opts: { confirmation: string }): Promise<any> => {
    return await ipcRenderer.invoke('backup-clear-images', opts);
  },

  // ================== DB CONFIG (F1) ==================
  dbConfigGet: async (): Promise<any> => {
    return await ipcRenderer.invoke('db-config-get');
  },
  dbConfigSave: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('db-config-save', payload);
  },
  dbConfigTestConnection: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('db-config-test-connection', payload);
  },
  dbConfigRestartApp: async (): Promise<any> => {
    return await ipcRenderer.invoke('db-config-restart-app');
  },
  dbConfigInitPostgres: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('db-config-init-postgres', payload);
  },

  // ================== APP MODE (F4.2) ==================
  appModeGet: async (): Promise<any> => {
    return await ipcRenderer.invoke('app-mode-get');
  },
  appModeSave: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('app-mode-save', payload);
  },
  appModeTestServer: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('app-mode-test-server', payload);
  },

  // ================== IA CONFIG ==================
  iaConfigGet: async (): Promise<any> => {
    return await ipcRenderer.invoke('ia-config-get');
  },
  iaConfigSet: async (partial: any): Promise<any> => {
    return await ipcRenderer.invoke('ia-config-set', partial);
  },
  iaConfigTest: async (): Promise<any> => {
    return await ipcRenderer.invoke('ia-config-test');
  },

  // ================== IA PROMPT CONFIG ==================
  iaPromptGet: async (): Promise<any> => {
    return await ipcRenderer.invoke('ia-prompt-get');
  },
  iaPromptSetAdiciones: async (payload: { adiciones: string[] }): Promise<any> => {
    return await ipcRenderer.invoke('ia-prompt-set-adiciones', payload);
  },
  iaPromptEffective: async (): Promise<any> => {
    return await ipcRenderer.invoke('ia-prompt-effective');
  },
  iaPromptSugerenciaList: async (payload: { estado?: string } = {}): Promise<any> => {
    return await ipcRenderer.invoke('ia-prompt-sugerencia-list', payload);
  },
  iaPromptSugerenciaCreate: async (payload: { texto: string; motivo?: string; documentoOrigenId?: number; origen?: string }): Promise<any> => {
    return await ipcRenderer.invoke('ia-prompt-sugerencia-create', payload);
  },
  iaPromptSugerenciaAprobar: async (payload: { id: number }): Promise<any> => {
    return await ipcRenderer.invoke('ia-prompt-sugerencia-aprobar', payload);
  },
  iaPromptSugerenciaRechazar: async (payload: { id: number; motivo?: string }): Promise<any> => {
    return await ipcRenderer.invoke('ia-prompt-sugerencia-rechazar', payload);
  },
  iaPromptSugerenciaDelete: async (payload: { id: number }): Promise<any> => {
    return await ipcRenderer.invoke('ia-prompt-sugerencia-delete', payload);
  },

  // ================== FACTURA IMPORT (OCR + IA) ==================
  facturaImportPickFile: async (): Promise<any> => {
    return await ipcRenderer.invoke('factura-import-pick-file');
  },
  facturaImportProcess: async (payload: { filePath?: string; url?: string }): Promise<any> => {
    return await ipcRenderer.invoke('factura-import-process', payload);
  },
  facturaImportReprocess: async (payload: { documentoId: number }): Promise<any> => {
    return await ipcRenderer.invoke('factura-import-reprocess', payload);
  },
  facturaImportGet: async (payload: { documentoId: number }): Promise<any> => {
    return await ipcRenderer.invoke('factura-import-get', payload);
  },
  facturaImportList: async (payload: { page?: number; pageSize?: number; estado?: string }): Promise<any> => {
    return await ipcRenderer.invoke('factura-import-list', payload);
  },
  facturaImportDescartar: async (payload: { documentoId: number }): Promise<any> => {
    return await ipcRenderer.invoke('factura-import-descartar', payload);
  },
  facturaImportMatch: async (payload: { documentoId: number }): Promise<any> => {
    return await ipcRenderer.invoke('factura-import-match', payload);
  },
  facturaImportConfirm: async (payload: any): Promise<any> => {
    return await ipcRenderer.invoke('factura-import-confirm', payload);
  },

  // Auto-updater (electron-updater)
  autoUpdateGetConfig: async (): Promise<any> => {
    return await ipcRenderer.invoke('auto-update:get-config');
  },
  autoUpdateSetChannel: async (channel: 'stable' | 'beta' | 'alpha'): Promise<any> => {
    return await ipcRenderer.invoke('auto-update:set-channel', channel);
  },
  autoUpdateSetAutoCheck: async (enabled: boolean): Promise<any> => {
    return await ipcRenderer.invoke('auto-update:set-auto-check', enabled);
  },
  autoUpdateCheckNow: async (): Promise<any> => {
    return await ipcRenderer.invoke('auto-update:check-now');
  },
  autoUpdateQuitAndInstall: async (): Promise<any> => {
    return await ipcRenderer.invoke('auto-update:quit-and-install');
  },
  autoUpdateOnStatus: (handler: (status: string, payload: any) => void): (() => void) => {
    const listener = (_event: any, data: { status: string; payload: any }) => handler(data.status, data.payload);
    ipcRenderer.on('auto-update:status', listener);
    return () => ipcRenderer.removeListener('auto-update:status', listener);
  },

  /**
   * Suscribe a eventos de impresora emitidos por backgrounds del backend
   * (hooks auto-imprimir, fallos parciales de comandas multi-sector).
   * El handler recibe el payload {level, handler, entityRef?, printed?,
   * errors?, message?}. Devuelve un unsubscribe.
   *
   * Llamar UNA VEZ a nivel global de la app (ej. AppComponent ngOnInit) —
   * no por componente.
   */
  onPrinterEvent: (handler: (payload: any) => void): (() => void) => {
    const listener = (_event: any, data: any) => handler(data);
    ipcRenderer.on('printer-events', listener);
    return () => ipcRenderer.removeListener('printer-events', listener);
  },

  /**
   * KDS: suscribe al canal `comanda-item-updates` (emitido desde
   * `electron/utils/comanda-events.utils.ts`). Devuelve función para desuscribir.
   * Lo usa el KDS para refrescar las pantallas en vivo sin polling.
   */
  onComandaEvent: (handler: (payload: any) => void): (() => void) => {
    const listener = (_event: any, data: any) => handler(data);
    ipcRenderer.on('comanda-item-updates', listener);
    return () => ipcRenderer.removeListener('comanda-item-updates', listener);
  },

  /**
   * PdV: suscribe al canal `mesa-updates` (emitido por `broadcastMesaEvent`
   * en `electron/utils/mesa-events.utils.ts`). Devuelve la función para
   * desuscribir. Payload: `{tipo: 'MESA_CAMBIO' | 'COMANDA_CAMBIO' |
   * 'CAJA_CAMBIO', mesaId?, comandaId?, cajaId?, cajaEstado?, seq, updatedAt}`.
   *
   * Lo consume el PdV para enterarse al instante de que su caja se cerró. Ojo
   * con el alcance: `broadcastMesaEvent` recorre las ventanas del proceso que
   * ejecuta el handler, así que este canal llega en **standalone y server** y
   * NO en `mode=client` (allá los handlers corren en el servidor, en otra
   * máquina). En modo cliente el aviso llega por revalidación al recuperar el
   * foco o al operar, y el rechazo del backend es la última palabra.
   */
  onMesaEvent: (handler: (payload: any) => void): (() => void) => {
    const listener = (_event: any, data: any) => handler(data);
    ipcRenderer.on('mesa-updates', listener);
    return () => ipcRenderer.removeListener('mesa-updates', listener);
  },

  /**
   * Musica: suscribe al canal `musica-events` (emitido desde
   * `electron/utils/musica-events.utils.ts`). Devuelve función para desuscribir.
   * El canal ya existía para alimentar el SSE de la PWA; esto lo hace llegar
   * también al header del desktop, que así se entera de los cambios sin poll.
   */
  onMusicaEvent: (handler: (payload: any) => void): (() => void) => {
    const listener = (_event: any, data: any) => handler(data);
    ipcRenderer.on('musica-events', listener);
    return () => ipcRenderer.removeListener('musica-events', listener);
  },

});
