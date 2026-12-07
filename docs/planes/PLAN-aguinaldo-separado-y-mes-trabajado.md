# PLAN — Aguinaldo como documento aparte y mes trabajado en las liquidaciones

Fecha: 2026-12-07 · Autor: CEO FRC Gourmet · Estado: v3 (07/12 14:20): base del aguinaldo confirmada por el propietario, ver §10

## 1. Problema (verificado en código y en producción el 07/12/2026)

1. **El aguinaldo se mete solo en el sueldo.** `generar-liquidacion-borrador`
   (`electron/handlers/liquidacion-sueldo.handler.ts`, paso 8) agrega el ítem
   AGUINALDO cuando `periodo` termina en `-12`. No hay forma de sacarlo desde la
   pantalla (el detalle solo deja borrar ítems manuales), ni de pagarlo aparte.
2. **El monto se congela parcial.** Si el `Aguinaldo` del año no existe, se crea
   con `SUM(totalHaberes de liquidaciones APROBADA/PAGADA del año) / 12` y no se
   recalcula al regenerar. En Don Franco (07/12) quedaron Ester ₲ 1.014.667,
   Gladys ₲ 1.031.500 y Fermina ₲ 1.014.833, con 4 meses: faltan noviembre y
   diciembre. Además usa `totalHaberes`, que incluye todo HABER (vacaciones
   vendidas, el propio aguinaldo, etc.).
3. **El período es el mes de pago, no el trabajado.** El diálogo propone el mes
   actual y Don Franco lo usa así: el sueldo de octubre quedó como `2026-11`, el
   de noviembre como `2026-12`. Consecuencias:
   - el sistema cree que noviembre es diciembre y suma el aguinaldo;
   - horas extra, bonos y penalizaciones se toman por fecha **dentro del mes del
     período**: en `2026-12` entran las de diciembre (aún no ocurridas) y las de
     noviembre no entran nunca. Los vales sí, porque no dependen de la fecha;
   - generar noviembre como `2026-11` choca con la liquidación ya PAGADA.

## 2. Referencia: FRC Comercial (consultado al CEO FRC Comercial, develop 06/12)

- `Aguinaldo` es un documento aparte por funcionario y año: CALCULADO → APROBADO → PAGADO.
- No se puede aprobar antes de `MES_AGUINALDO` (config, 12): nunca se congela un parcial.
- La liquidación suma el aguinaldo solo si está APROBADO y sin `liquidacion_id`.
- Pago separado: egreso propio de caja (origen `RRHH_AGUINALDO`), recibo propio,
  anulación vuelve a APROBADO. Pagado aparte **no netea** vales ni préstamos.
- Sin pago parcial. Sin IPS sobre el aguinaldo.
- La intención documentada (aún no del todo en su código) es base = lo percibido
  remunerativo del año / 12.

Copiamos el modelo, con dos diferencias: en Gourmet la inclusión en el sueldo es
una **elección explícita** al generar (no automática), y el cálculo usa lo
percibido en el año (por mes de pago), sin proyecciones.


## 3. Solución

### 3.1 Mes trabajado (`periodo_trabajado`)
- Columna nueva `liquidaciones_sueldo.periodo_trabajado` (`varchar(7)`, nullable).
- `periodo` sigue siendo el **mes de pago** y la clave de unicidad (funcionario +
  período no anulada), como hoy. No cambia lo histórico ni los reportes por período.
- Horas extra, bonos y penalizaciones se buscan con los límites de
  `periodo_trabajado` si está cargado; si es NULL, con `periodo` (igual que hoy).
  `fechaInicio/fechaFin` de la liquidación nueva = mes trabajado.
- Diálogo de generar: «Mes de pago» (por defecto el actual) y «Mes trabajado»
  (por defecto el anterior). Se muestran los dos en lista, detalle y recibo.
- **Liquidaciones viejas (NULL): mes trabajado desconocido.** No se infiere nada
  de ellas: no se backfillean (sin arreglos retroactivos) y **no participan** de
  la guarda de mes trabajado.
- Guarda: no dos liquidaciones no anuladas del mismo funcionario con el mismo
  `periodo_trabajado` **no nulo**. Así, noviembre (pago 2026-12, trabajado
  2026-11) no choca con octubre (pago 2026-11, trabajado NULL).
