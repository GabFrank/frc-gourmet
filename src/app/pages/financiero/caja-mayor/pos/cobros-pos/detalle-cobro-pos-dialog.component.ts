import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { firstValueFrom } from 'rxjs';
import { RepositoryService } from 'src/app/database/repository.service';
import { CATALOGO_OPERACIONES_POS } from 'src/app/shared/utils/pos-operaciones.util';

interface DatoFila { etiqueta: string; valor: string }

/** Detalle de un cobro con POS: datos normalizados e intercambios crudos con el aparato. */
@Component({
  selector: 'app-detalle-cobro-pos-dialog',
  standalone: true,
  imports: [CommonModule, MatDialogModule, MatButtonModule, MatProgressSpinnerModule, DatePipe],
  templateUrl: './detalle-cobro-pos-dialog.component.html',
  styleUrls: ['./detalle-cobro-pos-dialog.component.scss'],
})
export class DetalleCobroPosDialogComponent implements OnInit {
  cargando = true;
  error = '';
  datos: DatoFila[] = [];
  log: any[] = [];

  constructor(private repo: RepositoryService, @Inject(MAT_DIALOG_DATA) public data: { token: string }) {}

  async ngOnInit(): Promise<void> {
    try {
      const r = await firstValueFrom(this.repo.posCobroDetalle(this.data.token));
      if (!r?.ok) { this.error = r?.mensaje || 'No se pudo cargar'; return; }
      const i = r.intento;
      const fmt = (n: any) => (n == null ? '' : Number(n).toLocaleString('es-PY'));
      const filas: [string, any][] = [
        ['Máquina', i.maquinaNombre], ['Operación', CATALOGO_OPERACIONES_POS.find((o) => o.codigo === i.operacion)?.etiqueta ?? i.operacion],
        ['Estado', i.estado], ['Mensaje', i.mensaje], ['Monto ₲', fmt(i.monto)], ['Monto aprobado ₲', fmt(i.montoAprobado)],
        ['Número enviado al POS', i.facturaNro], ['Autorización', i.codigoAutorizacion], ['Referencia', i.numeroReferencia],
        ['Tarjeta', [i.marca, i.panEnmascarado].filter(Boolean).join(' ')], ['Nombre de la tarjeta', i.nombreTarjeta],
        ['Emisor', i.issuerId], ['Medio', i.medio], ['Cuotas', i.cuotasInformadas], ['Terminal informada', i.terminalInformada],
        ['Comercio informado', i.comercioInformado], ['Venta', i.ventaId], ['Línea de pago', i.pagoDetalleId],
        ['A revisar', i.revisar ? i.motivoRevision || 'Sí' : ''], ['Resolución', [i.resolucion, i.observacionResolucion].filter(Boolean).join(' · ')],
        ['Integración', i.integracion],
      ];
      this.datos = filas.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([etiqueta, v]) => ({ etiqueta, valor: String(v) }));
      this.log = r.log ?? [];
    } catch (e: any) {
      this.error = e?.message || 'No se pudo cargar';
    } finally {
      this.cargando = false;
    }
  }
}
