/**
 * Participantes de una encuesta (votaciones v2): grupos enteros y/o funcionarios sueltos,
 * cada uno con rol EVALUADOR, EVALUADO o AMBOS. Se guarda todo junto con
 * dr-set-participantes-encuesta (reemplaza la lista). Las sesiones ya abiertas no cambian:
 * congelan sus participantes al abrirse.
 */
import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { DisciplinaApiService, DrRolParticipante, drMensajeError } from '../disciplina-api.service';

export interface ParticipantesEncuestaDialogData {
  encuestaId: number;
  titulo: string;
  grupos: { valor: number; label: string }[];
  funcionarios: { valor: number; label: string }[];
}

interface FilaParticipante {
  grupoId: number | null;
  funcionarioId: number | null;
  nombre: string;
  rol: DrRolParticipante;
}

@Component({
  selector: 'app-participantes-encuesta-dialog',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatSelectModule,
    MatIconModule, MatTooltipModule, MatProgressSpinnerModule,
  ],
  templateUrl: './participantes-encuesta-dialog.component.html',
  styleUrls: ['./participantes-encuesta-dialog.component.scss'],
})
export class ParticipantesEncuestaDialogComponent implements OnInit {
  readonly roles: { valor: DrRolParticipante; label: string }[] = [
    { valor: 'AMBOS', label: 'EVALUADOR Y EVALUADO' },
    { valor: 'EVALUADOR', label: 'SOLO EVALUADOR (VOTA)' },
    { valor: 'EVALUADO', label: 'SOLO EVALUADO (RECIBE VOTOS)' },
  ];

  filas: FilaParticipante[] = [];
  cargando = true;
  guardando = false;
  error = '';

  nuevoGrupoId: number | null = null;
  nuevoGrupoRol: DrRolParticipante = 'AMBOS';
  nuevoFuncionarioId: number | null = null;
  nuevoFuncionarioRol: DrRolParticipante = 'AMBOS';

  constructor(
    private api: DisciplinaApiService,
    private dialogRef: MatDialogRef<ParticipantesEncuestaDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: ParticipantesEncuestaDialogData,
  ) {}

  async ngOnInit(): Promise<void> {
    try {
      const lista = (await this.api.getParticipantesEncuesta(this.data.encuestaId)) ?? [];
      this.filas = lista.map((p) => ({
        grupoId: p.grupoId ?? null,
        funcionarioId: p.funcionarioId ?? null,
        nombre: (p.grupoId ? p.grupoNombre : p.funcionarioNombre)
          ?? (p.grupoId ? this.nombreGrupo(p.grupoId) : this.nombreFuncionario(p.funcionarioId!)),
        rol: p.rol ?? 'AMBOS',
      }));
    } catch (e) {
      this.error = drMensajeError(e);
    } finally {
      this.cargando = false;
    }
  }

  get grupos(): FilaParticipante[] { return this.filas.filter((f) => f.grupoId); }
  get sueltos(): FilaParticipante[] { return this.filas.filter((f) => !f.grupoId); }
  get gruposDisponibles() { return this.data.grupos.filter((g) => !this.filas.some((f) => f.grupoId === g.valor)); }
  get funcionariosDisponibles() { return this.data.funcionarios.filter((x) => !this.filas.some((f) => f.funcionarioId === x.valor)); }

  private nombreGrupo(id: number): string { return this.data.grupos.find((g) => g.valor === id)?.label ?? `GRUPO #${id}`; }
  private nombreFuncionario(id: number): string { return this.data.funcionarios.find((f) => f.valor === id)?.label ?? `#${id}`; }

  agregarGrupo(): void {
    if (!this.nuevoGrupoId) return;
    this.filas.push({ grupoId: this.nuevoGrupoId, funcionarioId: null, nombre: this.nombreGrupo(this.nuevoGrupoId), rol: this.nuevoGrupoRol });
    this.nuevoGrupoId = null;
  }

  agregarFuncionario(): void {
    if (!this.nuevoFuncionarioId) return;
    this.filas.push({ grupoId: null, funcionarioId: this.nuevoFuncionarioId, nombre: this.nombreFuncionario(this.nuevoFuncionarioId), rol: this.nuevoFuncionarioRol });
    this.nuevoFuncionarioId = null;
  }

  quitar(f: FilaParticipante): void {
    this.filas = this.filas.filter((x) => x !== f);
  }

  cancelar(): void {
    this.dialogRef.close(null);
  }

  async guardar(): Promise<void> {
    if (this.guardando) return;
    this.error = '';
    this.guardando = true;
    try {
      const items = this.filas.map((f) => (f.grupoId ? { grupoId: f.grupoId, rol: f.rol } : { funcionarioId: f.funcionarioId!, rol: f.rol }));
      await this.api.setParticipantesEncuesta(this.data.encuestaId, items);
      this.dialogRef.close(true);
    } catch (e) {
      this.error = drMensajeError(e);
    } finally {
      this.guardando = false;
    }
  }
}