- Horas extra/bonos/penalizaciones ya tomados: hoy no tienen enlace a la
  liquidación; para no duplicar, el paso de búsqueda excluye los que ya figuran
  como ítem (`referencia_tipo` + `referencia_id`) en otra liquidación no anulada
  (mismo patrón NOT EXISTS que ya usan las cuotas CPP).

### 3.2 Aguinaldo como documento aparte
- Migración: en `aguinaldos` agregar `monto_anterior`, `recalculado_en`,
  `aprobado_por_id`, `fecha_aprobacion`, `fuente_pago` (CAJA_MAYOR|CUENTA_BANCARIA),
  `movimiento_id`, `cuenta_bancaria_id`, `observacion`. En
  `caja_mayor_movimientos` agregar `aguinaldo_id` (nullable), como ya existe
  `liquidacion_sueldo_id`.
- **Cálculo** (`calcularAguinaldo(funcionarioId, anio)`, función pura + tests):
  lo **percibido** en el año civil / 12 (Código del Trabajo, art. 243).
  Percibido = suma de ítems HABER remunerativos (SALARIO_BASE, HORA_EXTRA,
  BONO_MANUAL, COMISION) de liquidaciones APROBADA o PAGADA cuyo **mes de pago**
  (`periodo`) cae en el año. Se usa el mes de pago porque es lo percibido y
  porque existe en todas las liquidaciones, viejas y nuevas (no depende del
  mes trabajado desconocido). Sin proyecciones: nada que corregir después.
  Excluye VACACION_VENTA y el propio AGUINALDO.
  En Don Franco, aprobado después de pagar el sueldo de diciembre (trabajo de
  noviembre) incluye 2026-08…2026-12 de pago. El sueldo de diciembre trabajado
  se paga en enero y cuenta para el aguinaldo 2027 (criterio de percibido).
- Recalcular pisa solo CALCULADO y guarda `monto_anterior`/`recalculado_en`.
- **Aprobar** (`aprobar-aguinaldo`): solo desde el mes `MES_AGUINALDO` (config
  RRHH, 12 por defecto); recalcula y congela. Volver a CALCULADO permitido si
  no está pagado ni reservado en una liquidación.
- **Reserva en la liquidación (cuándo se setea `liquidacion_id`):** al **generar
  el borrador** con la casilla «Incluir aguinaldo aprobado», el aguinaldo
  APROBADO con `liquidacion_id` NULL queda reservado (`liquidacion_id = liq.id`,
  estado sigue APROBADO), igual que hoy los vales (C-04). Al **pagar** la
  liquidación pasa a PAGADO. Al regenerar sin la casilla, borrar el ítem o
  anular la liquidación, la reserva se libera (`liquidacion_id = NULL`).
  Todo en la misma transacción, con `SELECT … FOR UPDATE` de la fila del aguinaldo.
- **Pagar aparte** (`pagar-aguinaldo`): solo APROBADO con `liquidacion_id` NULL
  (no reservado). Mismo patrón que `pagar-liquidacion-sueldo`: Caja Mayor
  (EGRESO_SALARIO con `aguinaldo_id`, obs «AGUINALDO <año> - <funcionario>») o
  cuenta bancaria (SALIDA_MANUAL). Monto entero, sin neteo de vales/préstamos,
  sin IPS. → PAGADO. Permiso `RRHH_AGUINALDO_PAGAR`.
- **Anular pago** (`anular-pago-aguinaldo`): revierte el movimiento y vuelve a
  APROBADO. Anular ese movimiento desde Caja Mayor se bloquea si tiene
  `aguinaldo_id` (como hoy con liquidaciones).
- Se **elimina** la regla «`periodo` termina en -12». Sin la casilla, regenerar
  saca el ítem automático.
- Permisos nuevos (migración + seed): `RRHH_AGUINALDO_APROBAR`, `RRHH_AGUINALDO_PAGAR`.
  Calcular sigue con `RRHH_LIQUIDACION_GENERAR`. Canales nuevos en el channel
  map web/mobile.

