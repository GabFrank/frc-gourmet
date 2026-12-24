import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Nube fase 0 (docs/planes/PLAN-nube-fase0.md, 3.6): registro local de los pedidos
 * remotos ya aplicados. El uuid del pedido es la clave primaria: se inserta en la
 * misma transacción que crea el vale, así un reintento nunca crea un segundo vale.
 *
 * Aditivo. El `down` no borra la tabla a propósito (plan, sección 6): conserva la
 * trazabilidad de los vales que llegaron desde la nube; se elimina a mano después
 * de conciliar.
 */
export class NubePedidosRemotos1796300000000 implements MigrationInterface {
  name = 'NubePedidosRemotos1796300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const now = isPg ? 'now()' : "(datetime('now'))";

    if (!(await queryRunner.hasTable('pedido_remoto_aplicado'))) {
      await queryRunner.query(`CREATE TABLE "pedido_remoto_aplicado" (
        "uuid" varchar(36) PRIMARY KEY NOT NULL,
        "tipo" varchar(20) NOT NULL,
        "estado" varchar(20) NOT NULL,
        "vale_id" integer NULL,
        "motivo" text NULL,
        "pedido_por_usuario_id" integer NULL,
        "aplicado_en" ${ts} NOT NULL DEFAULT ${now}
      )`);
      await queryRunner.query(
        `CREATE INDEX "IDX_pedido_remoto_aplicado_vale" ON "pedido_remoto_aplicado" ("vale_id")`,
      );
    }
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intencional: no se borra `pedido_remoto_aplicado` (ver comentario de la clase).
  }
}
