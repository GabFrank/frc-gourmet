# PLAN — Votaciones v2 (sesiones de evaluación y encuestas)

> Estado: auditado (APROBADO CON OBSERVACIONES, aplicadas en §9) · 13/12/2026 · base `develop` ca5aa5bd
> Pedido: Gabriel (13/12, vía Gerente Don Franco). OK solo para el plan, no para implementar.
> Módulo base: Disciplina y Reconocimiento (PR #318, `electron/handlers/disciplina-*.handler.ts`, entidades `src/app/database/entities/rrhh/disciplina/`).

## 0. Punto de partida (lo que hay hoy)

| Pieza | Hoy |
|---|---|
| `DrEncuesta` | plantilla: título, grupo único, `diaApertura`/`horaApertura`/`horasAbierta` (**no los usa nadie**: no hay scheduler) |
| `DrEncuestaPregunta` | `ESCALA`, `SI_NO`, `TEXTO`; obligatoria, orden |
| `DrPeriodo` | cada «sesión»: `desde/hasta/abreEn/cierraEn`, estado `ABIERTO→CERRADO→APROBADO`; se abre a mano (`dr-abrir-periodo`) |
| `DrGrupo` + `DrGrupoMiembro` | un grupo por encuesta; rol `MIEMBRO/AUDITOR`, `pesoVoto` |
| Voto | `dr-votar`: `DrParticipacion` (quién votó, sin qué) + `DrVotoAgregado` (suma por período×evaluado×pregunta, cifrada AES-GCM hasta el cierre) + `DrRespuestaTexto` sin votante. **Anonimato real: no existe la fila «A votó X a B».** |
| Cierre / resultados | `dr-cerrar-periodo` descifra a columnas; `dr-get-resultados-encuesta` (admin) |
| Premios | `DrPremio` + `dr-calcular-premio` → `DrResultadoPremio` → `dr-aprobar-premio` crea `Bono` y entra a liquidación (`DrLiquidacionPendiente`) |
| Mi resumen | `/rrhh/disciplina/mi-resumen` (faltas, puntos, premios), **sin** resultados de encuestas |
| PWA | `projects/mobile`, ruta `/rrhh/disciplina/votar`; `sw.js` es passthrough (**sin push**) |
| Bandeja | `NotificacionRrhh` (`usuarioDestino`, `accionUrl`, `claveDedupe`) — sirve de respaldo |
| Producción (13/12) | 0 grupos, 0 encuestas, 0 períodos. Cocina (Fermina, Delfina, Idalina, Javier, Claudio, Blanca, Ramona) con usuario + COLABORADOR_DR + ficha vinculada, pero **ninguno entró nunca** (mustChangePassword). Reinilda (ficha 28) sin usuario. |

## 1. Modelo de datos (migración única, aditiva, Postgres + SQLite)

Se **reutiliza** `DrEncuesta` (= «tipo/plantilla de sesión») y `DrPeriodo` (= «sesión»). Nada se renombra para no romper PR #318.

**`DrEncuesta` (plantilla) — columnas nuevas**
- `tipo` enum `EVALUACION_COMPANEROS | AUTOEVALUACION | ENCUESTA_GENERAL` (default `EVALUACION_COMPANEROS`).
- `anonima` bool (default true).
- `obligatoria` bool; `consecuenciaFalta` enum `NINGUNA | AVISO | FALTA_DR` + `tipoFalta` FK opcional (`DrTipoFalta`).
- `visibilidadResultado` enum `PRIVADO_ADMIN | PUBLICO_TOP | PUBLICO_COMPLETO_ADMIN`; `topN` (default 3); `mostrarUltimos` bool (**solo admin**, nunca público).
- `periodicidad` enum `MANUAL | UNICA | DIARIA | SEMANAL | QUINCENAL | MENSUAL`; `diaApertura`, `horaApertura`, `horaCierre`/`horasAbierta` (ya existen dos), `recordatorioMinAntes` (default 120).
- `minVotantesVistaPersonal` (default 5, mínimo duro 3).

**`DrEncuestaPregunta`** — `tipo` suma `OPCION_MULTIPLE`; columna `opciones` JSON (`[{id, texto}]`), `multiple` bool, `aplicaA` enum `EVALUADO | GENERAL` (pregunta sobre el compañero vs. sobre el local).

**Participantes — nueva `DrEncuestaParticipante`**: `encuesta`, `grupo?` | `funcionario?` (uno de los dos), `rol` `EVALUADOR | EVALUADO | AMBOS`. Reemplaza al grupo único (que queda como compatibilidad: si no hay participantes, se usa `encuesta.grupo` con rol AMBOS). Al abrir la sesión se **congela** la lista en `DrPeriodoParticipante` (`periodo`, `funcionario`, `evaluador` bool, `evaluado` bool, `pesoVoto`) para que cambios posteriores de grupos no alteren una sesión en curso.

**`DrPeriodo` (sesión)** — copia congelada de la config al abrir (`configSnapshot` JSON: tipo, anónima, obligatoria, visibilidad, preguntas) + `recordatorioEnviadoEn`, `origen` `MANUAL | AUTO`. Estado suma `PROGRAMADO` (creado por el scheduler o duplicado, todavía no abierto) y `CANCELADO`.

**Opción múltiple anónima** — `DrVotoAgregado` suma `conteoOpciones` (JSON `{opcionId: n}`) dentro del mismo blob cifrado. Sin columnas por votante.

**Encuesta nominal** (`anonima=false`) — tabla nueva `DrVotoNominal` (`periodo`, `votante`, `evaluado?`, `pregunta`, `valor`/`opcionIds`/`texto`). Solo se escribe si el snapshot dice nominal. Una sesión anónima **nunca** escribe ahí (test dedicado).

**Auditoría — `DrSesionEvento`**: `periodo?`/`encuesta?`, `usuario`, `accion` (CREAR, EDITAR_CONFIG, ABRIR, CERRAR, CANCELAR, DUPLICAR, APROBAR_PREMIO, RECORDATORIO, ...), `antes`/`despues` JSON, fecha. Nunca guarda contenido de votos.

**Push — `PushSuscripcion`**: `usuario`, `endpoint` (único), `p256dh`, `auth`, `userAgent`, `creadoEn`, `ultimoUsoEn`, `activo`. Claves VAPID en `ConfiguracionRrhh` / config del servidor (privada fuera del front).

## 2. Reglas de negocio (punto por punto del pedido)

1. **Tipos**: compañeros (cada evaluador puntúa a cada evaluado ≠ él), autoevaluación (evaluador = evaluado = él mismo), encuesta general (preguntas `GENERAL`, sin evaluados).
2. **Periodicidad**: un *scheduler* en el proceso principal (intervalo 60 s, idempotente con `claveDedupe` = encuesta+fecha) crea y abre la sesión a `horaApertura` y la cierra a la hora de cierre. Corre solo en el servidor (no en cada caja Electron cliente): se ejecuta donde está la base (modo servidor web / instancia marcada). Al cerrar, corre el mismo `dr-cerrar-periodo` de hoy.
3. **Anónima/nominal**: se fija en el snapshot al abrir; con la sesión `ABIERTO` el handler de edición rechaza cambiarla (`SESION_ABIERTA`). Cambiar la plantilla afecta solo a las sesiones futuras.
4. **Obligatoria**: «faltan votar» = `DrPeriodoParticipante.evaluador` sin fila en `DrParticipacion`. El admin ve nombres (no qué votaron). Al cerrar, si `consecuenciaFalta=FALTA_DR`, se **propone** una falta por cada uno (queda pendiente de aprobación como las faltas actuales; nada automático a la liquidación). `AVISO` solo notifica.
5. **Resultados**: público → los participantes ven el ranking top N (nombre + puntaje redondeado) cuando la sesión está `APROBADO` (el admin revisa antes de publicar). Últimos N: solo con `RRHH_DR_RESULTADOS_VER`. Privado: nadie más que el admin.
6. **Premios 1.º–3.º**: la plantilla puede traer `premios` por posición (`DrPremio` existente con método `VOTACION`, sumándole `montosPorPuesto` JSON `[m1, m2, m3]`; hoy da un solo ganador). Al cerrar → `DrResultadoPremio` propuesto; al aprobar → `Bono` + liquidación (flujo actual, sin cambios). Empates: regla `DrReglaEmpate` existente.
7. **Preguntas**: ABM en la plantilla (ya existe) + `OPCION_MULTIPLE` (una o varias).
8. **Participantes**: funcionarios sueltos y/o N grupos, con rol evaluador/evaluado/ambos. Validación: una sesión de compañeros necesita ≥2 evaluadores y ≥1 evaluado; sin evaluarse a sí mismo.
9. **Notificaciones**: al abrir, X min antes del cierre (solo a quienes no votaron) y al cerrar/publicar. Canal 1: Web Push (VAPID) a la PWA; canal 2: `NotificacionRrhh` (bandeja, siempre). El `click` del SW abre `/rrhh/disciplina/votacion/:periodoId` (ruta nueva en mobile, detalle de la sesión: votar si está abierta, resultado si está publicada). El texto del push nunca trae datos personales ni resultados.
10. **Mis resultados**: vista consolidada por sesión publicada: mi promedio por pregunta, mi posición solo si estoy en el top publicado, y comparación con el promedio del grupo.

## 3. Resguardos de anonimato (obligatorios, con tests)

- La vista personal muestra una pregunta para un evaluado solo si `cantidad ≥ minVotantesVistaPersonal` (default 5); si no, «pocas respuestas para mostrar».
- En la vista personal **no** se muestran textos libres (solo el admin los ve, sin votante). Opción múltiple: solo si n ≥ mínimo, en porcentaje redondeado al 10 %.
- Promedio **sin ponderar** y redondeado a 0,5 en la vista personal (el ponderado con `pesoVoto` se usa solo para ranking/premio, que ve el admin) — evita deducir el voto de un evaluador con peso distinto.
- Con la sesión abierta, todos (incluido el admin) ven solo «X de Y votaron»; la lista nominal de quién falta la ve solo el admin y nunca qué votó nadie.
- Ningún log, evento de auditoría, push ni error guarda el contenido de un voto. `DrParticipacion` sigue sin fecha de voto y el agregado no guarda `updatedAt` por voto (evita correlacionar quién votó con cuándo cambió la suma).
- Duplicar/editar una sesión no copia votos.

## 4. Mejoras sumadas

- **Recordatorio antes del cierre** (punto 9).
- **Evolución personal**: en «Mis resultados», gráfico de mi promedio por sesión (mismas reglas de mínimo).
- **Duplicar sesión/plantilla**: copia config, preguntas y participantes, en estado `PROGRAMADO`.
- **Auditoría de cambios**: `DrSesionEvento` + pantalla de historial en la sesión.
- (Opcional, fase 3) Exportar resultados a PDF para la reunión.

## 5. Fases

| Fase | Contenido | Esfuerzo |
|---|---|---|
| **F1 — Sesiones y participación** | migración; tipos (1); participantes sueltos/grupos con roles + congelado (8); anónima/nominal bloqueada (3); obligatoria + «faltan votar» + consecuencia AVISO/FALTA_DR propuesta (4); opción múltiple (7); apertura/cierre automáticos (2); duplicar; auditoría; pantallas admin (plantilla, sesión, en curso) y ruta mobile `/rrhh/disciplina/votacion/:periodoId`; bandeja `NotificacionRrhh` al abrir/recordar/cerrar | 6–7 días |
| **F2 — Resultados y premios** | visibilidad pública/privada, top N / últimos N admin (5); premios por puesto → Bono/liquidación (6); «Mis resultados» + evolución con los resguardos (10, §3) | 3–4 días |
| **F3 — Push PWA** | VAPID, `PushSuscripcion`, alta/baja desde la PWA (pedir permiso con botón, no al cargar), `push`/`notificationclick` en `sw.js`, envío con `web-push`, limpieza de suscripciones 404/410; iOS requiere PWA instalada (16.4+) — la bandeja cubre el resto (9) | 2–3 días |
| Total | | **14–18 días** de desarrollo + pruebas (ajustado por auditoría; si hay que recortar, evolución personal y PDF pasan a una F4) |

Por la regla de Gabriel para este módulo (24/10): **sin merges parciales**; las 3 fases se mergean juntas a develop cuando esté todo y con su OK. Se trabaja en rama `feat/votaciones-v2` desde develop, con commits por fase.

## 6. Pruebas

- Unitarias/integración (suite nueva `test/disciplina-votaciones-v2.test.ts`, SQLite + Postgres del CI): anonimato (ninguna tabla relaciona votante y valor en sesión anónima; mínimo de 5; sin textos en vista personal; redondeo); bloqueo de cambios con sesión abierta; congelado de participantes; scheduler idempotente (dos ticks no abren dos sesiones; cierre después de reinicio); obligatoria → falta propuesta; premios → Bono → liquidación (reusa `scripts/test-disciplina-e2e.ts`); compatibilidad con plantillas v1 (grupo único).
- Gates: `build`, `check`, `test:all` (develop hoy tiene ~9 suites fallando: el PR no suma ninguna).
- UI en sandbox Electron + PWA mobile con capturas al propietario: crear plantilla, abrir, votar con 6 usuarios, ver «X de Y», cerrar, aprobar, ver «Mis resultados». Push probado en Chrome Android (y bandeja como respaldo).
- No toca cobro, factura ni PdV. **Sí toca liquidación** (vía Bono, flujo existente): se prueba un premio aprobado que entra a una liquidación de prueba.

## 7. Riesgos

- **Scheduler duplicado** si dos instancias corren contra la misma base → candado (`pg_advisory_lock` en Postgres; en SQLite solo corre la instancia local) + `claveDedupe`.
- **Push en iOS** limitado → bandeja siempre.
- **Grupos chicos** (cocina = 7): con mínimo 5 votantes, cada evaluado necesita ≥5 evaluadores que voten; si faltan, la vista personal muestra «pocas respuestas». Aceptado: es el precio del anonimato.
- Hora: todo en America/Asuncion (`process.env.TZ` del servidor) — test con hora fija.

## 8. Lo que se puede hacer el lunes 14/12 sin código nuevo (v1)

Con la alpha que tiene Don Franco ya se puede correr la primera votación manual de la cocina: crear grupo «Cocina» con sus 7 miembros (peso 2 a Fermina), la encuesta (botón «Cargar ejemplo Cocina»), abrir el período a mano y cerrarlo a mano. Falta: que cada cocinero entre una vez y cambie la clave (los 7 tienen usuario con COLABORADOR_DR y ficha vinculada, pero nunca entraron) y crear usuario a Reinilda (ficha 28) si se la incluye.

## 9. Auditoría del plan (13/12, otro modelo) — APROBADO CON OBSERVACIONES, aplicadas

1. **Anonimato por diferencias (alta)**: el mínimo cuenta votantes que respondieron *esa* pregunta; mínimo duro 5 (no 3); nada parcial antes del cierre (los agregados siguen cifrados hasta cerrar, con test); top/últimos N no muestran a nadie con n < mínimo.
2. **Textos libres (alta)**: en sesión anónima se guardan en orden aleatorio, no se muestran al admin si n < mínimo y la UI avisa «tu comentario lo lee el administrador; evitá datos que te identifiquen».
3. **Multi-instancia (alta)**: flag explícito `RRHH_SCHEDULER_ACTIVO` en la configuración del servidor; `pg_try_advisory_lock` por tick (código nuevo); cierre idempotente que reintenta sesiones con `cierraEn` vencido tras un reinicio; test con dos procesos.
4. **Migraciones (media)**: migración numerada (`synchronize:false`), enums como varchar + CHECK, JSON como text en SQLite; test de migración sobre una base v1 con datos.
5. **Compatibilidad v1 (media)**: `dr-votar` pasa a validar contra `DrPeriodoParticipante`, con backfill de períodos ABIERTOS existentes (hoy 0 en producción) y test.
6. **Nominal (media)**: snapshot inmutable; el handler lee solo el snapshot; la PWA muestra «Esta votación NO es anónima» antes de votar.
7. **Push (media)**: VAPID privada solo en el servidor (env/bóveda), rotación documentada; solo HTTPS; endpoint de suscripción autenticado; 404/410 desactiva; `sw.js` versionado.
8. **Metadatos (baja)**: `DrSesionEvento` no registra votos ni la lista de destinatarios de recordatorios.
9. **Estimación (media)**: 14–18 días (ver §5).
10. **Pruebas (baja)**: suman diferencias entre sesiones con pesoVoto, `DrVotoNominal` vacío en anónimas, concurrencia voto+cierre en SQLite, zona horaria, y autorización de cada endpoint nuevo.
