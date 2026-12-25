// Use ES Module import syntax
import { app, BrowserWindow, protocol, ipcMain, dialog, Menu } from 'electron';
import * as path from 'path';
import * as url from 'url';
import * as fs from 'fs';
// os is now only used in system.handler.ts
// import * as os from 'os';
// Import TypeORM and reflect-metadata (required for TypeORM decorators)
import 'reflect-metadata';
// Remove unused imports related to moved handlers
// const { ThermalPrinter, PrinterTypes, CharacterSet } = require('node-thermal-printer');
// Remove jwt as it's moved to auth.handler
// const jwt = require('jsonwebtoken');
// imageHandler only used in protocol handler now
// const imageHandler = require('./electron/utils/image-handler');

// Import TypeORM-related code
// import { DataSource } from 'typeorm'; // not used here
import { DatabaseService } from './src/app/database/database.service';
// Keep Usuario import for currentUser type
import { Usuario } from './src/app/database/entities/personas/usuario.entity';

// Import the new handler registration functions
import { installHandlerRegistry, handlerRegistryCount } from './electron/utils/handler-registry';
import { startServer, stopServer } from './electron/server/server';
import { startRedConveniosWorker } from './electron/services/red/red-convenios.worker';
import { startPedidosRemotosWorker } from './electron/services/nube/pedidos-remotos.worker';
import { modoNubeLectura } from './electron/server/nube-lectura';
import { anotarVersionImagen, iniciarBandeja, registrarHandlersNube, startSeguirCopia } from './electron/server/nube-routes';
import { registerAllAppHandlers } from './electron/utils/register-all-handlers';
import { iniciarRuntimeMusica } from './electron/services/musica-runtime.service';
import { startAcreditacionesScheduler } from './electron/handlers/banking.handler';
import { seedPermissions } from './electron/handlers/permissions.handler';
import { seedConfiguracionRrhh } from './electron/handlers/configuracion-rrhh.handler';
import { seedLiquidacionConceptos } from './electron/handlers/liquidacion-sueldo.handler';
import { generarNotificacionesRrhh } from './electron/handlers/notificaciones-rrhh.handler';
import { startAutoBackupScheduler } from './electron/handlers/backup.handler';
import { startMotorFuncionesTareas, stopMotorFuncionesTareas } from './electron/services/funciones-tareas/motor';
import { seedNotificaciones } from './electron/handlers/notificaciones-config.handler';
import { seedInitialData } from './electron/utils/seed-data';
import { runBootstrapMigrations } from './electron/utils/db-migrations-bootstrap';
import { seedSystemData } from './electron/utils/seed-system';
import { migratePlaintextPasswords } from './electron/utils/migrate-passwords';
import { readAppSettings, updateAppSettings, writeAppSettings } from './electron/utils/app-settings.utils';
import {
  readClientRefreshToken, writeClientRefreshToken, clearClientRefreshToken,
} from './electron/utils/client-refresh-token.utils';
import {
  ZOOM_DEFAULT,
  clampZoom,
  nextZoom,
  normalizeOverlayColor,
  resolveControlsMode,
  resolveShortcut,
  soportaTitleBarOverlay,
} from './electron/utils/window-chrome.utils';
import { setCurrentDevice } from './electron/utils/current-device.utils';
import { Dispositivo } from './src/app/database/entities/financiero/dispositivo.entity';
import { getDbPassword } from './electron/utils/db-password.utils';
import type { DbConnectionOverride } from './src/app/database/database.config';
// Auto-updater
import { initAutoUpdater } from './electron/utils/auto-updater';
// Tray icon manager (FASE 1)
import { createTray, updateTrayMenu, destroyTray, isTrayActive } from './electron/utils/tray-manager';
// Window close dialog (FASE 3)
import { showCloseDialog, showFinalConfirmation } from './electron/utils/window-close-dialog';
// Auto-start manager (FASE 4)
import { setAutoStart } from './electron/utils/auto-start-manager';
// ✅ NUEVOS HANDLERS PARA ARQUITECTURA CON VARIACIONES
// Unificado en recetas.handler: sabores y variaciones

let win: BrowserWindow | null;
let splashWin: BrowserWindow | null = null;
let dbService: DatabaseService;

/**
 * FASE 1: Flag para indicar que el quit es intencional (evita loops de preventDefault).
 * Se setea true cuando el usuario confirma "Cerrar completamente" o "Salir" del tray.
 */
let forceQuit = false;

/**
 * FASE 3 / ENMIENDA 3: Flag para evitar mostrar el diálogo múltiples veces.
 * Si el usuario ya vio el diálogo (via botón X o Cmd+Q), no mostrarlo de nuevo
 * en el mismo ciclo de cierre.
 */
let quitRequested = false;

// Remove JWT constants as they are moved
// const JWT_SECRET = 'frc-gourmet-secret-key';
// const TOKEN_EXPIRATION = '7d';

// Store the current user
let currentUser: Usuario | null = null;

// Functions to manage currentUser state (used by handlers)
function getCurrentUser(): Usuario | null {
  return currentUser;
}

function setCurrentUser(user: Usuario | null): void {
  currentUser = user;
}

async function buildDbOverride(userDataPath: string): Promise<DbConnectionOverride | undefined> {
  const settings = readAppSettings(userDataPath);
  const db = settings.database;
  if (db.type === 'postgres') {
    const password = await getDbPassword();
    // Postgres devuelve NUMERIC/DECIMAL como string por default (preserva precisión).
    // Para el caso de uso de esta app (montos PYG/USD/BRL con max 2 decimales y
    // valores muy por debajo de 10^15) no necesitamos esa precisión y sí necesitamos
    // que las operaciones aritméticas en el frontend funcionen sin coerciones manuales
    // (decimal + decimal terminaba concatenando strings y mostrando vacío en PdV).
    // Forzamos parseFloat en OID 1700 (numeric). OID 20 (int8/bigint) lo dejamos como
    // está por seguridad — no se usa para montos.
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const pgLib = require('pg');
      pgLib.types.setTypeParser(1700, (v: string) => v == null ? null : parseFloat(v));
    } catch (e) {
      console.warn('[DB] No se pudo registrar pg.types numeric parser:', e);
    }
    return {
      type: 'postgres',
      host: db.host,
      port: db.port,
      database: db.database,
      username: db.username,
      password,
      schema: db.schema,
      ssl: db.ssl,
    };
  }
  // sqlite con path opcional
  if (db.path && db.path !== 'default') {
    return { type: 'sqlite', sqlitePath: db.path };
  }
  return undefined; // sqlite default, mantiene comportamiento legacy
}

