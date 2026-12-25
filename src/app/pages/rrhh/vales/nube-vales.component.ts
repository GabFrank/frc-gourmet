import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBarModule, MatSnackBar } from '@angular/material/snack-bar';

/**
 * Nube fase 0 (PLAN-nube-fase0.md, 3.6). Una sola pantalla para los dos lados:
 * - En la nube (responde `nube-estado`): barra «datos al HH:MM», pedir un vale y ver el estado de cada pedido.
 * - En el local: los vales que llegaron desde la nube y siguen SOLICITADOS, para confirmarlos o anularlos en Vales.
 */
interface EstadoNube { copiaHora: string | null; copiaActiva: string | null; alerta: string | null; bandejaAbierta: boolean }

const ESTADO_PEDIDO: Record<string, string> = {
  PENDIENTE: 'Esperando al local',
  TOMADO: 'El local lo está cargando',
  APLICADO: 'Cargado en el local (solicitado)',
  RECHAZADO: 'Rechazado por el local',
  CANCELADO: 'Cancelado',
  SIN_CONFIRMAR: 'Sin confirmar: el local no respondió. Revisalo con RRHH antes de pedirlo de nuevo',
};

@Component({
  selector: 'app-nube-vales',
  standalone: true,
  imports: [CommonModule, FormsModule, MatButtonModule, MatIconModule, MatCardModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatSnackBarModule],
  template: `
    <div class="nube-wrap">
      <ng-container *ngIf="cargando">Cargando…</ng-container>

      <ng-container *ngIf="!cargando && estado">
        <div class="barra" [class.alerta]="estado.alerta">
          <mat-icon>cloud</mat-icon>
          <span>Nube de solo lectura · datos al <b>{{ estado.copiaHora || 'sin copia todavía' }}</b></span>
          <span *ngIf="estado.alerta" class="aviso">· {{ estado.alerta }}</span>
        </div>

        <mat-card class="card">
          <h3>Pedir un vale</h3>
          <p class="nota">Llega al local cuando esté prendido y queda <b>solicitado</b>: se confirma y se paga allá, como siempre.</p>
          <p class="nota cerrada" *ngIf="!estado.bandejaAbierta">La carga de vales desde la nube está cerrada.</p>
          <div class="form">
            <mat-form-field appearance="outline">
              <mat-label>Funcionario</mat-label>
              <mat-select [(ngModel)]="form.funcionarioId">
                <mat-option *ngFor="let f of funcionarios" [value]="f.id">{{ nombre(f) }}</mat-option>
              </mat-select>
            </mat-form-field>
            <mat-form-field appearance="outline">
              <mat-label>Moneda</mat-label>
              <mat-select [(ngModel)]="form.monedaId">
                <mat-option *ngFor="let m of monedas" [value]="m.id">{{ m.denominacion || m.simbolo }}</mat-option>
              </mat-select>
            </mat-form-field>
            <mat-form-field appearance="outline">
              <mat-label>Monto</mat-label>
              <input matInput type="number" min="1" [(ngModel)]="form.monto" />
            </mat-form-field>
            <mat-form-field appearance="outline" class="ancho">
              <mat-label>Descripción</mat-label>
              <input matInput maxlength="500" [(ngModel)]="form.descripcion" />
            </mat-form-field>
            <button mat-flat-button color="primary" (click)="pedir()" [disabled]="enviando || !estado.bandejaAbierta || !form.funcionarioId || !form.monedaId || !(form.monto > 0)">
              Pedir vale
            </button>
          </div>
        </mat-card>

        <mat-card class="card">
          <h3>Mis pedidos</h3>
          <table class="tabla" *ngIf="pedidos.length; else sinPedidos">
            <tr><th>Fecha</th><th>Funcionario</th><th>Monto</th><th>Estado</th><th>Detalle</th></tr>
            <tr *ngFor="let p of pedidos">
              <td>{{ p.creado_en | date: 'dd/MM HH:mm' }}</td>
              <td>{{ nombrePorId(p.payloadObj?.funcionarioId) }}</td>
              <td>{{ p.payloadObj?.monto | number: '1.0-2' }}</td>
              <td><span class="chip" [ngClass]="p.estado">{{ textoEstado(p.estado) }}</span></td>
              <td>{{ p.estado === 'APLICADO' ? 'Vale #' + p.vale_id : (p.motivo || '') }}</td>
            </tr>
          </table>
          <ng-template #sinPedidos><p class="nota">Todavía no pediste ningún vale.</p></ng-template>
        </mat-card>
      </ng-container>

      <ng-container *ngIf="!cargando && !estado">
        <mat-card class="card">
          <h3>Vales pedidos desde la nube, pendientes de confirmar</h3>
          <p class="nota">Llegaron como solicitados. Confirmalos o anulalos en RRHH › Vales; mientras tanto no mueven caja.</p>
          <table class="tabla" *ngIf="remotos.length; else sinRemotos">
            <tr><th>#</th><th>Fecha</th><th>Funcionario</th><th>Monto</th><th>Descripción</th></tr>
            <tr *ngFor="let v of remotos">
              <td>{{ v.id }}</td>
              <td>{{ v.fecha | date: 'dd/MM/yyyy' }}</td>
              <td>{{ nombre(v.funcionario) }}</td>
              <td>{{ v.moneda?.simbolo }} {{ v.monto | number: '1.0-2' }}</td>
              <td>{{ v.descripcion }}</td>
            </tr>
          </table>
          <ng-template #sinRemotos><p class="nota">No hay vales de la nube pendientes.</p></ng-template>
        </mat-card>
      </ng-container>
    </div>
  `,
  styles: [`
    .nube-wrap { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
    .barra { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 8px; background: rgba(33,150,243,.12); }
    .barra.alerta { background: rgba(244,67,54,.15); }
    .aviso { color: #e53935; }
    .card { padding: 16px; }
    .nota { opacity: .8; margin: 0 0 8px; }
    .cerrada { color: #e53935; opacity: 1; }
    .form { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
    .form mat-form-field { width: 200px; }
    .form .ancho { width: 320px; }
    .tabla { width: 100%; border-collapse: collapse; }
    .tabla th, .tabla td { text-align: left; padding: 6px 8px; border-bottom: 1px solid rgba(128,128,128,.25); }
    .chip { padding: 2px 8px; border-radius: 10px; font-size: 12px; background: rgba(128,128,128,.2); }
    .chip.APLICADO { background: rgba(76,175,80,.25); }
    .chip.RECHAZADO, .chip.CANCELADO, .chip.SIN_CONFIRMAR { background: rgba(244,67,54,.25); }
  `],
})
export class NubeValesComponent implements OnInit {
  cargando = true;
  enviando = false;
  estado: EstadoNube | null = null;
  funcionarios: any[] = [];
  monedas: any[] = [];
  pedidos: any[] = [];
  remotos: any[] = [];
  form: { funcionarioId?: number; monedaId?: number; monto?: any; descripcion?: string } = {};

