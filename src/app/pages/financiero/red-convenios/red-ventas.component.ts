import { Component, Input, OnChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { RedConveniosService, RedEmpresaParRow, RedVentaRow } from './red-convenios.service';
import { formatoRed, RED_ESTILOS } from './red-estilos';

/**
 * Red de convenios, G4 v2 (#381): compras a crédito venta por venta. «Recibidas» son las de nuestros funcionarios en
 * otras empresas (RRHH reclama, no descuenta o vincula); «Emitidas», las de funcionarios de otras empresas acá
 * (se anulan, corrigen o se rechaza un reclamo).
 */
@Component({
  selector: 'app-red-ventas',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatButtonModule, MatIconModule, MatFormFieldModule, MatInputModule, MatSelectModule,
    MatTooltipModule, MatSnackBarModule,
  ],
  template: `
  <h3>Compras a crédito
    <mat-form-field appearance="outline" class="filtro">
      <mat-label>Vista</mat-label>
      <mat-select [(ngModel)]="rol" (selectionChange)="cargar()">
        <mat-option value="EMPLEADORA">Recibidas (nuestros funcionarios)</mat-option>
        <mat-option value="VENDEDORA">Emitidas (vendimos nosotros)</mat-option>
      </mat-select>
    </mat-form-field>
    <mat-form-field appearance="outline" class="filtro">
      <mat-label>Empresa</mat-label>
      <mat-select [(ngModel)]="empresaId" (selectionChange)="cargar()">
        <mat-option [value]="null">Todas</mat-option>
        <mat-option *ngFor="let e of empresas" [value]="e.id">{{ e.nombre }}</mat-option>
      </mat-select>
    </mat-form-field>
    <mat-form-field appearance="outline" class="filtro">
      <mat-label>Estado</mat-label>
      <mat-select [(ngModel)]="estado" (selectionChange)="cargar()">
        <mat-option value="">Todos</mat-option>
        <mat-option *ngFor="let s of estados" [value]="s">{{ s }}</mat-option>
      </mat-select>
    </mat-form-field>
    <mat-form-field appearance="outline" class="filtro corto">
      <mat-label>Período</mat-label>
      <input matInput placeholder="aaaa-mm" [(ngModel)]="periodo" (change)="cargar()">
    </mat-form-field>
  </h3>
  <div class="error" *ngIf="error">{{ error }}</div>
  <div class="fila">
    <mat-form-field appearance="outline" class="ancho"><mat-label>Motivo / nota / evidencia</mat-label>
      <input matInput [(ngModel)]="motivo" maxlength="500"></mat-form-field>
    <mat-form-field appearance="outline" *ngIf="rol === 'EMPLEADORA'"><mat-label>Tipo de reclamo</mat-label>
      <mat-select [(ngModel)]="motivoReclamo">
        <mat-option value="NO_RECONOCIDA">No la reconoce</mat-option>
        <mat-option value="MONTO">Monto</mat-option>
        <mat-option value="NO_ES_FUNCIONARIO">No es funcionario</mat-option>
      </mat-select></mat-form-field>
    <mat-form-field appearance="outline" *ngIf="rol === 'EMPLEADORA'"><mat-label>N.º de funcionario (vincular)</mat-label>
      <input matInput type="number" [(ngModel)]="funcionarioId"></mat-form-field>
    <mat-form-field appearance="outline" *ngIf="rol === 'VENDEDORA'"><mat-label>Monto nuevo (corregir)</mat-label>
      <input matInput type="number" min="1" [(ngModel)]="montoNuevo"></mat-form-field>
    <button mat-stroked-button *ngIf="rol === 'VENDEDORA' && empresaId" (click)="sincronizar()"
      matTooltip="Manda a la empresa elegida las ventas a crédito de sus funcionarios desde el inicio de la red">
      <mat-icon>sync</mat-icon> Sincronizar ventas</button>
  </div>
  <table class="tabla">
    <tr><th>Fecha</th><th>Funcionario</th><th>Empresa</th><th>Comprobante</th><th>Período</th><th class="num">Monto</th><th class="num">Descontado</th><th>Estado</th><th></th></tr>
    <tr *ngFor="let v of ventas">
      <td>{{ (v.fecha | slice:0:16).replace('T', ' ') }}</td>
      <td>{{ v.nombre || v.idRemotoFuncionario }}<div class="vacio" *ngIf="v.documentoCanonico">{{ v.documentoCanonico }}</div></td>
      <td>{{ nombre(v.empresaParId) }}</td>
      <td>{{ v.numeroComprobante || '—' }}</td>
      <td>{{ v.periodo }}<div class="err" *ngIf="v.fueraTermino">fuera de término</div></td>
      <td class="num">{{ fmt(v.monto) }}<div class="vacio" *ngIf="+v.montoOriginal !== +v.monto">antes {{ fmt(v.montoOriginal) }}</div></td>
      <td class="num">{{ fmt(v.montoDescontado) }}</td>
      <td><span class="chip" [class.ok]="v.estado === 'VIGENTE'" [class.mal]="v.estado === 'EN_RECLAMO' || v.estado === 'ANULADA'">{{ v.estado }}</span>
        <div class="err" *ngIf="v.reclamoMotivo && v.estado === 'EN_RECLAMO'">{{ v.reclamoMotivo }} {{ v.reclamoNota }}</div></td>
      <td class="acciones" *ngIf="rol === 'EMPLEADORA'">
        <button mat-icon-button *ngIf="v.estado === 'VIGENTE'" matTooltip="Reclamar (tipo y nota de arriba)" (click)="accion('reclamar', v)"><mat-icon>report</mat-icon></button>
        <button mat-icon-button *ngIf="v.estado === 'EN_RECLAMO'" matTooltip="Retirar reclamo" (click)="accion('retirar', v)"><mat-icon>undo</mat-icon></button>
        <button mat-icon-button *ngIf="v.estado === 'VIGENTE'" matTooltip="No descontar al funcionario (motivo de arriba)" (click)="accion('noDescontar', v)"><mat-icon>money_off</mat-icon></button>
        <button mat-icon-button *ngIf="v.estado === 'PENDIENTE_VINCULO'" matTooltip="Vincular al funcionario de arriba" (click)="accion('vincular', v)"><mat-icon>link</mat-icon></button>
      </td>
      <td class="acciones" *ngIf="rol === 'VENDEDORA'">
        <button mat-icon-button *ngIf="v.estado !== 'ANULADA'" matTooltip="Corregir monto (monto y motivo de arriba)" (click)="accion('corregir', v)"><mat-icon>edit</mat-icon></button>
        <button mat-icon-button *ngIf="v.estado === 'EN_RECLAMO'" matTooltip="Rechazar reclamo (evidencia arriba)" (click)="accion('rechazar', v)"><mat-icon>gavel</mat-icon></button>
        <button mat-icon-button *ngIf="v.estado !== 'ANULADA'" matTooltip="Anular (motivo de arriba)" (click)="accion('anular', v)"><mat-icon>block</mat-icon></button>
      </td>
    </tr>
    <tr *ngIf="!ventas.length"><td colspan="9" class="vacio">Sin compras</td></tr>
  </table>`,
  styles: [RED_ESTILOS],
})
export class RedVentasComponent implements OnChanges {
  @Input() empresas: RedEmpresaParRow[] = [];
  readonly estados = ['VIGENTE', 'PENDIENTE_VINCULO', 'EN_RECLAMO', 'NO_DESCONTAR', 'ANULADA'];
  rol: 'EMPLEADORA' | 'VENDEDORA' = 'EMPLEADORA';
  empresaId: number | null = null;
  estado = '';
  periodo = '';
  ventas: RedVentaRow[] = [];
  motivo = '';
  motivoReclamo = 'NO_RECONOCIDA';
  funcionarioId: number | null = null;
  montoNuevo: number | null = null;
  error = '';
  private iniciado = false;

