import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Diseñador de tickets (docs/planes/PLAN-disenador-tickets.md).
 *
 * ESTRICTAMENTE ADITIVO: dos tablas nuevas, sin tocar las existentes. Sin
 * filas: después de migrar ningún diseño está activo y todo imprime como antes.
 * El permiso TICKETS_DISENAR va por SEED_PERMISOS, como los demás.
 */
export class TicketDisenos1795200000000 implements MigrationInterface {
  name = 'TicketDisenos1795200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const id = isPg ? '"id" SERIAL PRIMARY KEY' : '"id" integer PRIMARY KEY AUTOINCREMENT NOT NULL';
    const ts = isPg ? 'TIMESTAMP NOT NULL DEFAULT now()' : "datetime NOT NULL DEFAULT (datetime('now'))";
    const bool = isPg ? 'boolean NOT NULL DEFAULT false' : 'boolean NOT NULL DEFAULT (0)';
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ticket_disenos" (
        ${id},
        "tipo_documento" varchar(40) NOT NULL,
        "nombre" varchar(80) NOT NULL,
        "impresora_id" integer NULL REFERENCES "printers"("id") ON DELETE SET NULL,
        "activo" ${bool},
        "modo" varchar(10) NOT NULL DEFAULT 'ESCPOS',
        "layout" varchar(10) NOT NULL DEFAULT 'FLUJO',
        "definicion" text NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" ${ts},
        "updated_at" ${ts},
        "created_by" integer NULL REFERENCES "usuarios"("id"),
        "updated_by" integer NULL REFERENCES "usuarios"("id")
      )`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_ticket_disenos_tipo_activo" ON "ticket_disenos" ("tipo_documento", "activo")`);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ticket_disenos_historial" (
        ${id},
        "diseno_id" integer NOT NULL,
        "tipo_documento" varchar(40) NOT NULL,
        "accion" varchar(12) NOT NULL,
        "usuario_id" integer NULL REFERENCES "usuarios"("id"),
        "definicion_anterior" text NULL,
        "created_at" ${ts}
      )`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_ticket_disenos_historial_diseno" ON "ticket_disenos_historial" ("diseno_id")`);
  }

  /** Solo para uso manual (revertir en producción = versión nueva). */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "ticket_disenos_historial"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "ticket_disenos"`);
  }
}