### 3.3 Fuera de alcance
- Pago consolidado, pago parcial, reporte IPS/MTESS, corregir liquidaciones
  pagadas, cambiar las fechas de las liquidaciones viejas.

## 4. Transición en Don Franco y plazos
El aguinaldo vence el 31/12. Hitos:
- **Fase 1 (meta: alpha en Don Franco antes del 18/12):** backend completo
  (migración, `periodo_trabajado`, cálculo, aprobar/pagar/anular, reserva,
  casilla) + UI mínima: casilla y «Mes trabajado» en el diálogo, botones
  Calcular/Aprobar/Pagar/Anular en la pantalla Aguinaldos con el diálogo de
  fuente ya usado en liquidaciones.
- **Fase 2 (después):** recibo PDF del aguinaldo, columnas extra y reportes.
- Con la fase 1 instalada: regenerar los 3 borradores 2026-12 con mes trabajado
  2026-11 y sin casilla → sale el aguinaldo y entran horas extra/bonos de
  noviembre no tomados. Pagar el aguinaldo aparte desde la pantalla Aguinaldos.
- **Plan B si la fase 1 no llega (o hay que pagar sueldos antes):** borrar el
  ítem AGUINALDO de los borradores 37, 38 y 39 con `eliminar-item-liquidacion`
  (verificado: `liquidacion-sueldo.handler.ts:1110`, permiso
  `RRHH_LIQUIDACION_GENERAR`, solo BORRADOR; el backend borra ítems automáticos
  aunque la UI no lo muestre), por gourmet-ops con aprobación y backup JSON
  previo, sin regenerar después. El aguinaldo se paga como egreso de Caja Mayor
  y los 3 `Aguinaldo` quedan CALCULADO hasta la fase 1 (que los recalcula y
  permite marcarlos con el pago ya hecho solo si el propietario lo decide).

## 5. Fases
Una rama `feat/aguinaldo-separado` desde develop; PR de fase 1 y PR de fase 2.

## 6. Pruebas
- Unit `calcularAguinaldo`: ingreso a mitad de año, solo meses de pago del año,
  excluye VACACION_VENTA/AGUINALDO, incluye HE/bonos/comisión, recálculo no pisa APROBADO.
- Handlers (Postgres de la estación):
  - generar con mes trabajado ≠ pago: HE de noviembre entran, las de diciembre no;
    una HE ya incluida en otra liquidación no anulada no se duplica;
  - guarda: noviembre (trabajado 2026-11) junto a octubre legado (NULL) no choca;
    dos con el mismo trabajado no nulo sí;
  - sin casilla no hay aguinaldo, aun con periodo -12; con casilla solo APROBADO
    y queda reservado; pagar aparte un reservado falla;
  - regenerar sin casilla / borrar el ítem / anular el borrador libera la reserva;
  - pagar la liquidación lo deja PAGADO; anularla lo vuelve a APROBADO y libera;
  - aprobar antes de MES_AGUINALDO falla;
  - pagar aparte por Caja Mayor y por banco con saldo antes/después; anular
    revierte saldo y estado; anular el movimiento desde Caja Mayor queda bloqueado.
- UI en modo oscuro con `donfranco_copia`: regenerar los 3 borradores de prueba
  con mes trabajado 2026-11, calcular/aprobar/pagar un aguinaldo, ver saldo de
  Caja Mayor. Capturas al propietario.
- build, check, test:all sin fallas nuevas. No toca cobro, factura ni PdV.

## 7. Riesgos y vuelta atrás
- **Doble pago:** reserva con `liquidacion_id` + `FOR UPDATE`; pagar aparte exige
  no reservado; inclusión exige no reservado. Tests dedicados.
- **Caja descuadrada:** usa `actualizarSaldoCajaMayor`/`ajustarSaldoCuentaBancaria`;
  anular con el mismo helper. Test de saldos.
- **Históricos:** columnas nuevas nullable, sin backfill; NULL = comportamiento actual.
- **Vuelta atrás:** revert del squash. El `down()` borra solo columnas y permisos
  nuevos; **no toca** `aguinaldos.estado`, `fecha_pago` ni `liquidacion_id`, que ya
  existen hoy. Un aguinaldo pagado aparte queda PAGADO, y el código viejo
  (regla -12) solo agrega el ítem si el estado ≠ PAGADO: **no hay doble pago tras
  el revert**. Lo que sí vuelve es la regla -12 para los no pagados (el
  comportamiento de hoy) y la búsqueda por mes de pago. El movimiento de caja
  queda como EGRESO_SALARIO normal. Instalación en Don Franco solo con OK.

