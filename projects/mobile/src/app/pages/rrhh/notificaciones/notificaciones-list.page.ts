import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { Router } from '@angular/router';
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

/** Vista (solo lectura) de Notificaciones RRHH. */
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

  items: NotifVM[] = [];
  loading = true;
  error: string | null = null;

  ngOnInit(): void {
    this.repo.getNotificacionesRrhh().subscribe({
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
    if (n.accionUrl) this.router.navigateByUrl(n.accionUrl);
  }
}