function initializeDatabase() {
  // Get user data path
  const userDataPath = app.getPath('userData');

  // Log a archivo (antes de cualquier trabajo de DB, para capturar fallos de boot).
  initFileLogging();

  // Initialize database service
  dbService = DatabaseService.getInstance();
  buildDbOverride(userDataPath)
    .then((override) => dbService!.initialize(userDataPath, override))
    .then(async (dataSource) => {
      console.log('Database initialized successfully');

      // Bootstrap-time SQL fixes (idempotentes) que synchronize:true no aplica solo.
      // Ej: drop de UNIQUE residual cuando una relacion cambio de OneToOne a ManyToOne.
      await runBootstrapMigrations(dataSource);

      // F0: hashear passwords plaintext con bcrypt (idempotente). Antes de auth handlers.
      try {
        await migratePlaintextPasswords(dataSource);
      } catch (e) {
        console.error('[migrate-passwords] error:', e);
      }

      // F3 paso 2: monkey-patch ipcMain.handle para que cada handler que
      // se registre abajo quede tambien copiado en handlerRegistry.
      // Necesario para que el server HTTP de F3 pueda routear /api/rpc al
      // mismo handler sin reescribir nada.
      installHandlerRegistry();

      // Register all IPC handlers *after* the database is ready.
      // Fuente UNICA: registerAllAppHandlers (electron/utils/register-all-handlers.ts).
      // NO agregar registros inline aca: se agregan en ese archivo, asi fluyen
      // tambien a los tests E2E y no vuelve a pasar el "handler no registrado".
      registerAllAppHandlers({ dataSource, getCurrentUser, setCurrentUser });

      console.log(`[F3] handlerRegistry: ${handlerRegistryCount()} channels registrados (disponibles via IPC + futuro /api/rpc).`);

      // Startup migration: populate vendedor_id from created_by for historic ventas
      // Nube fase 0 (PLAN-nube-fase0, 3.4): el nodo de la nube sirve una copia de solo
      // lectura. No corre nada que escriba al arrancar: ni este arreglo, ni seeds, ni
      // schedulers. La copia ya trae todo del local.
      const nubeLectura = modoNubeLectura();
      if (nubeLectura) {
        // Bandeja de pedidos (base aparte) y puntero de la copia activa A/B.
        iniciarBandeja()
          .then(async (b) => {
            await anotarVersionImagen(dataSource, b).catch((e: any) => console.error('[nube] versión de la imagen:', e?.message ?? e));
            registrarHandlersNube(dataSource, getCurrentUser);
            startSeguirCopia(dataSource);
          })
          .catch((e: any) => console.error('[nube] no se pudo abrir la bandeja:', e?.message ?? e));
      }
      if (!nubeLectura) dataSource.query(`UPDATE ventas SET vendedor_id = created_by WHERE vendedor_id IS NULL AND created_by IS NOT NULL`)
        .catch((e: any) => console.warn('Migration vendedor_id:', e.message));

      // Scheduler: procesa acreditaciones POS pendientes cada 5 min (en main process)
      if (!nubeLectura) startAcreditacionesScheduler(dataSource, 5);

      // Seed initial data (idempotent - only inserts if tables are empty)
      // Orden: 1) datos generales 2) permisos+conceptos 3) admin user (necesita permisos ya creados)
      if (!nubeLectura) (async () => {
        try {
          await seedInitialData(dataSource);
          await seedPermissions(dataSource);
          await seedConfiguracionRrhh(dataSource);
          await seedLiquidacionConceptos(dataSource);
          await seedNotificaciones(dataSource);
          await seedSystemData(dataSource);
        } catch (e) {
          console.error('Error en seeds iniciales:', e);
        }
      })();

      // F4: exponer mode al renderer via process.env (preload los lee).
      // Sirve para que el factory `repositoryFactory()` en app.module decida
      // qué impl del repository inyectar al boot del Angular.
      const settings = readAppSettings(app.getPath('userData'));
      process.env['FRC_APP_MODE'] = settings.mode;
      if (settings.mode === 'client' && settings.network?.serverUrl) {
        process.env['FRC_SERVER_URL'] = settings.network.serverUrl;
      }

      // Funciones y Tareas: el motor corre solo en el proceso dueño de la base (standalone o
      // server), nunca en client. Arranca con el interruptor ft_config.activo apagado por defecto;
      // con varias PC sobre el mismo Postgres coordina con el lock en base (ft_config.motor_lock).
      if (settings.mode !== 'client' && !nubeLectura) {
        startMotorFuncionesTareas(dataSource);
      }

      // F5 paso 3: cargar el Dispositivo configurado localmente (si existe)
      // y exponerlo para que los handlers de creacion lo persistan en
      // ventas/compras/conteos/comandas. Solo aplica al path IPC local —
      // el path HTTP recibe device_id via JWT claim.
      if (typeof settings.deviceId === 'number') {
        try {
          const disp = await dataSource.getRepository(Dispositivo).findOne({
            where: { id: settings.deviceId },
          });
          if (disp && disp.activo) {
            setCurrentDevice({ id: disp.id });
            // Tambien exponer al renderer/preload (modo cliente lo envia en
            // login + refresh para que el server lo firme en el JWT).
            process.env['FRC_DEVICE_ID'] = String(disp.id);
            console.log(`[F5] currentDevice cargado: id=${disp.id} (${disp.nombre || '?'})`);
          } else {
            console.warn(`[F5] deviceId=${settings.deviceId} no encontrado o inactivo en BD.`);
          }
        } catch (e) {
          console.warn('[F5] error cargando currentDevice:', e);
        }
      }

      // F3: arrancar Fastify HTTP server si mode === 'server'
      if (settings.mode === 'server') {
        const port = settings.network?.serverPort || 7070;
        const driver: 'sqlite' | 'postgres' = settings.database.type;
        const appVersion = (() => {
          try { return require('./package.json').version || '0.0.0'; } catch { return '0.0.0'; }
        })();
        // schemaVersion = nombre de la baseline activa (queda inmutable post-arranque)
        const schemaVersion = driver === 'postgres'
          ? 'BaselinePostgres1778380893207'
          : 'Baseline1778378410416';
        // F2 (mobile PWA): servir el bundle de projects/mobile (dist/mobile) si existe.
        // En el paquete (asar) los archivos quedan en app.asar.unpacked (ver
        // asarUnpack en package.json), así que resolvemos esa ruta para que
        // @fastify/static los sirva sin tocar el archivo asar.
        let staticRoot = path.join(__dirname, 'dist', 'mobile');
        if (
          staticRoot.includes(`app.asar${path.sep}`) &&
          !staticRoot.includes('app.asar.unpacked')
        ) {
          const unpacked = staticRoot.replace(
            `app.asar${path.sep}`,
            `app.asar.unpacked${path.sep}`,
          );
          if (fs.existsSync(unpacked)) staticRoot = unpacked;
        }
        // Storefront de pedidos online (dist/storefront) — se sirve en /tienda si existe.
        let storefrontRoot: string | undefined = path.join(__dirname, 'dist', 'storefront');
        if (
          storefrontRoot.includes(`app.asar${path.sep}`) &&
          !storefrontRoot.includes('app.asar.unpacked')
        ) {
          const unpackedSf = storefrontRoot.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
          if (fs.existsSync(unpackedSf)) storefrontRoot = unpackedSf;
        }
        if (!fs.existsSync(storefrontRoot)) storefrontRoot = undefined;
        // Panel admin desktop-web (dist/frc-gourmet-web) — se sirve en /admin si existe.
        let adminRoot: string | undefined = path.join(__dirname, 'dist', 'frc-gourmet-web');
        if (
          adminRoot.includes(`app.asar${path.sep}`) &&
          !adminRoot.includes('app.asar.unpacked')
        ) {
          const unpackedAdmin = adminRoot.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
          if (fs.existsSync(unpackedAdmin)) adminRoot = unpackedAdmin;
        }
        if (!fs.existsSync(adminRoot)) adminRoot = undefined;
        startServer({
          port, appVersion, schemaVersion, driver, dataSource, staticRoot, storefrontRoot, adminRoot,
          httpsPort: settings.network?.httpsPort,
          certPath: settings.network?.certPath,
          keyPath: settings.network?.keyPath,
          lanUrl: settings.network?.lanUrl,
        }).catch((e) => console.error('[server] Error al arrancar Fastify:', e));
        // Red de convenios (#381): la bandeja de salida corre solo en el servidor. Apagada no hace nada.
        // Nube fase 0: trae los vales pedidos desde la nube. Apagado por defecto (NUBE_PEDIDOS_ACTIVO).
        // En el nodo de la nube (FRC_MODO=cloud-readonly) no corren: ahí no se escribe la copia.
        if (!nubeLectura) {
          startRedConveniosWorker(dataSource);
          startPedidosRemotosWorker(dataSource);
        }
      } else {
        console.log(`[server] Modo '${settings.mode}', no se arranca Fastify.`);
      }

      // Auto-backup scheduler (lee config persistida; idempotente si está deshabilitado)
      if (!nubeLectura) {
        startAutoBackupScheduler(app.getPath('userData'));
        // Generar notificaciones RRHH al startup y cada 24h
        generarNotificacionesRrhh().catch((e) => console.error('Error generando notificaciones RRHH:', e));
        setInterval(() => { generarNotificacionesRrhh().catch((e) => console.error('Error notif RRHH interval:', e)); }, 24 * 60 * 60 * 1000);
      }

      // Musica ambiental: el runtime solo arranca si el modulo esta habilitado.
      // Reacciona por evento (cambio de bloque) con un heartbeat de 2 min; no
      // elige tema por tema. Ver docs/DISENO-OPERATIVO-MUSICA.md 3.3.
      try {
        const settingsMusica = readAppSettings(app.getPath('userData')).musica;
        if (settingsMusica?.habilitado && !nubeLectura) {
          iniciarRuntimeMusica(dataSource, app.getPath('userData'));
          console.log('[musica] Runtime iniciado.');
        }
      } catch (e) {
        console.error('[musica] No se pudo iniciar el runtime:', e);
      }
    })
    .catch((error) => {
      console.error('Failed to initialize database:', error);
      // Init falló (típicamente una migración): la app queda sin handlers IPC,
      // así que el front muestra "Error en el servidor". Mostramos el error real
      // en un diálogo para poder diagnosticar sin DevTools.
      try {
        const logPath = path.join(app.getPath('userData'), 'logs', 'main.log');
        dialog.showErrorBox(
          'Error al iniciar la base de datos',
          `No se pudo inicializar la base de datos (probablemente una migración).\n\n` +
            `${(error && (error.message || error.toString())) || 'Error desconocido'}\n\n` +
            `Detalle completo en el log:\n${logPath}`,
        );
      } catch { /* no-op */ }
    });
}

