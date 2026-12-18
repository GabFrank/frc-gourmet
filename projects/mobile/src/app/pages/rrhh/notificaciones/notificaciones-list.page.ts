import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { ActivatedRoute, Router } from '@angular/router';
import { from } from 'rxjs';
import { ftCall } from '../funciones-tareas/ft-mobile.utils';
import { RepositoryService } from '@frc/shared-core';

interface NotifVM {
  id: number;
  titulo: string;
  mensaje: string;
  fecha: string;
  leida: boolean;
  prioridad?: string;
  /** Ruta interna de la PWA (p. ej. /rrhh/disciplina/votacion/123); solo se navega si empieza con «/». */
  accionUrl: string | null;
}

/** Solo rutas internas («/x», no «//host» ni URLs absolutas): la bandeja no abre sitios externos. */
function rutaInterna(u: unknown): string | null {
  const s = typeof u === 'string' ? u.trim() : '';
  return s.startsWith('/') && !s.startsWith('//') ? s : null;
}

/**
 * Vista (solo lectura) de Notificaciones RRHH. Con `data.propias` (ruta /rrhh/mis-avisos) muestra solo los avisos
 * del usuario logueado (funcionario sin RRHH_NOTIFICACIONES_VER) y los marca leídos al abrirlos.
 */
@Component({
  selector: 'app-notificaciones-list',
  standalone: true,
  imports: [CommonModule, MatCardModule, MatIconModule, MatProgressBarModule],
  templateUrl: './notificaciones-list.page.html',
  styles: ['.notif-accion { cursor: pointer; } .notif-chev { color: var(--text-secondary); flex: 0 0 auto; }'],
})
export class NotificacionesListPage implements OnInit {
  private readonly repo = inject(RepositoryService);
  private readonly router = inject(Router);
  private readonly propias = !!inject(ActivatedRoute).snapshot.data?.['propias'];

  items: NotifVM[] = [];
  loading = true;
  error: string | null = null;

  ngOnInit(): void {
    const fuente = this.propias ? from(ftCall('mis-notificaciones-rrhh')) : this.repo.getNotificacionesRrhh();
    fuente.subscribe({
      next: (data: any) => {
        const arr: any[] = Array.isArray(data) ? data : data?.data || data?.items || [];
        this.items = arr.map((n: any) => ({
          id: n.id,
          titulo: n.titulo || '',
          mensaje: n.mensaje || '',
          fecha: n.fechaGenerada ? String(n.fechaGenerada).slice(0, 10) : '',
          leida: !!n.fechaLeida,
          prioridad: n.prioridad,
          accionUrl: rutaInterna(n.accionUrl),
        }));
        this.loading = false;
      },
      error: () => {
        this.error = 'No se pudieron cargar las notificaciones';
        this.loading = false;
      },
    });
  }

  abrir(n: NotifVM): void {
    if (this.propias && !n.leida) {
      n.leida = true;
      ftCall('marcar-mi-notificacion-leida', n.id).catch(() => undefined);
    }
    if (n.accionUrl) this.router.navigateByUrl(n.accionUrl);
  }
}
