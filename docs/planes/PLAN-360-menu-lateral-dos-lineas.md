# PLAN #360 — Menú lateral: nombres largos en dos líneas en vez de «…»

Issue: https://github.com/GabFrank/frc-gourmet/issues/360 · Decisión del propietario 13/12/2026: «Arrancar ya».

## Problema
En el sidenav los nombres largos de 2.º y 3.er nivel («Configuración del PdV», «Cuentas de la Tienda», «Anticipos y Beneficios») se cortan con «…», porque las filas tienen altura fija (44 px) y el texto va con `white-space: nowrap` + `text-overflow: ellipsis`.

## Qué se cambia (solo CSS/plantilla, sin lógica)
Archivo único de estilos: `src/app/shared/components/sidenav-menu/sidenav-menu.component.scss`.
1. Texto de hojas (`.mdc-list-item__primary-text`) y de headers (`.menu-item-content .nav-title`): `white-space: normal`, `overflow-wrap: anywhere`, `line-height: 16px`, `display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden` → hasta 2 líneas y recién ahí elipsis.
2. Altura de fila: `height: auto; min-height: $row-height (44px)` con `padding-top/bottom: 6px` en `a.mat-mdc-list-item`, `.nav-list-item` y `.nav-panel-header`. Para el header se fuerza también en estado `.mat-expanded` (el tema de Material le pone 48/64 px) — el header no tiene `collapsedHeight` configurado en la app (verificado: no hay MAT_EXPANSION_PANEL_DEFAULT_OPTIONS), así que no hay altura inline.
   Las filas de una línea quedan en 44 px (min-height); solo crecen las de dos.
3. Ícono: queda centrado verticalmente con el bloque (una o dos líneas), y el chevron de expandir no se mueve (sigue `margin-right` del `.mat-content`).
4. Tooltip: hojas anidadas y headers ya tienen `[title]`; se agrega `[title]` a la hoja de nivel 0 (Dashboard) en `sidenav-menu.component.html` por consistencia (3+ líneas o modo mini).
5. Modo mini (colapsado): el texto no se renderiza (`*ngIf="isMenuExpanded"`), así que no cambia.
No se tocan las reglas de `app.component.scss` (header, música, usuario): son de la barra superior, no del sidenav.

## Cómo se prueba
- `npm run build` (Angular) y `npm run check` sin errores; suites del sidenav si existen (`grep sidenav` en tests) — no hay lógica nueva.
- Prueba de UI (Chromium, modo oscuro `darkTheme=true`, y también claro) a 1366 y 1920 de ancho, con el menú completo (usuario admin sobre la copia de Don Franco): expandir los grupos de 3 niveles y verificar que ningún nombre termina en «…», que las filas de una línea siguen en 44 px (medir con `getBoundingClientRect`) y que las de dos líneas no se pisan. Script que recorre todos los `.nav-title` / `.mdc-list-item__primary-text` y reporta los que tengan `scrollHeight > clientHeight` (recortados).
- Modo mini: capturas del sidenav colapsado (solo íconos, sin cambios).
- Buscador global (Ctrl+Espacio): abrirlo y verificar que se ve igual.
- Capturas al propietario.
- test:all una vez al final (no debe sumar fallas a la línea base): es CSS, esperable sin impacto.

## Riesgos
- Bajo: solo estilos encapsulados del componente (`:host ::ng-deep` dentro de `:host`), no filtra a otras listas.
- `-webkit-line-clamp` funciona en Chromium/Electron (único navegador objetivo).
- Un nombre muy largo (3+ líneas) queda con «…» y tooltip: aceptado por la issue.
- No toca cobro, factura ni PdV.

## Cómo se vuelve atrás
Revert del squash-commit en develop (PR de revert); sin migraciones ni datos.