## 8. Decisiones del propietario (pendientes)
1. Base del aguinaldo: lo percibido en el año por mes de pago (propuesta, ajustada
   a la ley) — confirmar.
2. «Mes trabajado» por defecto = mes anterior.
3. Casilla «Incluir aguinaldo» apagada por defecto.
4. Levantar la pausa de implementaciones para este cambio y la meta del 18/12.

## 9. Observaciones de la auditoría (aprobada con observaciones, 07/12) — se aplican al implementar
1. **Orden:** aprobar aguinaldo bloqueado si el funcionario tiene liquidaciones
   BORRADOR con mes de pago en el año (mensaje: «aprobá primero la liquidación #N»).
2. **Sueldo base duplicado con legado NULL:** la guarda también rechaza un mes
   trabajado `M` si existe una liquidación legado (NULL) cuyo mes de pago es `M+1`
   (convención de Don Franco); se muestra aviso y se exige confirmar.
3. **Plan B concreto:** monto = recalculado con lo percibido al aprobar las
   37-39; se paga por la versión nueva si llega a tiempo. Si no, egreso manual
   con observación «AGUINALDO 2026 - <funcionario>» y la fase 1 trae
   `marcar-aguinaldo-pagado-externo(aguinaldoId, movimientoId)` para enlazarlo y
   dejarlo PAGADO (sin nuevo egreso). HE/bonos de noviembre: ítems manuales.
4. **IPS y base legal:** pasan a decisiones del propietario (consultar al contador):
   ¿el aguinaldo aporta IPS? ¿base percibido o devengado?
5. **Vuelta atrás:** `down()` conserva `caja_mayor_movimientos.aguinaldo_id`
   (no se borra columna con datos); test de `up/down` y de que el código viejo
   no vuelve a sumar un aguinaldo PAGADO.
6. **Pruebas extra:** migración up/down, dos pagos concurrentes (FOR UPDATE),
   orden liquidación → aguinaldo. El recibo PDF pasa a la fase 1.

## 10. Decisiones del propietario (07/12/2026 10:40)
- **Implementar:** sí, se levanta la pausa para este cambio (meta: Don Franco antes del 18/12).
- **Base: «como en FRC Comercial».** Se copia el cálculo que corre hoy en Comercial
  (`AguinaldoCalculator`): `monto_calculado` = salario base × meses devengados a
  la fecha (proporcional desde `fechaIngreso`, por días en el mes de ingreso) / 12,
  y `monto_proyectado` = lo mismo hasta el 31/12 (informativo). Se recalcula
  mientras esté CALCULADO; al aprobar (desde MES_AGUINALDO) se congela el devengado
  a esa fecha. Reemplaza el «percibido por mes de pago» de §3.2 (HE/bonos no
  entran en la base). La observación §9.1 (orden con borradores) deja de ser
  necesaria y no se implementa.
- **IPS:** sin IPS (como en Comercial).
- **Base confirmada explícitamente (07/12/2026 11:41, respuesta del propietario en el
  panel):** ante la pregunta que separaba las dos lecturas de «como en Comercial»
  (sueldo base × meses ÷ 12, lo que corre hoy en Comercial, vs. lo percibido en el
  año ÷ 12, que Comercial tiene solo documentado), eligió textualmente «Sueldo base
  × meses ÷ 12 (lo que corre hoy en Comercial, ya implementado)». Esta sección
  reemplaza a §3.2 y a §8.1 en lo que respecta a la base; el plan vigente para la
  implementación es este (v3), no la v2 (bc0a66a0).
  En consecuencia, en §6 la prueba unitaria de `calcularAguinaldo` verifica salario
  base × meses devengados / 12 (ingreso a mitad de año, proporcional por días,
  proyección al 31/12, recálculo que no pisa APROBADO) en lugar de «incluye HE/bonos».