/**
 * Logging a archivo en `userData/logs/main.log`. Tee de console.* (info/warn/
 * error) al archivo, con rotación simple. Imprescindible para diagnosticar
 * fallos de boot en la app empaquetada (no hay consola visible).
 */
function initFileLogging(): void {
  try {
    const logsDir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const logFile = path.join(logsDir, 'main.log');
    try {
      const st = fs.statSync(logFile);
      if (st.size > 5 * 1024 * 1024) fs.renameSync(logFile, `${logFile}.old`);
    } catch { /* no existe aún */ }
    const stream = fs.createWriteStream(logFile, { flags: 'a' });
    const fmt = (a: unknown): string =>
      typeof a === 'string' ? a : a instanceof Error ? (a.stack ?? a.message) : JSON.stringify(a);
    const tee = (orig: (...a: unknown[]) => void, level: string) => (...args: unknown[]) => {
      try {
        stream.write(`[${new Date().toISOString()}] [${level}] ${args.map(fmt).join(' ')}\n`);
      } catch { /* no-op */ }
      orig(...args);
    };
    console.log = tee(console.log.bind(console), 'INFO');
    console.warn = tee(console.warn.bind(console), 'WARN');
    console.error = tee(console.error.bind(console), 'ERROR');
    console.log(`[file-logging] iniciado: ${logFile} (app ${app.getVersion()})`);
  } catch { /* nunca romper el arranque por el logger */ }
}

// Resuelve el icono de la app. En Win/Linux preferimos PNG; en Mac, .icns.
// Usado tanto para la BrowserWindow (taskbar en Win/Linux) como para
// app.dock.setIcon() en macOS (dock).
function resolveAppIconPath(): string | undefined {
  const candidates = process.platform === 'darwin'
    ? [path.join(__dirname, 'build', 'icon.icns'), path.join(__dirname, 'build', 'icons', '512x512.png')]
    : [path.join(__dirname, 'build', 'icons', '512x512.png'), path.join(__dirname, 'build', 'icon.png')];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

function createSplashWindow(): void {
  // Splash frameless transparente que se muestra mientras Angular carga.
  // Se cierra cuando la main window dispara 'did-finish-load'.
  const iconPath = resolveAppIconPath();
  splashWin = new BrowserWindow({
    width: 520,
    height: 360,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    movable: true,
    skipTaskbar: true,
    show: false,
    icon: iconPath,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  // splash.html vive en src/assets en dev y en dist/frc-gourmet/assets en prod
  const devSplash = path.join(__dirname, 'src', 'assets', 'splash.html');
  const prodSplash = path.join(__dirname, 'dist', 'frc-gourmet', 'assets', 'splash.html');
  const splashPath = fs.existsSync(prodSplash) ? prodSplash : devSplash;
  splashWin.loadFile(splashPath).catch((e) => console.warn('[splash] load failed:', e));
  splashWin.once('ready-to-show', () => splashWin?.show());
  splashWin.on('closed', () => { splashWin = null; });
}

function closeSplashIfOpen(): void {
  try {
    if (splashWin && !splashWin.isDestroyed()) {
      splashWin.close();
    }
  } catch (e) {
    console.warn('[splash] close failed:', e);
  }
  splashWin = null;
}

/**
 * Alto de la toolbar de la app (`.app-toolbar` en app.component.scss). Se usa
 * como alto del Window Controls Overlay en Windows para que los botones
 * nativos queden alineados con nuestra barra.
 */
const TOOLBAR_HEIGHT = 64;

/**
 * Reemplaza el menú por defecto de Electron.
 *
 * Ese menú sigue existiendo aunque la ventana sea frameless y no se dibuje, y
 * trae *View → Toggle Developer Tools*, *Reload* y *Zoom* con sus accelerators
 * nativos. En macOS además la barra del SO lo muestra siempre. Dejarlo puesto
 * significa: (a) DevTools abrible con `⌥⌘I` salteando el permiso
 * `SISTEMA_DEVTOOLS`, y (b) zoom y reload por caminos que no pasan por nuestros
 * handlers (no se persisten, no piden confirmación).
 *
 * En Windows/Linux se quita del todo: Chromium maneja copiar/pegar por su
 * cuenta. En macOS NO se puede quitar —sin menú se rompen Cmd+C/V/Q/W— así que
 * se arma uno mínimo con los roles del sistema y SIN el menú *View*.
 */
function configurarMenuNativo(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ]),
  );
}

