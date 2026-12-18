import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatTableModule } from '@angular/material/table';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';

const ESTADO_ETIQUETA: Record<string, string> = {
  PENDIENTE: 'Pendiente', CONSULTA: 'En consulta', APROBADA: 'Autorizada', RECHAZADA: 'Rechazada', CANCELADA: 'Cancelada',
};

/**
 * RRHH › Solicitudes (RRHH_SOLICITUD_GESTIONAR): bandeja de las solicitudes que hacen los funcionarios desde la app.
 * Autorizar NO paga: el vale queda SOLICITADO y autorizado, y se paga en el PdV (Utilitarios › Vale) o en Vales
 * (confirmar con caja mayor o banco). Ver docs/planes/PLAN-solicitudes-funcionario.md.
 */
@Component({
  selector: 'app-list-solicitudes',
  standalone: true,
  imports: [CommonModule, FormsModule, MatTableModule, MatButtonModule, MatIconModule, MatCardModule, MatFormFieldModule,
    MatInputModule, MatSelectModule, MatProgressSpinnerModule, MatSnackBarModule],
  template: `
    <div class="sol-page">
      <div class="sol-head">
        <h2>Solicitudes de los funcionarios</h2>
        <mat-form-field appearance="outline" class="sol-filtro">
          <mat-label>Estado</mat-label>
          <mat-select [(ngModel)]="estado" (selectionChange)="cargar()">
            <mat-option value="">Abiertas (pendientes y en consulta)</mat-option>
            <mat-option *ngFor="let e of estados" [value]="e">{{ etiqueta[e] }}</mat-option>
          </mat-select>
        </mat-form-field>
        <button mat-icon-button (click)="cargar()" title="Actualizar"><mat-icon>refresh</mat-icon></button>
      </div>
      <mat-spinner *ngIf="loading" diameter="32"></mat-spinner>
      <p *ngIf="!loading && !lista.length" class="sol-vacio">No hay solicitudes.</p>

      <mat-card appearance="outlined" class="sol-card" *ngFor="let s of lista">
        <div class="sol-fila">
          <div>
            <b>{{ s.funcionario }}</b> · Vale <b>{{ s.datos?.monto | number:'1.0-0' }}</b>
            <span class="sol-fecha">{{ s.creadaEn | date:'dd/MM/yyyy HH:mm' }}</span>
            <div *ngIf="s.datos?.nota" class="sol-nota">{{ s.datos.nota }}</div>
          </div>
          <span class="sol-estado" [attr.data-estado]="s.estado">{{ etiqueta[s.estado] || s.estado }}</span>
        </div>
        <div class="sol-msg" *ngFor="let m of s.mensajes"><b>{{ m.autor }}:</b> {{ m.texto }}</div>
        <div class="sol-msg" *ngIf="s.respuesta"><b>{{ s.resueltaPor }}:</b> {{ s.respuesta }}</div>
        <div class="sol-nota" *ngIf="s.estado === 'APROBADA' && s.valeId">
          Vale #{{ s.valeId }} autorizado por {{ s.resueltaPor }}: pendiente de pago (PdV › Utilitarios › Vale, o Vales › confirmar).
        </div>
        <div class="sol-acciones" *ngIf="s.estado === 'PENDIENTE'">
          <mat-form-field appearance="outline" class="sol-texto">
            <mat-label>Consulta, motivo del rechazo o comentario</mat-label>
            <input matInput [(ngModel)]="textos[s.id]" maxlength="500" />
          </mat-form-field>
          <button mat-flat-button color="primary" (click)="aprobar(s)" [disabled]="guardando">Autorizar</button>
          <button mat-stroked-button (click)="consultar(s)" [disabled]="guardando || !textos[s.id]?.trim()">Consultar</button>
          <button mat-button color="warn" (click)="rechazar(s)" [disabled]="guardando || !textos[s.id]?.trim()">Rechazar</button>
        </div>
      </mat-card>
    </div>
  `,
  styles: [`
    .sol-page { padding: 16px; display: flex; flex-direction: column; gap: 10px; }
    .sol-head { display: flex; align-items: center; gap: 12px; }
    .sol-head h2 { margin: 0; flex: 1; }
    .sol-filtro { width: 280px; }
    .sol-card { padding: 12px 16px; display: flex; flex-direction: column; gap: 6px; }
    .sol-fila { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
    .sol-fecha { margin-left: 8px; opacity: .7; font-size: 12px; }
    .sol-nota { opacity: .8; font-size: 13px; }
    .sol-vacio { opacity: .7; }
    .sol-msg { font-size: 13px; padding: 4px 8px; border-left: 3px solid rgba(127,127,127,.4); }
    .sol-acciones { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .sol-texto { flex: 1; min-width: 280px; }
    .sol-estado { font-size: 12px; padding: 2px 10px; border-radius: 10px; background: rgba(127,127,127,.18); white-space: nowrap; }
    .sol-estado[data-estado='APROBADA'] { background: rgba(46,125,50,.2); }
    .sol-estado[data-estado='RECHAZADA'] { background: rgba(198,40,40,.2); }
    .sol-estado[data-estado='CONSULTA'], .sol-estado[data-estado='PENDIENTE'] { background: rgba(245,124,0,.25); }
  `],
})
export class ListSolicitudesComponent implements OnInit {
  readonly etiqueta = ESTADO_ETIQUETA;
  readonly estados = Object.keys(ESTADO_ETIQUETA);
  estado = '';
  lista: any[] = [];
  textos: Record<number, string | undefined> = {};
  loading = false;
  guardando = false;

  constructor(private repositoryService: RepositoryService, private snack: MatSnackBar) {}

  ngOnInit(): void { void this.cargar(); }

  async cargar(): Promise<void> {
    this.loading = true;
    try {
      this.lista = (await firstValueFrom(this.repositoryService.solBandeja(this.estado ? { estado: this.estado } : {}))) || [];
    } catch (e: any) {
      this.snack.open(this.msg(e, 'No se pudo cargar la bandeja'), 'OK', { duration: 5000 });
    } finally {
      this.loading = false;
    }
  }

  private msg(e: any, fallback: string): string {
    const raw = String(e?.message || '').replace(/^.*Error invoking remote method '[^']+': (?:\w*Error: )?/s, '').trim();
    return raw || fallback;
  }

  private async accion(obs: () => any, ok: string): Promise<void> {
    this.guardando = true;
    try {
      await firstValueFrom(obs());
      this.snack.open(ok, 'OK', { duration: 3000 });
    } catch (e: any) {
      this.snack.open(this.msg(e, 'No se pudo completar'), 'OK', { duration: 6000 });
    } finally {
      this.guardando = false;
      await this.cargar();
    }
  }

  aprobar(s: any): Promise<void> {
    return this.accion(() => this.repositoryService.solAprobar(s.id, this.textos[s.id]?.trim() || undefined),
      'Vale autorizado: queda pendiente de pago en caja');
  }

  consultar(s: any): Promise<void> {
    return this.accion(() => this.repositoryService.solConsultar(s.id, this.textos[s.id]!.trim()), 'Consulta enviada al funcionario');
  }

  rechazar(s: any): Promise<void> {
    return this.accion(() => this.repositoryService.solRechazar(s.id, this.textos[s.id]!.trim()), 'Solicitud rechazada');
  }
}
