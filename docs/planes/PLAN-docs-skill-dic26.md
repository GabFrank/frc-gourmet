# PLAN — Actualizar la skill frc-gourmet-expert y la documentación desfasada (dic/2026)

Tipo: **docs** (rama `docs/skill-gourmet-dic26` desde `develop` b2458e9f). Sin cambios de código: no genera alpha.

## Problema
La última pasada integral de la skill fue #309 (`c0e5a8b3`). Desde ahí entraron ~35 PRs a `develop`; varios (fixes de saldos, CPC, auth/RPC, compras, liquidación, tickets) no tocaron la skill, o la tocaron sólo en parte. Los conteos de CLAUDE.md, RADIOGRAFIA y SKILL.md quedaron viejos (dicen 157 entidades / 54-72 handlers; hoy hay 231 `.entity.ts`, 94 archivos en `electron/handlers/`, 93 migraciones).

## PRs a reflejar (los que no actualizaron la skill o la dejaron incompleta)
| PR | Tema | Dónde va en la skill |
|---|---|---|
| #321 | Acreditaciones POS por medio de pago | domains/financiero-bancos-pos.md, manual 09 |
| #345 | `fechaParamSql` en Postgres hora local sin zona | conventions/pitfalls, domains/reportes.md |
| #346, #351, #367 | CPC: cancelar CPC/venta crédito cancela cuotas; resúmenes ignoran canceladas; `cancelar-cpc-lote` con simulación | domains/financiero-cpp-cpc.md, handlers-index |
| #349, #352, #361, #364 | Saldos atómicos (bancos/clientes); saves que no pisan saldo; saldo bancario no editable; caja mayor sólo nombre/descr. y cierre validado | financiero-bancos-pos, financiero-caja-mayor, personas-clientes, pitfalls |
| #356, #358, #365 | Usuario efectivo del request; `/api/rpc` fail-closed (usuario borrado/inactivo), sin login/logout por HTTP; rutas públicas como «Sistema / Online» | architecture/auth-permissions.md, cliente-servidor.md, pedidos-online.md |
| #362, #363 | Clasificación de ítems de compra (clase/destino); revertir costo promedio al anular compra | domains/compras-cpp.md, manual 07, entities/enums |
| liquidación (8da4a316) | Descontar consumos a crédito vencidos y cerrar los descontados a mano | domains/rrhh-liquidaciones.md |
| #368 | `fusionar-clientes` con simulación | domains/personas-clientes.md, handlers-index |
| #369 | Cuota CPP en Gs con fracción se cierra al pagar redondeado | financiero-cpp-cpc.md |
| #374 | Diseñador de tickets térmicos (13 documentos, ESC/POS o imagen) | domains/tickets-impresos.md, cocina-impresion.md, entities/handlers |
| #316 | Comanda: adicionales/retirados en doble alto | cocina-impresion.md |

## Qué se cambia
1. Dominios afectados de la skill (tabla de arriba): agregar/corregir lo nuevo, verificado contra el código de `develop` (no contra el texto de los PR).
2. `reference/handlers-index.md`, `entities-index.md`, `enums-index.md`: sumar handlers/entidades/enums nuevos de estos PRs.
3. `reference/known-bugs.md` y `workflows/todos-pendientes.md`: marcar como cerrados los bugs que estos PRs arreglaron (#189, #190, #241, #317, #322, #341, #347, #350, #357…), con el PR.
4. `SKILL.md`: conteos reales, sección de novedades recientes (resumen por PR con enlace al dominio).
5. `CLAUDE.md` y `docs/arquitectura/RADIOGRAFIA-SISTEMA.md`: conteos y cualquier afirmación desfasada que se detecte (p. ej. default-allow de `/api/rpc` ahora fail-closed para usuario inválido).
6. Manual de usuario: sólo donde cambió el uso visible (POS acreditaciones, compras clasificación, caja mayor edición, saldo bancario no editable, diseñador de tickets).

## Cómo se prueba
- `git diff --stat` sólo toca `*.md` (cero archivos de código).
- Cada afirmación nueva se verifica con grep en el código (nombre de canal en `electron/handlers`, entidad, enum, permiso).
- Enlaces relativos de la skill: script que comprueba que todo `](...md)` apunte a un archivo existente.
- CI del PR verde (build/check corre igual; al ser sólo docs no puede sumar fallas). No aplica test de cobro/factura: no toca código.

## Riesgos
- Documentar algo distinto del código → mitigado verificando con grep cada canal/entidad nombrado.
- Conflicto con ramas abiertas (#370, #372, #373) que también tocan la skill → cambios acotados por sección; se resuelven al rebasar esas ramas.

## Vuelta atrás
PR squash único titulado `docs:` → `git revert <sha>` en una rama y PR. No hay datos ni releases involucrados.

## Entrega
PR `docs: actualizar skill frc-gourmet-expert y docs con PRs #316–#374`, CI verde, squash-merge autónomo (autorizado por el propietario el 01/12/2026 para este cambio de documentación).

## Observaciones de la auditoría del plan (aprobada) — aplicadas
- **Comportamiento, no sólo nombres:** cada PR se leyó por su diff de código y su plan en `docs/planes/` (no sólo grep de nombres); los puntos de lógica (tolerancia CPP, reversión de costo, liquidación CPC, fail-closed, saldos atómicos) citan la función real (`toleranciaDe`, `costo-compra.utils.ts`, `get-cpc-cuotas-abiertas-funcionario`, `rpc-router.ts`, `saldo-atomico.utils.ts`).
- **Conteos reproducibles:** `find src/app/database/entities -name '*.entity.ts' | wc -l` (231), `ls electron/handlers/*.handler.ts | wc -l` (84; el «94» del plan contaba también utilitarios), `grep -rhoE "ipcMain\.handle\(" electron/handlers | wc -l` (~1050), `ls src/app/database/migrations/*.ts | wc -l` (92), códigos únicos `codigo: '…'` en `permissions.handler.ts` (137).
- **Bug cerrado = PR mergeado en develop que lo nombra en el título y cuyo diff toca el código descrito**; los que siguen abiertos quedan listados aparte en known-bugs.
- **PRs abiertos (#370/#372/#373):** si entran después, cada uno actualiza su dominio y conteos en su propio PR (regla del ciclo); esta tanda queda fechada al 2026-12-01.
- **Sin release:** `.releaserc.json` tiene `{ "type": "docs", "release": false }` → el squash titulado `docs:` no genera alpha.
