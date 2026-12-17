import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Red de convenios, G2b movimientos de plata de las deudas entre empresas (#381).
 *
 * ESTRICTAMENTE ADITIVO: una tabla nueva vacía. Estados y tipos como texto.
 */
export class RedConveniosMovimientos1795700000000 implements MigrationInterface {
  name = 'RedConveniosMovimientos1795700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const pk = isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const ahora = isPg ? 'now()' : "datetime('now')";
    if (await queryRunner.hasTable('red_deuda_movimientos')) return;
    await queryRunner.query(`CREATE TABLE "red_deuda_movimientos" (
      "id" ${pk},
      "uuid" varchar(36) NOT NULL,
      "deuda_id" integer NOT NULL,
      "tipo" varchar(12) NOT NULL,
      "lado" varchar(7) NOT NULL,
      "monto" varchar(30) NOT NULL,
      "moneda_salida" varchar(3) NULL,
      "monto_salida" varchar(30) NULL,
      "devuelve" varchar(36) NULL,
      "estado" varchar(20) NOT NULL DEFAULT 'INFORMADO',
      "detalle" varchar(500) NULL,
      "motivo_diferencia" varchar(20) NULL,
      "monto_recibido" varchar(30) NULL,
      "hash_sha256" varchar(64) NOT NULL,
      "version" integer NOT NULL DEFAULT 0,
      "pago_id" integer NULL,
      "cobro_id" integer NULL,
      "movimiento_caja_id" integer NULL,
      "usuario_id" integer NULL,
      "created_at" ${ts} NOT NULL DEFAULT (${ahora}),
      "updated_at" ${ts} NOT NULL DEFAULT (${ahora})
    )`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_deuda_mov_uuid" ON "red_deuda_movimientos" ("uuid")`);
    await queryRunner.query(`CREATE INDEX "ix_red_deuda_mov_deuda" ON "red_deuda_movimientos" ("deuda_id")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('red_deuda_movimientos')) await queryRunner.query(`DROP TABLE "red_deuda_movimientos"`);
  }
}
