import { Component, ElementRef, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { AppImagePipe } from '../../../core/pipes/app-image.pipe';
import { ftCall, ftComprimirFoto, ftMensajeError } from '../funciones-tareas/ft-mobile.utils';
import {
  coordenadasDeLinkMaps, FICHA_CAMPO_ETIQUETA, FichaCampo, GRUPOS_SANGUINEOS, linkGoogleMaps,
} from '@frc/shared-core';

/** Centro por defecto del mapa si todavía no hay ubicación (Asunción). */
const CENTRO_DEFECTO = { lat: -25.2867, lng: -57.647 };
const FOTO_KB = 400;

/**
 * Mi perfil (PWA, permiso RRHH_SOLICITUD_PROPIA): el funcionario completa su ficha. Es requisito para
 * hacer solicitudes (vale). El servidor decide qué falta (`faltantes`); acá solo se muestra.
 * Nombre y CI: si RRHH ya los cargó, son de solo lectura (se pide la corrección).
 * Ver docs/planes/PLAN-solicitudes-funcionario.md.
 */
@Component({
  selector: 'app-mi-perfil',
  standalone: true,
  imports: [CommonModule, FormsModule, MatCardModule, MatIconModule, MatButtonModule, MatFormFieldModule, MatInputModule,
    MatSelectModule, MatProgressBarModule, MatSnackBarModule, AppImagePipe],
  template: `
    <div class="crud-page mp">
      <mat-progress-bar *ngIf="loading" mode="indeterminate"></mat-progress-bar>
      <p *ngIf="error" class="crud-error">{{ error }}</p>

      <ng-container *ngIf="ficha">
        <div class="mp-aviso" *ngIf="ficha.faltantes?.length; else completa">
          <mat-icon>assignment_late</mat-icon>
          <div>
            <b>Completá tu ficha para poder hacer solicitudes.</b>
            <div class="mp-faltan">Falta: {{ faltanTexto() }}</div>
          </div>
        </div>
        <ng-template #completa>
          <div class="mp-ok"><mat-icon>verified</mat-icon> Tu ficha está completa.</div>
        </ng-template>

        <mat-card appearance="outlined" class="mp-card">
          <div class="mp-titulo">Foto</div>
          <div class="mp-foto">
            <img *ngIf="ficha.imageUrl; else sinFoto" [src]="ficha.imageUrl | appImage" alt="Tu foto" />
            <ng-template #sinFoto><div class="mp-foto-vacia"><mat-icon>person</mat-icon></div></ng-template>
            <button mat-stroked-button (click)="fotoInput.click()" [disabled]="guardando">
              <mat-icon>photo_camera</mat-icon> {{ ficha.imageUrl ? 'Cambiar foto' : 'Sacar foto' }}
            </button>
            <input #fotoInput type="file" accept="image/*" capture="user" hidden (change)="subirFoto($event, 'perfil')" />
          </div>
        </mat-card>

        <mat-card appearance="outlined" class="mp-card">
          <div class="mp-titulo">Tus datos</div>
          <mat-form-field appearance="outline">
            <mat-label>Nombre</mat-label>
            <input matInput [(ngModel)]="f.nombre" [readonly]="!ficha.identidadEditable.nombre" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Apellido</mat-label>
            <input matInput [(ngModel)]="f.apellido" [readonly]="!ficha.identidadEditable.apellido" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Cédula de identidad</mat-label>
            <input matInput inputmode="numeric" [(ngModel)]="f.documento" [readonly]="!ficha.identidadEditable.documento" />
          </mat-form-field>
          <p class="mp-nota" *ngIf="!ficha.identidadEditable.nombre || !ficha.identidadEditable.documento">
            Tu nombre y tu cédula los carga RRHH. Si están mal, pedí la corrección a RRHH.
          </p>
          <p class="mp-nota" *ngIf="ficha.identidadSinVerificar">RRHH todavía no revisó tu nombre y tu cédula.</p>
          <mat-form-field appearance="outline">
            <mat-label>Teléfono</mat-label>
            <input matInput type="tel" inputmode="tel" [(ngModel)]="f.telefono" placeholder="0981 123 456" />
          </mat-form-field>
        </mat-card>

        <mat-card appearance="outlined" class="mp-card">
          <div class="mp-titulo">Dónde vivís</div>
          <button mat-flat-button color="primary" class="mp-ancho" (click)="usarGps()" [disabled]="buscandoGps">
            <mat-icon>my_location</mat-icon> {{ buscandoGps ? 'Buscando…' : 'Estoy en mi casa: usar mi ubicación' }}
          </button>
          <div #mapa class="mp-mapa"></div>
          <p class="mp-nota" *ngIf="f.lat !== null">Si el punto no está justo en tu casa, arrastralo.
            <a [href]="linkMaps()" target="_blank" rel="noopener">Ver en Google Maps</a></p>
          <mat-form-field appearance="outline">
            <mat-label>O pegá el link de Google Maps</mat-label>
            <input matInput [(ngModel)]="linkPegado" (ngModelChange)="leerLink()" placeholder="https://www.google.com/maps/…" />
            <mat-hint *ngIf="avisoLink">{{ avisoLink }}</mat-hint>
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Referencia (cómo llegar)</mat-label>
            <input matInput [(ngModel)]="f.direccionReferencia" placeholder="Casa de rejas verdes, frente a la despensa" />
          </mat-form-field>
        </mat-card>

        <mat-card appearance="outlined" class="mp-card">
          <div class="mp-titulo">Contacto de emergencia</div>
          <mat-form-field appearance="outline">
            <mat-label>Nombre</mat-label>
            <input matInput [(ngModel)]="f.emergenciaNombre" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Teléfono</mat-label>
            <input matInput type="tel" inputmode="tel" [(ngModel)]="f.emergenciaTelefono" />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Parentesco (opcional)</mat-label>
            <input matInput [(ngModel)]="f.emergenciaParentesco" placeholder="Madre, hermano, pareja…" />
          </mat-form-field>
        </mat-card>

        <mat-card appearance="outlined" class="mp-card">
          <div class="mp-titulo">Opcional</div>
          <mat-form-field appearance="outline">
            <mat-label>Grupo sanguíneo</mat-label>
            <mat-select [(ngModel)]="f.grupoSanguineo">
              <mat-option [value]="null">—</mat-option>
              <mat-option *ngFor="let g of grupos" [value]="g">{{ g === 'NO_SABE' ? 'No sé' : g }}</mat-option>
            </mat-select>
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>Enfermedad crónica o alergia</mat-label>
            <textarea matInput rows="2" [(ngModel)]="f.condicionesSalud"></textarea>
          </mat-form-field>
          <button mat-stroked-button (click)="cedulaInput.click()" [disabled]="guardando">
            <mat-icon>badge</mat-icon> {{ cedulaSubida ? 'Cédula subida ✓' : 'Sacar foto de la cédula' }}
          </button>
          <input #cedulaInput type="file" accept="image/*" capture="environment" hidden (change)="subirFoto($event, 'cedula')" />
        </mat-card>

        <p class="mp-consentimiento">
          Usamos estos datos para avisar a tu contacto si te pasa algo en el trabajo, para encontrarte en una emergencia
          y para tus trámites de RRHH. Tu salud solo la ve quien tiene permiso de RRHH. No se comparten fuera de la empresa.
        </p>

        <button mat-flat-button color="primary" class="mp-ancho mp-guardar" (click)="guardar()" [disabled]="guardando">
          <mat-icon>save</mat-icon> Guardar
        </button>
      </ng-container>
    </div>
  `,
  styles: [`
    .mp { padding-bottom: 32px; }
    .mp-card { margin: 10px 0; padding: 12px; display: flex; flex-direction: column; }
    .mp-titulo { font-weight: 600; margin-bottom: 8px; }
    .mp-aviso { display: flex; gap: 8px; padding: 10px 12px; border-radius: 8px; background: var(--mat-sys-error-container); color: var(--mat-sys-on-error-container); }
    .mp-ok { display: flex; gap: 8px; align-items: center; padding: 10px 12px; border-radius: 8px; background: var(--mat-sys-secondary-container); color: var(--mat-sys-on-secondary-container); }
    .mp-faltan { font-size: 13px; margin-top: 2px; }
    .mp-foto { display: flex; align-items: center; gap: 12px; }
    .mp-foto img, .mp-foto-vacia { width: 84px; height: 84px; border-radius: 50%; object-fit: cover; }
    .mp-foto-vacia { display: flex; align-items: center; justify-content: center; background: var(--mat-sys-surface-variant); }
    .mp-foto-vacia mat-icon { font-size: 40px; width: 40px; height: 40px; }
    .mp-mapa { height: 220px; border-radius: 8px; margin: 10px 0 4px; z-index: 0; }
    .mp-nota { font-size: 13px; opacity: .8; margin: 0 0 8px; }
    .mp-ancho { width: 100%; }
    .mp-guardar { margin-top: 8px; height: 48px; }
    .mp-consentimiento { font-size: 12px; opacity: .75; margin: 8px 2px; }
    mat-form-field { width: 100%; }
  `],
})
export class MiPerfilPage implements OnInit, OnDestroy {
  @ViewChild('mapa') mapaEl?: ElementRef<HTMLDivElement>;
  private snack = inject(MatSnackBar);

  readonly grupos = GRUPOS_SANGUINEOS;
  loading = false;
  guardando = false;
  buscandoGps = false;
  error = '';
  ficha: any = null;
  f: any = {};
  linkPegado = '';
  avisoLink = '';
  cedulaSubida = false;
  private L: any = null;
  private mapa: any = null;
  private marcador: any = null;

  ngOnInit(): void { this.cargar(); }

  ngOnDestroy(): void { this.mapa?.remove(); }

  async cargar(): Promise<void> {
    this.loading = true;
    this.error = '';
    try {
      this.aplicar(await ftCall('mi-ficha-get'));
    } catch (e) {
      this.error = ftMensajeError(e, 'No se pudo cargar tu ficha');
    } finally {
      this.loading = false;
    }
  }

  private aplicar(v: any): void {
    this.ficha = v;
    this.f = {
      nombre: v.nombre ?? '', apellido: v.apellido ?? '', documento: v.documento ?? '', telefono: v.telefono ?? '',
      lat: v.lat ?? null, lng: v.lng ?? null, direccionReferencia: v.direccionReferencia ?? '', direccionOrigen: v.direccionOrigen ?? null,
      emergenciaNombre: v.emergenciaNombre ?? '', emergenciaTelefono: v.emergenciaTelefono ?? '', emergenciaParentesco: v.emergenciaParentesco ?? '',
      grupoSanguineo: v.grupoSanguineo ?? null, condicionesSalud: v.condicionesSalud ?? '',
    };
    setTimeout(() => this.prepararMapa(), 0);
  }

  faltanTexto(): string {
    return (this.ficha?.faltantes ?? []).map((c: FichaCampo) => FICHA_CAMPO_ETIQUETA[c] ?? c).join(', ');
  }

  linkMaps(): string { return linkGoogleMaps(this.f.lat, this.f.lng); }

  /** Leaflet se carga solo en esta página. */
  private async prepararMapa(): Promise<void> {
    if (!this.mapaEl || this.mapa) { this.moverMarcador(); return; }
    this.L = await import('leaflet');
    const L = this.L;
    const centro = this.f.lat !== null ? { lat: this.f.lat, lng: this.f.lng } : CENTRO_DEFECTO;
    this.mapa = L.map(this.mapaEl.nativeElement, { attributionControl: true }).setView([centro.lat, centro.lng], this.f.lat !== null ? 17 : 12);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(this.mapa);
    this.mapa.on('click', (ev: any) => this.fijar(ev.latlng.lat, ev.latlng.lng, 'MAPA'));
    this.moverMarcador();
  }

  private moverMarcador(): void {
    if (!this.mapa || !this.L || this.f.lat === null) return;
    const L = this.L;
    const p: [number, number] = [this.f.lat, this.f.lng];
    if (!this.marcador) {
      const icono = L.divIcon({ className: '', html: '<div style="font-size:34px;line-height:34px;transform:translate(-50%,-100%)">📍</div>', iconSize: [0, 0] });
      this.marcador = L.marker(p, { draggable: true, icon: icono }).addTo(this.mapa);
      this.marcador.on('dragend', () => { const ll = this.marcador.getLatLng(); this.fijar(ll.lat, ll.lng, 'MAPA', false); });
    } else {
      this.marcador.setLatLng(p);
    }
    this.mapa.setView(p, Math.max(this.mapa.getZoom(), 16));
  }

  private fijar(lat: number, lng: number, origen: string, mover = true): void {
    this.f.lat = Number(lat.toFixed(7));
    this.f.lng = Number(lng.toFixed(7));
    this.f.direccionOrigen = origen;
    if (mover) this.moverMarcador();
  }

  usarGps(): void {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      this.snack.open('Tu celular no permite usar la ubicación: marcala en el mapa', 'OK', { duration: 4000 });
      return;
    }
    this.buscandoGps = true;
    navigator.geolocation.getCurrentPosition(
      (p) => { this.buscandoGps = false; this.fijar(p.coords.latitude, p.coords.longitude, 'GPS'); },
      () => { this.buscandoGps = false; this.snack.open('No se pudo leer tu ubicación. Activá el GPS o marcala en el mapa.', 'OK', { duration: 5000 }); },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  }

  leerLink(): void {
    const r = coordenadasDeLinkMaps(this.linkPegado);
    if (r.ok) { this.avisoLink = 'Ubicación tomada del link ✓'; this.fijar(r.lat, r.lng, 'LINK'); return; }
    this.avisoLink = r.motivo === 'LINK_CORTO'
      ? 'Ese link es corto: abrilo, y copiá el link largo de la barra del navegador.'
      : r.motivo === 'SIN_COORDENADAS' ? 'No encontramos la ubicación en ese link.' : '';
  }

  async subirFoto(ev: Event, tipo: 'perfil' | 'cedula'): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.guardando = true;
    try {
      const data = await ftComprimirFoto(file, FOTO_KB);
      if (tipo === 'perfil') this.aplicarSinPerder(await ftCall('mi-ficha-foto', data));
      else { await ftCall('mi-ficha-cedula', data); this.cedulaSubida = true; }
      this.snack.open('Foto guardada', 'OK', { duration: 2500 });
    } catch (e) {
      this.snack.open(ftMensajeError(e, 'No se pudo guardar la foto'), 'OK', { duration: 5000 });
    } finally {
      this.guardando = false;
    }
  }

  /** Actualiza la ficha del servidor sin borrar lo que el funcionario escribió y todavía no guardó. */
  private aplicarSinPerder(v: any): void {
    const borrador = { ...this.f };
    this.aplicar(v);
    this.f = { ...this.f, ...borrador };
  }

  async guardar(): Promise<void> {
    this.guardando = true;
    try {
      const d: any = { ...this.f };
      if (!this.ficha.identidadEditable.nombre) delete d.nombre;
      if (!this.ficha.identidadEditable.apellido) delete d.apellido;
      if (!this.ficha.identidadEditable.documento) delete d.documento;
      this.aplicar(await ftCall('mi-ficha-guardar', d));
      this.snack.open(this.ficha.faltantes.length ? 'Guardado. Todavía falta completar algunos datos.' : 'Ficha completa ✓', 'OK', { duration: 3500 });
    } catch (e) {
      this.snack.open(ftMensajeError(e, 'No se pudo guardar'), 'OK', { duration: 5000 });
    } finally {
      this.guardando = false;
    }
  }
}
