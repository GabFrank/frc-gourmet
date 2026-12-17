import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { RedConveniosService, RedEmpresaParRow, RedEnvioRow, RedEstado } from './red-convenios.service';
import { MatTabsModule } from '@angular/material/tabs';
import { RedDeudasComponent } from './red-deudas.component';
import { RedPagosComponent } from './red-pagos.component';
import { RedCompensacionesComponent } from './red-compensaciones.component';
import { RedFuncionariosComponent } from './red-funcionarios.component';
import { RedVentasComponent } from './red-ventas.component';
import { RedCierresComponent } from './red-cierres.component';

/**
 * Red de convenios entre empresas (#381, G1): encender/apagar, empresas par, claves y bandeja de envíos.
 * La clave entrante se muestra UNA sola vez al emitirla (después solo queda su hash).
 */
@Component({
  selector: 'app-red-convenios',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatCardModule, MatButtonModule, MatIconModule, MatSlideToggleModule,
    MatFormFieldModule, MatInputModule, MatSelectModule, MatTooltipModule, MatSnackBarModule, MatProgressSpinnerModule, MatTabsModule,
    RedDeudasComponent, RedPagosComponent, RedCompensacionesComponent, RedFuncionariosComponent, RedVentasComponent, RedCierresComponent,
  ],
  template: `
  <div class="red">
    <div class="encabezado">
      <h2><mat-icon>hub</mat-icon> Red de convenios</h2>
      <mat-slide-toggle [checked]="estado?.habilitada" (change)="cambiarHabilitada($event.checked)" [disabled]="cargando">
        {{ estado?.habilitada ? 'Encendida' : 'Apagada' }}
      </mat-slide-toggle>
      <span class="espacio"></span>
      <button mat-stroked-button (click)="cargar()" [disabled]="cargando"><mat-icon>refresh</mat-icon> Actualizar</button>
    </div>
    <p class="ayuda" *ngIf="!estado?.habilitada">Apagada: no se envía ni se recibe nada. Encendela solo cuando las empresas estén configuradas.</p>
    <div class="error" *ngIf="error">{{ error }}</div>
    <mat-spinner *ngIf="cargando" diameter="32"></mat-spinner>

    <mat-card class="nueva-clave" *ngIf="claveNueva">
      <mat-card-title>Clave para {{ claveNueva.empresa }}</mat-card-title>
      <mat-card-content>
        <p>Pasásela a la otra empresa por un canal seguro. <b>No se vuelve a mostrar.</b></p>
        <code class="clave">{{ claveNueva.clave }}</code>
      </mat-card-content>
      <mat-card-actions><button mat-button (click)="claveNueva = null">Ya la guardé</button></mat-card-actions>
    </mat-card>

    <h3>Empresas</h3>
    <mat-card *ngFor="let e of estado?.empresas" class="empresa">
      <mat-card-title>{{ e.nombre }} <small>RUC {{ e.ruc }}</small>
        <span class="chip" [class.ok]="e.activo">{{ e.activo ? 'Activa' : 'Inactiva' }}</span></mat-card-title>
      <mat-card-content>
        <div>{{ e.urlApi }} · corte {{ e.diaCorte || 'fin de mes' }} · desde {{ e.inicioRed || '—' }}</div>
        <div>Cliente n.º {{ e.clienteId || 'falta' }} · proveedor n.º {{ e.proveedorId || 'falta' }}</div>
        <div>Clave para llamarla: <b>{{ e.tieneClaveSaliente ? 'cargada' : 'falta' }}</b></div>
        <div>Claves con las que nos llama:
          <span *ngFor="let c of e.clavesEntrantes" class="chip" [class.ok]="c.activa">{{ c.prefijo }}…
            <button mat-icon-button *ngIf="c.activa" matTooltip="Revocar" (click)="revocar(c.id)"><mat-icon>block</mat-icon></button>
          </span>
          <span *ngIf="!e.clavesEntrantes.length">ninguna</span>
        </div>
        <div class="fila">
          <mat-form-field appearance="outline" class="ancho">
            <mat-label>Clave que emitió {{ e.nombre }} para nosotros</mat-label>
            <input matInput type="password" [(ngModel)]="clavesSalientes[e.id]" autocomplete="off">
          </mat-form-field>
          <button mat-stroked-button (click)="guardarClaveSaliente(e)" [disabled]="!clavesSalientes[e.id]">Guardar clave</button>
        </div>
      </mat-card-content>
      <mat-card-actions>
        <button mat-button (click)="editar(e)"><mat-icon>edit</mat-icon> Editar</button>
        <button mat-button (click)="emitir(e)"><mat-icon>key</mat-icon> Emitir clave</button>
        <button mat-button (click)="ping(e)" [disabled]="!e.tieneClaveSaliente"><mat-icon>wifi_tethering</mat-icon> Probar conexión</button>
      </mat-card-actions>
    </mat-card>

    <mat-card class="form">
      <mat-card-title>{{ form.id ? 'Editar empresa' : 'Agregar empresa' }}</mat-card-title>
      <mat-card-content class="fila">
        <mat-form-field appearance="outline"><mat-label>Nombre</mat-label><input matInput [(ngModel)]="form.nombre"></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>RUC (número-DV)</mat-label><input matInput [(ngModel)]="form.ruc"></mat-form-field>
        <mat-form-field appearance="outline" class="ancho"><mat-label>URL de su sistema (https)</mat-label><input matInput [(ngModel)]="form.urlApi"></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Día de corte</mat-label><input matInput type="number" min="1" max="31" [(ngModel)]="form.diaCorte"></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>Inicio de la red</mat-label><input matInput type="date" [(ngModel)]="form.inicioRed"></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>N.º de cliente (para cobrarle)</mat-label><input matInput type="number" [(ngModel)]="form.clienteId"></mat-form-field>
        <mat-form-field appearance="outline"><mat-label>N.º de proveedor (para pagarle)</mat-label><input matInput type="number" [(ngModel)]="form.proveedorId"></mat-form-field>
        <mat-slide-toggle [(ngModel)]="form.activo">Activa</mat-slide-toggle>
      </mat-card-content>
      <mat-card-actions>
        <button mat-flat-button color="primary" (click)="guardarEmpresa()">Guardar</button>
        <button mat-button *ngIf="form.id" (click)="form = nuevaEmpresa()">Cancelar</button>
      </mat-card-actions>
    </mat-card>

    <mat-tab-group class="pestanas" animationDuration="0ms" mat-stretch-tabs="false">
      <mat-tab label="Deudas"><ng-template matTabContent><app-red-deudas [empresas]="estado?.empresas || []"></app-red-deudas></ng-template></mat-tab>
      <mat-tab label="Pagos"><ng-template matTabContent><app-red-pagos [empresas]="estado?.empresas || []"></app-red-pagos></ng-template></mat-tab>
      <mat-tab label="Compensaciones"><ng-template matTabContent><app-red-compensaciones [empresas]="estado?.empresas || []"></app-red-compensaciones></ng-template></mat-tab>
      <mat-tab label="Funcionarios"><ng-template matTabContent><app-red-funcionarios [empresas]="estado?.empresas || []"></app-red-funcionarios></ng-template></mat-tab>
      <mat-tab label="Compras a crédito"><ng-template matTabContent><app-red-ventas [empresas]="estado?.empresas || []"></app-red-ventas></ng-template></mat-tab>
      <mat-tab label="Cierres"><ng-template matTabContent><app-red-cierres [empresas]="estado?.empresas || []"></app-red-cierres></ng-template></mat-tab>
    </mat-tab-group>

    <h3>Bandeja de envíos
      <mat-form-field appearance="outline" class="filtro">
        <mat-select [(ngModel)]="filtro" (selectionChange)="cargarBandeja()" placeholder="Todos">
          <mat-option value="">Todos</mat-option>
          <mat-option *ngFor="let s of estados" [value]="s">{{ s }} ({{ estado?.bandeja?.[s] || 0 }})</mat-option>
        </mat-select>
      </mat-form-field>
    </h3>
    <table class="bandeja">
      <tr><th>#</th><th>Tipo</th><th>Empresa</th><th>Estado</th><th>Intentos</th><th>Último error</th><th></th></tr>
      <tr *ngFor="let b of bandeja">
        <td>{{ b.id }}</td><td>{{ b.tipo }}</td><td>{{ nombreEmpresa(b.empresaParId) }}</td>
        <td><span class="chip" [class.ok]="b.estado === 'ENVIADO'" [class.mal]="b.estado === 'ERROR'">{{ b.estado }}</span></td>
        <td>{{ b.intentos }}</td><td class="err">{{ b.ultimoError }}</td>
        <td><button mat-icon-button *ngIf="b.estado === 'ERROR'" matTooltip="Reintentar" (click)="reintentar(b)"><mat-icon>replay</mat-icon></button></td>
      </tr>
      <tr *ngIf="!bandeja.length"><td colspan="7" class="vacio">Sin envíos</td></tr>
    </table>
  </div>`,
  styles: [`
    .red { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
    .encabezado { display: flex; align-items: center; gap: 16px; }
    .encabezado h2 { display: flex; align-items: center; gap: 8px; margin: 0; }
    .espacio { flex: 1; }
    .ayuda { opacity: .75; margin: 0; }
    .error { color: #ef5350; }
    .fila { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
    .ancho { min-width: 320px; flex: 1; }
    .chip { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 12px; margin: 0 4px;
      background: rgba(127,127,127,.2); font-size: 12px; }
    .chip.ok { background: rgba(76,175,80,.25); }
    .chip.mal { background: rgba(239,83,80,.3); }
    .clave { display: block; padding: 8px; word-break: break-all; background: rgba(127,127,127,.15); border-radius: 4px; }
    .bandeja { width: 100%; border-collapse: collapse; }
    .bandeja th, .bandeja td { padding: 6px 8px; border-bottom: 1px solid rgba(127,127,127,.25); text-align: left; }
    .bandeja .err { max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .vacio { opacity: .6; text-align: center; }
    .filtro { width: 200px; margin-left: 12px; font-size: 13px; }
    small { opacity: .7; margin-left: 8px; font-weight: normal; }
  `],
})
export class RedConveniosComponent implements OnInit {
  estado: RedEstado | null = null;
  bandeja: RedEnvioRow[] = [];
  cargando = false;
  error = '';
  filtro = '';
  readonly estados = ['PENDIENTE', 'ENVIANDO', 'ENVIADO', 'ERROR'];
  claveNueva: { empresa: string; clave: string } | null = null;
  clavesSalientes: Record<number, string> = {};
  form: Partial<RedEmpresaParRow> = this.nuevaEmpresa();

