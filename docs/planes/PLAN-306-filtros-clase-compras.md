# PLAN #306 — Filtros de compras por clase y destino (resto de multi-categoría)

## 1. Contexto

La issue #306 pedía poder clasificar una compra mixta (bebidas + limpieza) por ítem. La parte de datos ya está en develop con #362:

- `compra_detalle.clase_id` → `compra_item_clase` (destino `CMV`, `GASTO_OPERATIVO`, `REVENTA`), heredada de producto → subfamilia y editable por línea en la compra y en la revisión de factura importada.
- RPC `get-reporte-compras-por-clase` y la tarjeta «Compras por clase» del dashboard de compras (por mes, por moneda, con «Sin clasificar» y «Sin detalle»).

De los criterios de la issue falta: **filtrar el listado de compras por clase y destino** y **llegar desde el reporte a las compras que lo forman**. Gabriel decidió el 13/12 «arrancar ya» con ese resto.

## 2. Qué se cambia

### 2.1 Backend — `get-compras-paginado` (electron/handlers/compras.handler.ts)

Parámetros nuevos, opcionales (clientes viejos no cambian):

- `claseId?: number | 'SIN_CLASE'` — compras con al menos una línea **activa** de esa clase; `'SIN_CLASE'` = alguna línea activa con `clase_id` nulo.
- `destino?: 'CMV' | 'GASTO_OPERATIVO' | 'REVENTA'` — compras con al menos una línea activa cuya clase tiene ese destino.
- Implementación con `EXISTS (SELECT 1 FROM compra_detalle d LEFT JOIN compra_item_clase k ON k.id = d.clase_id WHERE d.compra_id = c.id AND d.activo = true AND …)` vía `qb.andWhere` con parámetros nombrados (sin interpolar). No agrega joins al query principal, así la paginación y el `count` no se duplican.
- Validación: `destino` fuera de la lista → error claro; `claseId` no numérico distinto de `'SIN_CLASE'` → error.
- Si los dos vienen, se combinan en la misma línea (la línea tiene que cumplir ambos).
- Las compras simplificadas (sin detalle) no aparecen con estos filtros: no tienen líneas. Se aclara en el tooltip del filtro.

Mismo cambio en `repository.service.ts` / `repository-ipc.service.ts` (solo tipos de params; el método ya pasa el objeto). `repository-http.service.ts`: se revisa si `getComprasPaginado` reenvía params al servidor; si reenvía el objeto tal cual, no cambia.

### 2.2 Listado de compras (src/app/pages/compras/list-compras)

- Dos filtros nuevos en la barra: **Destino** (Todos / CMV / Gasto operativo / Reventa) y **Clase** (Todas / Sin clasificar / clases de `getCompraItemClases({ incluirInactivas: true })`, las inactivas marcadas). Al elegir destino, la lista de clases se acota a ese destino.
- Se guardan en `filtrosForm` y viajan en `aplicarFiltros()` igual que `compraCategoriaId`; `limpiarFiltros()` los resetea.
- Lectura de query params al abrir (`?claseId=`, `?destino=`, `?fechaDesde=`, `?fechaHasta=`, `?monedaId=` si el listado ya filtra por moneda; si no, solo los cuatro primeros) para el salto desde el dashboard; con query params abre la barra de filtros visible.

### 2.3 Dashboard — tarjeta «Compras por clase»

- Cada fila (salvo «Sin detalle») pasa a ser clickeable: abre el listado de compras filtrado por esa clase (o `SIN_CLASE`) y el mes de la tarjeta (primer y último día). Cursor y tooltip «Ver compras».
- El monto del reporte es la suma prorrateada de líneas; el listado muestra compras enteras (que pueden incluir otras clases). El tooltip lo aclara: «Compras que tienen ítems de esta clase».

### 2.4 Documentación

- Skill `frc-gourmet-expert` (dominio compras): filtros por clase/destino y el salto desde el dashboard.
- Página `gourmet-api-guia`: params nuevos de `get-compras-paginado`.
- Comentario de cierre en #306 con el PR.

## 3. Lo que NO entra