/** Alto válido para el overlay: cae al alto de la toolbar si viene basura. */
function clampOverlayHeight(height?: number): number {
  const h = Number(height);
  if (!Number.isFinite(h) || h <= 0) return TOOLBAR_HEIGHT;
  return Math.round(Math.min(200, Math.max(32, h)));
}

/** Guard: los handlers `window:*` se registran una sola vez por proceso. */
let windowChromeHandlersRegistrados = false;

function getUserDataPath(): string {
  return app.getPath('userData');
}

/** Zoom guardado en app-settings (por PC). Default 1. */
function leerZoomGuardado(): number {
  try {
    return clampZoom(readAppSettings(getUserDataPath()).ui?.zoomFactor ?? ZOOM_DEFAULT);
  } catch {
    return ZOOM_DEFAULT;
  }
}

/**
 * Persiste el zoom con debounce. `updateAppSettings` lee+escribe el JSON de
 * forma SÍNCRONA en el proceso main: sin debounce, mantener Ctrl+= apretado
 * (autorepeat del SO) dispara decenas de ciclos read/parse/write por segundo
 * en el mismo proceso que atiende IPC y BD.
 */
let zoomPersistTimer: NodeJS.Timeout | null = null;
function guardarZoom(factor: number): void {
  if (zoomPersistTimer) clearTimeout(zoomPersistTimer);
  zoomPersistTimer = setTimeout(() => {
    zoomPersistTimer = null;
    try {
      updateAppSettings(getUserDataPath(), (curr) => ({
        ...curr,
        ui: { ...curr.ui, zoomFactor: factor },
      }));
    } catch (e) {
      console.warn('[window] no se pudo persistir el zoom:', e);
    }
  }, 400);
}

/** Aplica el zoom persistido al renderer y avisa al header. */
function aplicarZoomGuardado(): void {
  if (!win || win.isDestroyed()) return;
  const factor = leerZoomGuardado();
  try {
    win.webContents.setZoomFactor(factor);
    win.webContents.send('window:zoom-changed', { factor });
  } catch (e) {
    console.warn('[window] no se pudo aplicar el zoom guardado:', e);
  }
}

/** Setea, persiste y notifica un factor de zoom. Devuelve el aplicado. */
function aplicarZoom(factor: number): number {
  const clamped = clampZoom(factor);
  if (!win || win.isDestroyed()) return clamped;
  win.webContents.setZoomFactor(clamped);
  guardarZoom(clamped);
  win.webContents.send('window:zoom-changed', { factor: clamped });
  return clamped;
}

function zoomActual(): number {
  if (!win || win.isDestroyed()) return leerZoomGuardado();
  return clampZoom(win.webContents.getZoomFactor());
}

/** Ejecuta una acción de ventana (desde atajo de teclado o desde el menú). */
function ejecutarAccionVentana(accion: string): void {
  if (!win || win.isDestroyed()) return;
  switch (accion) {
    case 'zoom-in':
      aplicarZoom(nextZoom(zoomActual(), 1));
      break;
    case 'zoom-out':
      aplicarZoom(nextZoom(zoomActual(), -1));
      break;
    case 'zoom-reset':
      aplicarZoom(ZOOM_DEFAULT);
      break;
    case 'reload':
      win.webContents.reload();
      break;
    case 'toggle-devtools':
      if (win.webContents.isDevToolsOpened()) win.webContents.closeDevTools();
      else win.webContents.openDevTools({ mode: 'detach' });
      break;
    case 'toggle-fullscreen':
      win.setFullScreen(!win.isFullScreen());
      break;
    default:
      break;
  }
}

/**
 * Handlers IPC del "chrome" de la ventana: botones, zoom, recargar, devtools y
 * pantalla completa. En una ventana frameless no hay menú nativo que los
 * provea, así que el header de Angular los invoca por IPC.
 *
 * OJO: se registran una sola vez (createWindow puede correr de nuevo en el
 * `activate` de macOS y `ipcMain.handle` tira si el canal ya existe). Los
 * handlers referencian `win` en el momento de la llamada, no al registrarse.
 */