  constructor(private red: RedConveniosService, private snack: MatSnackBar) {}

  ngOnInit(): void { this.cargar(); }

  nuevaEmpresa(): Partial<RedEmpresaParRow> {
    return { nombre: '', ruc: '', urlApi: 'https://', activo: false, diaCorte: null, inicioRed: null, clienteId: null, proveedorId: null };
  }

  private async hacer(fn: () => Promise<any>, ok?: string) {
    this.error = '';
    try {
      const r = await fn();
      if (ok) this.snack.open(ok, 'OK', { duration: 3000 });
      return r;
    } catch (e: any) {
      this.error = e?.message || String(e);
      return null;
    }
  }

  async cargar() {
    this.cargando = true;
    await this.hacer(async () => { this.estado = await this.red.estado(); await this.cargarBandeja(); });
    this.cargando = false;
  }

  async cargarBandeja() { this.bandeja = await this.red.bandeja(this.filtro); }

  nombreEmpresa(id: number) { return this.estado?.empresas.find((e) => e.id === id)?.nombre ?? `#${id}`; }

  async cambiarHabilitada(v: boolean) {
    await this.hacer(() => this.red.habilitar(v), v ? 'Red encendida' : 'Red apagada');
    await this.cargar();
  }

  editar(e: RedEmpresaParRow) { this.form = { ...e }; }

  async guardarEmpresa() {
    const r = await this.hacer(() => this.red.guardarEmpresa(this.form), 'Empresa guardada');
    if (r) { this.form = this.nuevaEmpresa(); await this.cargar(); }
  }

  async emitir(e: RedEmpresaParRow) {
    const r = await this.hacer(() => this.red.emitirClave(e.id));
    if (r) { this.claveNueva = { empresa: e.nombre, clave: r.clave }; await this.cargar(); }
  }

  async revocar(id: number) { await this.hacer(() => this.red.revocarClave(id), 'Clave revocada'); await this.cargar(); }

  async guardarClaveSaliente(e: RedEmpresaParRow) {
    const r = await this.hacer(() => this.red.guardarClaveSaliente(e.id, this.clavesSalientes[e.id]), 'Clave guardada');
    if (r) { this.clavesSalientes[e.id] = ''; await this.cargar(); }
  }

  async ping(e: RedEmpresaParRow) { await this.hacer(() => this.red.ping(e.id), 'Prueba encolada: mirá la bandeja'); await this.cargar(); }

  async reintentar(b: RedEnvioRow) { await this.hacer(() => this.red.reintentar(b.id), 'Vuelve a la cola'); await this.cargarBandeja(); }
}