- Pesos o montos por categoría de cabecera (idea 2 de la issue): la clase por línea ya lo resuelve.
- Cambiar `compraCategoria` de cabecera (sigue igual, convive).
- Gastos de caja (otro origen, no tienen clase).
- Export a Excel por clase (si se pide, otra issue).

## 4. Permisos

Sin permisos nuevos: `get-compras-paginado` mantiene el que tiene hoy (se confirma y se lista en el PR) y la tarjeta ya usa `COMPRAS_DASHBOARD_VER`.

## 5. Pruebas

- **Unit (jest, suite de compras):** `get-compras-paginado` con compra mixta (insumo CMV + limpieza GASTO_OPERATIVO), compra sin clase y compra simplificada:
  - `claseId` = limpieza → solo la mixta; `destino=CMV` → solo la mixta; `claseId='SIN_CLASE'` → solo la de línea sin clase; línea **inactiva** de la clase no hace aparecer la compra; `total` del paginado correcto (sin duplicados con 2 líneas de la misma clase); `destino` inválido → error; sin params nuevos → igual que hoy.
- **Suites tocadas** durante el desarrollo; `test:all` una vez al final, en paralelo (3 a la vez), sin fallas nuevas contra la línea base de develop.
- **build** y **check** de la app.
- **Interfaz** en modo oscuro sobre la copia de Don Franco (`donfranco_copia`): filtrar por destino y por clase, combinar con fechas, limpiar; desde la tarjeta del dashboard hacer clic en una fila y ver el listado filtrado del mes. Capturas al propietario.
- No toca cobro, factura ni punto de venta: no aplica la prueba de cobrar y facturar.

## 6. Riesgos

| Riesgo | Mitigación |
|---|---|
| Duplicar filas o romper el `count` de la paginación | `EXISTS` en vez de `JOIN`; test con 2 líneas de la misma clase |
| Lentitud con muchas compras | `EXISTS` por `compra_id` usa el índice de la FK; se mide en la copia (≈ miles de compras) |
| Confusión monto del reporte vs. total de las compras listadas | Tooltip explícito en la fila y en el filtro |
| SQLite/Postgres | Sintaxis `EXISTS` estándar y booleanos con parámetro; test en el motor de tests (SQLite) y prueba manual en Postgres (copia) |

## 7. Vuelta atrás

Solo código (sin migración ni datos). Revert del squash-commit por PR; los clientes que no mandan los params nuevos no cambian.

## 7b. Observaciones de la auditoría del plan (aplicadas al implementar)

- **Permiso verificado:** `get-compras-paginado` hoy **no** llama a `ensurePermission` (lo protege el guard de la ruta de Compras). No se agrega permiso nuevo en este PR para no cortar a quien hoy ve el listado; los filtros nuevos no exponen más datos que el listado y el detalle de compra (que ya muestran la clase por línea). Queda anotado en el PR.
- **Alinear el salto con la fila del reporte:** el backend suma dos params opcionales: `monedaId` y `estados` (lista; el salto manda `FINALIZADO,ACTIVO`, los mismos estados del reporte; fecha = `fecha_compra`, igual que el reporte). El listado los lee de la URL y muestra un chip «Desde el reporte por clase: moneda X, sin anuladas ni borradores» con «Quitar». Test: la suma de compras del salto incluye exactamente las compras que forman la fila (misma moneda, mismos estados, mismo mes).
- **Query params inválidos:** el listado ignora `claseId`/`destino`/`monedaId` no válidos (no los manda) y muestra un snackbar «Filtro de la dirección no válido, se ignoró». Unit del componente para ese caso.
- **repository-http:** `getComprasPaginado` no está implementado en modo HTTP (lanza error, F4); no aplica.
- **Postgres:** se corre `EXPLAIN ANALYZE` del listado filtrado sobre `donfranco_copia` y se deja el resultado en el PR; umbral: < 300 ms por página.

## 8. Entrega

Un PR `feat(compras): filtrar compras por clase y destino y abrirlas desde el reporte (#306)` a develop, con auditoría del diff, CI verde y OK de Gabriel → alpha.
