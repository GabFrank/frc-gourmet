/**
 * HTML del ticket → PNG con una ventana offscreen de Electron (modo IMAGEN).
 * Mismo enfoque que resumen-caja-imagen.util, pero cerrado: sin JavaScript de
 * página, sandbox y sin red (la CSP del HTML ya bloquea todo lo externo).
 */
import { BrowserWindow } from 'electron';

export async function renderHtmlTicketAPng(html: string, widthPx: number): Promise<Buffer> {
  const win = new BrowserWindow({
    width: widthPx,
    height: 400,
    show: false,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      javascript: true, // solo para medir el alto desde executeJavaScript; la CSP bloquea scripts de la página
      nodeIntegration: false,
      contextIsolation: true,
      // Sesión propia y en memoria: el filtro de red de abajo no toca al resto de la app.
      partition: 'ticket-disenos-render',
    },
  });
  try {
    win.webContents.setFrameRate(1);
    win.webContents.session.webRequest.onBeforeRequest((det, cb) => cb({ cancel: !det.url.startsWith('data:') }));
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const alto = await win.webContents.executeJavaScript('Math.min(6000, Math.ceil(document.body.scrollHeight))');
    win.setContentSize(widthPx, Math.max(100, Number(alto) || 100));
    await new Promise<void>((resolve) => {
      let listo = false;
      const fin = () => { if (!listo) { listo = true; resolve(); } };
      win.webContents.once('paint', () => setTimeout(fin, 150));
      setTimeout(fin, 1200);
    });
    const img = await win.webContents.capturePage();
    return img.toPNG();
  } finally {
    win.destroy();
  }
}