function registerWindowChromeHandlers(): void {
  if (windowChromeHandlersRegistrados) return;
  windowChromeHandlersRegistrados = true;

  ipcMain.handle('window:minimize', () => { win?.minimize(); });
  ipcMain.handle('window:maximize-toggle', () => {
    if (!win) return false;
    if (win.isMaximized()) { win.unmaximize(); return false; }
    win.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => { win?.close(); });
  ipcMain.handle('window:is-maximized', () => win?.isMaximized() ?? false);
  ipcMain.handle('window:platform', () => process.platform);

  /** Qué botones de ventana debe (o no) dibujar el header. */
  ipcMain.handle('window:chrome', () => ({
    platform: process.platform,
    controlsMode: resolveControlsMode(process.platform),
    overlay: soportaTitleBarOverlay(process.platform),
    toolbarHeight: TOOLBAR_HEIGHT,
  }));

  /**
   * Re-tiñe los botones nativos del overlay (Windows) para que sigan al tema
   * claro/oscuro. El renderer manda el color computado real de la toolbar.
   */
  ipcMain.handle('window:set-titlebar-overlay', (_e, opts: { color?: string; symbolColor?: string; height?: number }) => {
    if (!win || win.isDestroyed() || !soportaTitleBarOverlay(process.platform)) return false;
    const color = normalizeOverlayColor(opts?.color);
    const symbolColor = normalizeOverlayColor(opts?.symbolColor);
    if (!color && !symbolColor) return false;
    try {
      win.setTitleBarOverlay({
        ...(color ? { color } : {}),
        ...(symbolColor ? { symbolColor } : {}),
        // El alto viene del renderer (alto real de la toolbar × zoom): con el
        // zoom al 150% la barra crece y los botones nativos tienen que crecer
        // con ella. Se acota por las dudas — un alto absurdo rompe la ventana.
        height: clampOverlayHeight(opts?.height),
      });
      return true;
    } catch (e) {
      console.warn('[window] setTitleBarOverlay falló:', e);
      return false;
    }
  });

  ipcMain.handle('window:zoom-get', () => zoomActual());
  ipcMain.handle('window:zoom-set', (_e, factor: number) => aplicarZoom(Number(factor)));
  ipcMain.handle('window:zoom-step', (_e, direction: number) => aplicarZoom(nextZoom(zoomActual(), direction >= 0 ? 1 : -1)));
  ipcMain.handle('window:zoom-reset', () => aplicarZoom(ZOOM_DEFAULT));
  ipcMain.handle('window:reload', () => { win?.webContents.reload(); });
  ipcMain.handle('window:toggle-devtools', () => {
    ejecutarAccionVentana('toggle-devtools');
    return win?.webContents.isDevToolsOpened() ?? false;
  });
  ipcMain.handle('window:toggle-fullscreen', () => {
    if (!win) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  });
  ipcMain.handle('window:is-fullscreen', () => win?.isFullScreen() ?? false);
}

function createWindow(): void {
  // Antes que nada: sacar el menú por defecto de Electron (ver docstring).
  configurarMenuNativo();

  // Splash primero — visible mientras Angular hace bootstrap.
  createSplashWindow();

  // Create the browser window.
  // La app es frameless en las tres plataformas, pero los botones de ventana
  // los dibuja SIEMPRE el sistema operativo — nunca el header de Angular:
  //  - macOS:   `titleBarStyle:'hiddenInset'` → semáforos nativos.
  //  - Windows: `titleBarStyle:'hidden'` + `titleBarOverlay` → Windows dibuja
  //             minimizar/maximizar/cerrar sobre nuestra toolbar (Window
  //             Controls Overlay). Siempre funcionan y respetan el SO.
  //  - Linux:   `frame:false` puro; ahí no hay overlay soportado, así que el
  //             header renderiza sus propios botones (modo 'custom').
  // El renderer consulta `window:chrome` para saber cuál de los tres le tocó.
  const isMac = process.platform === 'darwin';
  const usaOverlay = soportaTitleBarOverlay(process.platform);
  const iconPath = resolveAppIconPath();
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false, // se muestra cuando termina did-finish-load (cerrando el splash)
    frame: isMac,
    titleBarStyle: isMac ? 'hiddenInset' : (usaOverlay ? 'hidden' : 'default'),
    // Colores iniciales = primary del tema (#db392e / blanco). El renderer los
    // re-sincroniza con el color real de la toolbar apenas arranca y en cada
    // cambio de tema (handler `window:set-titlebar-overlay`).
    ...(usaOverlay
      ? { titleBarOverlay: { color: '#db392e', symbolColor: '#ffffff', height: TOOLBAR_HEIGHT } }
      : {}),
    icon: iconPath,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  // En Mac el icon de BrowserWindow no afecta el dock; hay que setearlo aparte.
  if (isMac && iconPath && app.dock) {
    try { app.dock.setIcon(iconPath); } catch (e) { console.warn('[icon] dock.setIcon failed:', e); }
  }
  win.maximize();
  // El show() se difiere hasta did-finish-load para no pisar el splash.
  win.webContents.once('did-finish-load', () => {
    closeSplashIfOpen();
    win?.show();
  });
  // Fallback de seguridad: si did-finish-load no llega en 8s, mostramos igual.
  setTimeout(() => {
    if (splashWin) closeSplashIfOpen();
    if (win && !win.isVisible()) win.show();
  }, 8000);

  // Emitir cambios de estado maximize/unmaximize al renderer para que el
  // toolbar pueda alternar entre el icono "maximize" y "restore" (modo custom).
  win.on('maximize', () => {
    win?.webContents.send('window:state-changed', { isMaximized: true });
  });
  win.on('unmaximize', () => {
    win?.webContents.send('window:state-changed', { isMaximized: false });
  });
  win.on('enter-full-screen', () => {
    win?.webContents.send('window:fullscreen-changed', { isFullScreen: true });
  });
  win.on('leave-full-screen', () => {
    win?.webContents.send('window:fullscreen-changed', { isFullScreen: false });
  });

  // Zoom persistido: se aplica en cada carga (un reload resetea el factor).
  win.webContents.on('did-finish-load', () => aplicarZoomGuardado());

  // Ctrl+rueda / pinch: Chromium cambia el zoom por su cuenta. Sin esto, ese
  // zoom no se guardaba (lo pisaba el valor viejo en el próximo arranque) y el
  // porcentaje del menú quedaba mintiendo. El evento avisa ANTES de aplicar el
  // nuevo factor, por eso se lee en el tick siguiente.
  win.webContents.on('zoom-changed', () => {
    setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      const factor = zoomActual();
      guardarZoom(factor);
      win.webContents.send('window:zoom-changed', { factor });
    }, 0);
  });

  // Atajos de teclado de ventana. La ventana es frameless y no tiene menú
  // nativo, así que los accelerators estándar (Ctrl +/-/0, F5, F12, F11) no
  // existen: los reponemos acá.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const accion = resolveShortcut(
      { key: input.key, control: input.control, meta: input.meta, shift: input.shift, alt: input.alt },
      process.platform,
    );
    if (!accion) return;
    event.preventDefault();
    if (accion === 'toggle-devtools') {
      // El main no sabe qué permisos tiene el usuario logueado (en modo cliente
      // ni siquiera hay BD local). Se le pide al renderer, que sí los conoce:
      // si corresponde, él llama de vuelta a `window:toggle-devtools`.
      win?.webContents.send('window:devtools-requested');
      return;
    }
    ejecutarAccionVentana(accion);
  });

  registerWindowChromeHandlers();

  // Load the app
  if (process.argv.indexOf('--serve') !== -1) {
    // Load from Angular dev server if --serve argument is provided
    win.loadURL('http://localhost:4201');
    // Open the DevTools automatically if in development mode
    win.webContents.openDevTools();
  } else {
    // Load the built app from the dist folder
    win.loadURL(url.format({
      pathname: path.join(__dirname, 'dist/frc-gourmet/index.html'),
      protocol: 'file:',
      slashes: true
    }));
  }

  // Auto-updater (solo en build empaquetada).
  if (win) {
    initAutoUpdater(win);
  }

  // FASE 2: Interceptar cierre de ventana (botón X)
  // FASE 3: Agregar diálogo con 3 opciones
  win.on('close', async (event) => {
    // Si forceQuit = true, dejar que cierre (salida desde tray o confirmación final)
    if (forceQuit) {
      console.log('[window] close: forceQuit=true, dejando cerrar');
      return;
    }

    // ENMIENDA 3: evitar mostrar el diálogo múltiples veces en el mismo ciclo
    if (quitRequested) {
      console.log('[window] close: quitRequested=true, evitando diálogo duplicado');
      return;
    }

    // Siempre prevenir el cierre para poder mostrar el diálogo o minimizar
    event.preventDefault();

    // Leer settings para determinar el modo y closeAction
    let settings;
    try {
      settings = readAppSettings(app.getPath('userData'));
    } catch (e) {
      console.error('[window] close: error leyendo settings:', e);
      // Si no se pueden leer settings, dejar que cierre normal (fallback seguro)
      forceQuit = true;
      win?.close();
      return;
    }

    // Opción A: tray y diálogo solo en mode=server
    if (settings.mode !== 'server' || !isTrayActive()) {
      console.log(`[window] close: mode=${settings.mode}, sin tray → cerrar normal`);
      forceQuit = true;
      win?.close();
      return;
    }

    // Determinar acción según closeAction persistida
    const closeAction = settings.windowBehavior?.closeAction || 'ask';

    if (closeAction === 'minimize') {
      // Minimizar sin preguntar (usuario ya eligió "no preguntar" antes)
      console.log('[window] close: closeAction=minimize → minimizar a bandeja');
      win?.hide();
      return;
    }

    if (closeAction === 'close') {
      // Cerrar sin preguntar, pero confirmar impacto en mode=server
      console.log('[window] close: closeAction=close → confirmar cierre');
      quitRequested = true;
      const confirmed = await showFinalConfirmation(win);
      if (confirmed) {
        console.log('[window] close: usuario confirmó cierre');
        forceQuit = true;
        // ENMIENDA 2: esperar stopServer() antes de terminar
        await stopServer().catch((e) => console.error('[window] stopServer error:', e));
        win?.close();
      } else {
        console.log('[window] close: usuario canceló cierre');
        quitRequested = false;
      }
      return;
    }

    // closeAction === 'ask': mostrar diálogo con 3 opciones
    console.log('[window] close: closeAction=ask → mostrar diálogo');
    quitRequested = true;

    try {
      const result = await showCloseDialog(win, settings.mode);
      console.log(`[window] close: usuario eligió '${result.action}', dontAskAgain=${result.dontAskAgain}`);

      // Si marcó "no volver a preguntar", persistir la acción elegida (ENMIENDA 5)
      // NOTA: "Reiniciar" NO se persiste (no tiene sentido que siempre reinicie)
      if (result.dontAskAgain && (result.action === 'minimize' || result.action === 'close')) {
        try {
          updateAppSettings(app.getPath('userData'), (current) => ({
            ...current,
            windowBehavior: {
              closeAction: result.action as 'minimize' | 'close',
              autoStart: current.windowBehavior?.autoStart ?? false,
              startMinimized: current.windowBehavior?.startMinimized ?? false,
            },
          }));
          console.log(`[window] closeAction persistido: ${result.action}`);
        } catch (e) {
          console.error('[window] error persistiendo closeAction:', e);
        }
      }

      // Ejecutar la acción elegida
      switch (result.action) {
        case 'minimize':
          console.log('[window] acción: minimizar a bandeja');
          win?.hide();
          quitRequested = false;
          break;

        case 'restart':
          console.log('[window] acción: reiniciar');
          // ENMIENDA 2: esperar stopServer() antes de relaunch
          await stopServer().catch((e) => console.error('[window] stopServer error:', e));
          forceQuit = true;
          app.relaunch();
          app.quit();
          break;

        case 'close':
          // Confirmación extra antes de cerrar en mode=server
          console.log('[window] acción: cerrar (pidiendo confirmación extra)');
          const confirmed = await showFinalConfirmation(win);
          if (confirmed) {
            console.log('[window] usuario confirmó cierre');
            forceQuit = true;
            // ENMIENDA 2: esperar stopServer() antes de quit
            await stopServer().catch((e) => console.error('[window] stopServer error:', e));
            win?.close();
          } else {
            console.log('[window] usuario canceló cierre');
            quitRequested = false;
          }
          break;
      }
    } catch (e) {
      console.error('[window] close: error en diálogo:', e);
      quitRequested = false;
    }
  });

  // Event when the window is closed.
  win.on('closed', () => {
    win = null;
  });

  // app:// protocol — registered once in app.on('ready') below.
}