  constructor(private snack: MatSnackBar) {}

  private async call<T>(channel: string, ...args: any[]): Promise<T> {
    const api = (window as any).api;
    if (!api?.callIpc) throw new Error('No disponible');
    try {
      return await api.callIpc(channel, ...args);
    } catch (e: any) {
      throw new Error(String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
    }
  }

  async ngOnInit(): Promise<void> {
    try {
      this.estado = await this.call<EstadoNube>('nube-estado');
    } catch {
      this.estado = null; // en el local no existe: muestra los vales remotos pendientes
    }
    try {
      if (this.estado) {
        const [f, m] = await Promise.all([this.call<any[]>('get-funcionarios', { activo: true }), this.call<any[]>('get-monedas')]);
        this.funcionarios = (f ?? []).filter((x) => x.activo !== false);
        this.monedas = m ?? [];
        this.form.monedaId = this.monedas.find((x) => x.principal)?.id ?? this.monedas[0]?.id;
        await this.cargarPedidos();
      } else {
        this.remotos = (await this.call<any[]>('get-vales-remotos-pendientes')) ?? [];
      }
    } catch (e: any) {
      this.snack.open(e.message, 'Cerrar', { duration: 5000 });
    }
    this.cargando = false;
  }

  async cargarPedidos(): Promise<void> {
    const rows = (await this.call<any[]>('nube-pedidos-listar')) ?? [];
    this.pedidos = rows.map((r) => ({ ...r, payloadObj: this.parse(r.payload) }));
  }

  async pedir(): Promise<void> {
    this.enviando = true;
    try {
      await this.call('nube-pedido-vale-crear', { ...this.form, monto: Number(this.form.monto) });
      this.snack.open('Vale pedido: llega al local cuando esté prendido', 'OK', { duration: 4000 });
      this.form = { monedaId: this.form.monedaId };
      await this.cargarPedidos();
    } catch (e: any) {
      this.snack.open(e.message, 'Cerrar', { duration: 6000 });
    }
    this.enviando = false;
  }

  textoEstado(e: string): string { return ESTADO_PEDIDO[e] ?? e; }
  nombre(f: any): string { return f?.persona?.nombre ?? (f?.id ? `#${f.id}` : ''); }
  nombrePorId(id: number): string { return this.nombre(this.funcionarios.find((f) => f.id === id)) || `#${id}`; }
  private parse(s: any): any { try { return typeof s === 'string' ? JSON.parse(s) : s; } catch { return null; } }
}