  constructor(private red: RedConveniosService, private snack: MatSnackBar) {}

  ngOnChanges(): void {
    if (!this.iniciado) { this.iniciado = true; this.cargar(); }
  }

  nombre(id: number) { return this.empresas.find((e) => e.id === id)?.nombre ?? String(id); }
  fmt(m: number | string | null | undefined) { return formatoRed(m == null ? null : String(m), 'PYG'); }

  private async hacer(fn: () => Promise<any>, ok?: string) {
    this.error = '';
    try {
      const r = await fn();
      if (ok) this.snack.open(ok, 'OK', { duration: 3000 });
      return r ?? true;
    } catch (e: any) {
      this.error = e?.message || String(e);
      return null;
    }
  }

  async cargar() {
    await this.hacer(async () => {
      this.ventas = await this.red.ventas({ rol: this.rol, empresaParId: this.empresaId, estado: this.estado, periodo: this.periodo.trim() });
    });
  }

  async sincronizar() {
    if (!this.empresaId) return;
    const n = await this.hacer(() => this.red.sincronizarVentas(this.empresaId as number));
    if (n !== null) { this.snack.open(`Ventas enviadas: ${n}`, 'OK', { duration: 3000 }); await this.cargar(); }
  }

  async accion(que: 'reclamar' | 'retirar' | 'noDescontar' | 'vincular' | 'corregir' | 'rechazar' | 'anular', v: RedVentaRow) {
    const m = this.motivo.trim();
    if (['noDescontar', 'corregir', 'rechazar', 'anular'].includes(que) && !m) { this.error = 'Escribí el motivo arriba de la tabla'; return; }
    if (que === 'vincular' && !Number(this.funcionarioId)) { this.error = 'Escribí el número de funcionario'; return; }
    if (que === 'corregir' && !(Number(this.montoNuevo) > 0)) { this.error = 'Escribí el monto nuevo'; return; }
    const ops = {
      reclamar: () => this.red.reclamarVenta(v.uuid, this.motivoReclamo, m),
      retirar: () => this.red.retirarReclamo(v.uuid),
      noDescontar: () => this.red.noDescontar(v.uuid, m),
      vincular: () => this.red.vincularVenta(v.uuid, Number(this.funcionarioId)),
      corregir: () => this.red.corregirVenta(v.uuid, Number(this.montoNuevo), m),
      rechazar: () => this.red.rechazarReclamo(v.uuid, m),
      anular: () => this.red.anularVenta(v.uuid, m),
    };
    const textos = {
      reclamar: 'Reclamo enviado', retirar: 'Reclamo retirado', noDescontar: 'Marcada para no descontar', vincular: 'Vinculada',
      corregir: 'Monto corregido', rechazar: 'Reclamo rechazado', anular: 'Venta anulada',
    };
    if (await this.hacer(ops[que], textos[que])) { this.motivo = ''; await this.cargar(); }
  }
}