// Single, generic handler for app:// URLs. Maps `app://<carpeta>/<file>` to
// `userData/<carpeta>/<file>`. Falls back to the app folder for legacy URLs
// that point to bundled assets.
function registerAppProtocol(): void {
  if (protocol.isProtocolRegistered && protocol.isProtocolRegistered('app')) {
    return;
  }
  protocol.registerFileProtocol('app', (request: { url: string }, callback: (response: any) => void) => {
    const urlPath = request.url.replace(/^app:\/\//, '');
    const userDataPath = app.getPath('userData');
    const userDataResolved = path.normalize(path.join(userDataPath, urlPath));

    // Ensure the parent dir exists for known buckets so first-write doesn't fail
    // before any file is requested. Cheap and idempotent.
    const knownBuckets = ['profile-images', 'producto-images', 'producto-thumbs', 'sabores', 'presentaciones', 'factura-imports', 'funcionario-documentos', 'adjuntos', 'logos', 'rostros', 'ft-evidencias'];
    for (const bucket of knownBuckets) {
      if (urlPath.startsWith(bucket + '/')) {
        const bucketDir = path.join(userDataPath, bucket);
        if (!fs.existsSync(bucketDir)) fs.mkdirSync(bucketDir, { recursive: true });
        break;
      }
    }

    if (fs.existsSync(userDataResolved)) {
      callback({ path: userDataResolved });
      return;
    }

    // Fallback: app folder (bundled assets)
    const appResolved = path.normalize(path.join(app.getAppPath(), urlPath));
    if (fs.existsSync(appResolved)) {
      callback({ path: appResolved });
      return;
    }

    // Not found — return userData path so the renderer gets a clear ENOENT
    callback({ path: userDataResolved });
  });
}

/**
 * Registra los canales de lectura/escritura del refresh token del modo cliente.
 *
 * Idempotente: `app.on('ready')` corre una vez, pero se protege igual por si
 * alguna vez se llama de nuevo (relaunch tras cambiar de modo).
 */
let clientRefreshTokenHandlersRegistered = false;
function registerClientRefreshTokenHandlers(): void {
  if (clientRefreshTokenHandlersRegistered) return;
  clientRefreshTokenHandlersRegistered = true;

  ipcMain.handle('client-refresh-token-read', async () => {
    return await readClientRefreshToken();
  });
  ipcMain.handle('client-refresh-token-write', async (_e: any, token: string | null) => {
    await writeClientRefreshToken(token);
    return { success: true };
  });
  ipcMain.handle('client-refresh-token-clear', async () => {
    await clearClientRefreshToken();
    return { success: true };
  });
}

/**
 * ENMIENDA 1: Single Instance Lock.
 *
 * Previene que se abran múltiples instancias de la app (ej: usuario hace doble-click
 * en el .exe mientras la primera instancia está minimizada a tray).
 *
 * Si ya hay una instancia corriendo:
 * - La segunda se cierra automáticamente
 * - La primera restaura su ventana y se enfoca
 *
 * CRÍTICO: debe llamarse ANTES de app.on('ready').
 */
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  console.log('[single-instance] Ya hay una instancia corriendo. Cerrando esta instancia.');
  app.quit();
} else {
  // Alguien intentó abrir una segunda instancia: enfocar la ventana existente
  app.on('second-instance', (_event, _commandLine, _workingDirectory) => {
    console.log('[single-instance] Segunda instancia detectada. Enfocando ventana existente.');
    if (win) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    }
  });
}

// Initialize the database when the app is ready
// Nube fase 0: en el contenedor la configuración vive en el volumen /data.
if (modoNubeLectura() && process.env['FRC_USER_DATA']) app.setPath('userData', process.env['FRC_USER_DATA']);

app.on('ready', () => {
  registerAppProtocol();

  // F4: setear env vars de mode/serverUrl ANTES de createWindow para que el
  // preload los lea al cargar (el renderer hereda process.env del main al
  // momento del spawn). initializeDatabase() corre async y los setea muy
  // tarde — para entonces el preload ya leyo defaults.
  try {
    const earlySettings = readAppSettings(app.getPath('userData'));
    process.env['FRC_APP_MODE'] = earlySettings.mode;
    if (earlySettings.mode === 'client' && earlySettings.network?.serverUrl) {
      process.env['FRC_SERVER_URL'] = earlySettings.network.serverUrl;
    }
    // F5 paso 3: tambien exponer el deviceId al preload para que lo inyecte
    // en login + refresh (modo cliente). Lectura sync para que el renderer
    // herede el valor al spawn — initializeDatabase() corre async, no llega.
    if (typeof earlySettings.deviceId === 'number') {
      process.env['FRC_DEVICE_ID'] = String(earlySettings.deviceId);
    }
    // Zona horaria: setear TZ ANTES de createWindow para que el renderer
    // (Chromium) y Node usen la zona configurada en toda la app. Paraguay
    // quedo en UTC-3 fijo; si el tzdata del SO esta viejo, configurar
    // 'America/Sao_Paulo' (UTC-3 estable) corrige la hora mostrada.
    if (earlySettings.timezone) {
      process.env.TZ = earlySettings.timezone;
      console.log(`[main] TZ=${earlySettings.timezone} (zona horaria de la empresa)`);
    }
    // Exponer version de la app al preload — para mostrarla en el header
    // como subtitle ("FRC Gourmet vX.Y.Z"). app.getVersion() lee package.json
    // (en build empaquetada lee el del .asar). En dev queda el "1.0.0" del
    // repo, que tambien es util para confirmar visualmente que estas en dev.
    process.env['FRC_APP_VERSION'] = app.getVersion();
    console.log(`[main] early FRC_APP_MODE=${earlySettings.mode} (preload heredara este valor)`);
  } catch (e) {
    console.warn('[main] no se pudo leer app-settings temprano:', e);
  }

  // Canales del refresh token persistido del modo cliente. Se registran ACA,
  // sincronicamente y antes de createWindow(), y no dentro de
  // registerAllAppHandlers(): esos se registran recien al final de la cadena
  // async de initializeDatabase() —despues de migraciones y seeds— mientras la
  // ventana ya esta cargando en paralelo. El preload rehidrata la sesion en su
  // primer RPC, que puede llegar mucho antes; si el handler no existe todavia,
  // la llamada muere con "No handler registered" y el usuario ve exactamente el
  // bug que esto viene a arreglar.
  //
  // No necesitan la base: son keytar + filesystem.
  registerClientRefreshTokenHandlers();

  initializeDatabase();
  // Nube fase 0: el nodo de la nube no abre ventana (ni splash, ni tray, ni auto-updater):
  // sirve solo por HTTP. Sin renderer no hay contenido que aislar con el sandbox de Chromium.
  if (modoNubeLectura()) return;
  createWindow();

  // FASE 1: Crear tray icon (solo en mode=server — Opción A)
  // El tray permite que el servidor siga corriendo cuando se cierra la ventana.
  // Client/standalone mantienen comportamiento legacy (sin tray).
  try {
    const settings = readAppSettings(app.getPath('userData'));
    if (settings.mode === 'server') {
      // FASE 4: Configurar auto-start al login (ENMIENDA 8)
      const autoStart = settings.windowBehavior?.autoStart ?? false;
      const startMinimized = settings.windowBehavior?.startMinimized ?? false;
      setAutoStart(autoStart, startMinimized);
      console.log(`[auto-start] configurado: autoStart=${autoStart}, startMinimized=${startMinimized}`);

      const tray = createTray(
        settings.mode,
        win,
        () => {
          // Callback onQuitRequested: FASE 3 agregará confirmación antes de quit
          forceQuit = true;
          app.quit();
        },
      );
      if (tray) {
        console.log('[tray] Tray icon creado para mode=server');

        // P1 FIX: Actualizar menú del tray para agregar "Reiniciar"
        updateTrayMenu(
          win,
          // onRestartRequested: mismo path que el diálogo (await stopServer → relaunch → quit)
          async () => {
            console.log('[tray] Reiniciar solicitado desde menú');
            // ENMIENDA 2: esperar stopServer() antes de relaunch
            await stopServer().catch((e) => console.error('[tray] stopServer error:', e));
            forceQuit = true;
            app.relaunch();
            app.quit();
          },
          // onQuitRequested: confirmación si mode=server (mismo que botón "Salir" actual)
          async () => {
            console.log('[tray] Salir solicitado desde menú');
            // En mode=server, confirmar antes de cerrar (igual que diálogo)
            const confirmed = await showFinalConfirmation(win);
            if (confirmed) {
              console.log('[tray] usuario confirmó salir');
              forceQuit = true;
              app.quit();
            } else {
              console.log('[tray] usuario canceló salir');
            }
          },
        );
        console.log('[tray] Menú actualizado con Mostrar / Reiniciar / Salir');
      } else {
        console.warn('[tray] No se pudo crear el tray icon (no afecta funcionalidad)');
      }

      // FASE 4: Si startMinimized=true, ocultar ventana (solo queda tray)
      if (startMinimized && tray) {
        // Esperar a que la ventana esté lista antes de ocultarla
        setTimeout(() => {
          if (win && !win.isDestroyed()) {
            win.hide();
            console.log('[auto-start] ventana oculta (startMinimized=true)');
          }
        }, 500);
      }

      // FASE EXTRA: Prompt de auto-start en primer arranque (mode=server)
      // Preguntar solo una vez si el usuario quiere auto-start al login.
      //
      // IMPORTANTE: NO usar settings.windowBehavior?.autoStart !== undefined,
      // porque readAppSettings() hace deepMerge con defaults → autoStart siempre
      // está definido incluso si el JSON crudo no lo tiene.
      //
      // Gate único: si autoStartPrompted === false → preguntar.
      // Migración suave opcional: leer JSON crudo para detectar si autoStart
      // fue seteado manualmente (tiene la clave propia) sin autoStartPrompted.
      const autoStartPrompted = settings.windowBehavior?.autoStartPrompted ?? false;

      if (!autoStartPrompted) {
        // Leer JSON crudo para detectar si autoStart fue configurado manualmente
        const userDataPath = app.getPath('userData');
        const settingsPath = path.join(userDataPath, 'app-settings.json');
        let rawHasAutoStart = false;

        try {
          if (fs.existsSync(settingsPath)) {
            const rawJson = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
            // Verificar si el JSON crudo tiene windowBehavior.autoStart como clave propia
            rawHasAutoStart = rawJson.windowBehavior?.hasOwnProperty('autoStart') ?? false;
          }
        } catch (err) {
          console.warn('[auto-start] Error leyendo JSON crudo:', err);
        }

        if (rawHasAutoStart) {
          // Migración suave: autoStart ya está configurado manualmente
          // → solo marcar autoStartPrompted=true sin preguntar
          console.log('[auto-start] autoStart ya configurado manualmente, marcando prompted=true');
          const updated = readAppSettings(userDataPath);
          updated.windowBehavior = {
            ...(updated.windowBehavior || {}),
            closeAction: updated.windowBehavior?.closeAction ?? 'ask',
            autoStart: updated.windowBehavior?.autoStart ?? false,
            startMinimized: updated.windowBehavior?.startMinimized ?? false,
            autoStartPrompted: true,
          };
          writeAppSettings(userDataPath, updated);
        } else {
          // Primera vez: preguntar al usuario
          console.log('[auto-start] Primera ejecución, preguntando al usuario sobre auto-start');
          setTimeout(async () => {
            try {
              const { showAutoStartPrompt } = await import('./electron/utils/window-close-dialog');
              const wantsAutoStart = await showAutoStartPrompt(win);
              
              console.log(`[auto-start] Usuario eligió: ${wantsAutoStart ? 'Sí' : 'No'}`);

              // Persistir decisión
              const updated = readAppSettings(userDataPath);
              updated.windowBehavior = {
                ...(updated.windowBehavior || {}),
                closeAction: updated.windowBehavior?.closeAction ?? 'ask',
                autoStart: wantsAutoStart,
                startMinimized: updated.windowBehavior?.startMinimized ?? false,
                autoStartPrompted: true,
              };
              writeAppSettings(userDataPath, updated);

              // Aplicar auto-start inmediatamente
              setAutoStart(wantsAutoStart, false);
              console.log('[auto-start] Configuración guardada y aplicada');
            } catch (err) {
              console.error('[auto-start] Error mostrando prompt:', err);
            }
          }, 1000); // Esperar a que la ventana esté completamente lista
        }
      }
    } else {
      console.log(`[tray] Modo '${settings.mode}': sin tray (Opción A)`);
    }
  } catch (e) {
    console.error('[tray] Error al crear tray:', e);
  }
});

// Quit when all windows are closed.
app.on('window-all-closed', () => {
  // FASE 2: Si hay tray activo, NO terminar la app (queda en segundo plano)
  if (isTrayActive()) {
    console.log('[window] Todas las ventanas cerradas, pero tray activo — app sigue en segundo plano');
    return;
  }

  // Comportamiento legacy (sin tray): cerrar app
  if (process.platform !== 'darwin') {
    // Stop Fastify server (idempotente — si nunca arranco no hace nada)
    stopServer().catch(() => {});
    // Close the database connection
    if (dbService) {
      dbService.close();
    }
    app.quit();
  }
});

app.on('will-quit', () => {
  stopMotorFuncionesTareas();
});

app.on('before-quit', async (event) => {
  // FASE 3 / FASE 7: Interceptar Cmd+Q y otros orígenes de quit
  // Si forceQuit o quitRequested ya están true, dejar que cierre
  if (forceQuit || quitRequested) {
    console.log('[before-quit] forceQuit o quitRequested=true, procediendo con quit');
    // FASE 1: Destruir tray antes de terminar la app
    destroyTray();
    // Stop server explicitly antes de quit (cubrira el caso macOS donde el handler
    // de window-all-closed no termina la app)
    await stopServer().catch(() => {});
    return;
  }

  // Si el diálogo no se ha mostrado aún, interceptar y mostrar
  try {
    const settings = readAppSettings(app.getPath('userData'));

    // Solo interceptar en mode=server con tray activo (Opción A)
    if (settings.mode !== 'server' || !isTrayActive()) {
      console.log('[before-quit] sin tray o no server, dejando quit normal');
      return;
    }

    // Prevenir quit para mostrar diálogo
    event.preventDefault();
    quitRequested = true;

    console.log('[before-quit] interceptando (Cmd+Q u otro origen), mostrando diálogo');

    // Mismo flujo que win.on('close')
    const closeAction = settings.windowBehavior?.closeAction || 'ask';

    if (closeAction === 'minimize') {
      win?.hide();
      quitRequested = false;
      return;
    }

    if (closeAction === 'close') {
      const confirmed = await showFinalConfirmation(win);
      if (confirmed) {
        forceQuit = true;
        app.quit();
      } else {
        quitRequested = false;
      }
      return;
    }

    // closeAction === 'ask'
    const result = await showCloseDialog(win, settings.mode);

    // Solo persistir si es 'minimize' o 'close' (no 'restart')
    if (result.dontAskAgain && (result.action === 'minimize' || result.action === 'close')) {
      updateAppSettings(app.getPath('userData'), (current) => ({
        ...current,
        windowBehavior: {
          closeAction: result.action as 'minimize' | 'close',
          autoStart: current.windowBehavior?.autoStart ?? false,
          startMinimized: current.windowBehavior?.startMinimized ?? false,
        },
      }));
    }

    switch (result.action) {
      case 'minimize':
        win?.hide();
        quitRequested = false;
        break;

      case 'restart':
        await stopServer().catch((e) => console.error('[before-quit] stopServer error:', e));
        forceQuit = true;
        app.relaunch();
        app.quit();
        break;

      case 'close':
        const confirmed = await showFinalConfirmation(win);
        if (confirmed) {
          forceQuit = true;
          app.quit();
        } else {
          quitRequested = false;
        }
        break;
    }
  } catch (e) {
    console.error('[before-quit] error en diálogo:', e);
    quitRequested = false;
  }
});

app.on('activate', () => {
  // On macOS specific behavior
  if (win === null) {
    createWindow();
  }
});

// ALL IPC HANDLERS AND HELPER FUNCTIONS PREVIOUSLY BELOW THIS LINE HAVE BEEN MOVED
// TO THE respective handler/util files in the electron/ directory.
