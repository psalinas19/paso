# CLAUDE.md

Contexto para Claude Code. La app se llama **Write** (antes «Paso»; ver regla 45). El spec manda: [docs/SPEC.md](docs/SPEC.md). Trabaja **una fase a la vez** (§10), presenta plan y espera aprobación al iniciar cada fase.

## Comandos

Desde `backend/`. En Windows, `python` a secas es el stub de Microsoft Store: usa `py -3.12`.

```powershell
py -3.12 -m uv sync                                   # instalar
py -3.12 -m uv run python -m pytest                   # tests (sin red)
py -3.12 -m uv run ruff check . ; py -3.12 -m uv run ruff format .
py -3.12 -m uv run python -m app.poc <img> --materia ED
py -3.12 -m uv run python -m app.eval [--no-llm] [--case <id>] [--positions]
py -3.12 -m uv run python -m app.case [--from <respaldo.tar.gz>] list | show <revisión> | drafts | new <revisión> --id <caso> | confirm <caso>...
py -3.12 -m uv run python -m app.compare [--limit 15] [--models <modelo>...] [--from <respaldo.tar.gz>]   # otro modelo sobre las revisiones guardadas; gasta
py -3.12 -m uv run python -m app.exam [--free] [--times 3] [--models <modelo>...]   # examen universitario calificado por código; gasta
py -3.12 -m uv run python -m uvicorn app.api.main:app --port 8000   # API HTTP
py -3.12 -m uv run python -m app.backup create | list | fetch [nombre] | restore <archivo> [--force]
py -3.12 -m uv run python -m app.accounts invite <correo>... | list | code | signout | block | unblock <correo>
py -3.12 -m uv run python -m app.accounts reports | delete <correo> | ready | mail <correo>
py -3.12 -m uv run python -m tests.load [--people 10] [--workers 2]   # carga, con el modelo simulado
py -3.12 -m uv run python -m app.accounts give <correo> <créditos> | plan <correo> <al mes|normal> | usage
```

Desde `frontend/` (Node ≥ 22.12):

```powershell
npm install ; npm test ; npm run build
npm run preview        # dist/ en :4173; el service worker solo existe compilado
npm run deploy         # publica en https://paso-libreta.paso-frontend.workers.dev
```

Desde `waitlist/` (página pública con la lista de espera, [guía](docs/lista-de-espera.md)):

```powershell
npm test ; npm run deploy
npm run list ; npm run count   # quién se apuntó, y desde qué publicación
```

## Estado

Fase 2, entregas 2a y 2b construidas ([ADR 0007](docs/decisions/0007-fase2-api.md)): la libreta manda la selección del lazo a `POST /api/check`, muestra transcripción y verificación, deja corregir un paso mal leído y pedir la pista de nivel 1; `app.case` convierte revisiones guardadas en casos del banco. **2b solo se ha probado con el proveedor simulado**: ni los prompts `restructure` y `hint` ni el adaptador se han ejecutado contra el API real, y nada se ha probado en el iPad. Tras la primera prueba en el iPad (la revisión conecta y lee, pero «no aportaba») se adelantaron los niveles 2 y 3 ([ADR 0008](docs/decisions/0008-niveles-2-y-3.md)): *Explícame* y *Ver solución*, también **solo probados con el modelo simulado**; y la biblioteca muestra los cuadernos como portadas. La tercera prueba encontró líneas rápidas con muescas y figuras que no se formaban; ambas se reprodujeron y corrigieron (ADR 0006), **sin confirmar en el iPad**. La segunda prueba encontró **falsos errores en un desarrollo correcto**: se corrigió de raíz ([ADR 0009](docs/decisions/0009-verificador-sin-falsos-errores.md)) y se añadió Laplace. **La Fase 3 está construida** ([ADR 0010](docs/decisions/0010-chat-y-cola.md)): chat por ejercicio en streaming y cola de revisiones sin conexión, **solo con el modelo simulado**. **La Fase 4 está construida** ([plan](docs/plan-fase4.md)), probada en navegador de escritorio con el modelo simulado: la entrega 4a, el **banco de errores**, está construida ([ADR 0011](docs/decisions/0011-banco-de-errores.md)), y también la 4b, el **modo repaso** ([ADR 0012](docs/decisions/0012-modo-repaso.md)), con prompt nuevo (`practice`) **solo probado con el modelo simulado**; ambas **sin probar en el iPad**. También la **búsqueda** (4c) y **exportar una revisión a LaTeX** (4d), que no llaman al modelo ([ADR 0013](docs/decisions/0013-busqueda-y-latex.md)). Y **graficar** (4e, [ADR 0014](docs/decisions/0014-graficar.md)): la curva se calcula del campo `sympy`, nunca de lo que diga el modelo. **La Fase 5 está construida salvo el despliegue mismo** ([plan](docs/plan-fase5.md), [guía](docs/despliegue.md), [ADR 0015](docs/decisions/0015-despliegue-y-respaldos.md)): copia de los cuadernos en el servidor con subida automática, archivar semestres, respaldo diario con copia externa y restauración, imagen de Docker y configuración para Fly.io y para un servidor propio. La restauración está **probada con la imagen real** (`deploy/prueba-restauracion.sh`, también en GitHub Actions). **Desplegado el 2026-11-16 en Fly.io** (`write-pakal`, región `dfw`): responde, guarda en su disco y respalda a diario, con **copia externa en Cloudflare R2** (confirmada por el usuario el 2026-12-23). El usuario confirmó el 2026-12-23 que el iPad conecta con él. El 2026-12-23 se cerraron los huecos contra el SPEC: materias `dinamica` y `metodos`, revisar la página completa, adjuntar una selección al chat, tarjeta anclada a su marca, borrado en cascada y recuperar cuadernos con sus revisiones. **Nada de calidad del modelo está medido: `eval/cases/` está vacío.** Las revisiones viven en el servidor; se convierten en casos con `app.case --from` un respaldo suyo. El repositorio es público y los casos llevan la letra del usuario: git los ignora (decidido el 2026-12-24). El [plan de mecánicas y app nativa](docs/plan-mecanicas-y-app-nativa.md) está aprobado (2026-11-13): las dos primeras tandas (deshacer con dedos, duplicar, esquinas proporcionales, indicador y panel de páginas, garabatear para borrar apagado de fábrica, flecha y rectas que se enderezan) y la importación de JSON están construidas, **sin probar en el iPad**. No se paga la cuenta de Apple: la parte nativa se hará con una Mac prestada y cuenta gratuita (la app caduca cada 7 días), como complemento de la PWA, no como reemplazo. El envoltorio de Capacitor está en `frontend/ios/` ([guía](docs/app-nativa.md)): compila en GitHub Actions (Xcode 26.6, simulador, sin firmar) y **nunca se ha ejecutado en un dispositivo**. De la [entrega 2c](docs/plan-fase2c-marcas.md), la **etapa 1 está construida** (marcas ✓ ✕ ⚠ junto a cada renglón y tarjeta al tocarlas, con la posición deducida solo de la tinta; ADR 0007), **sin probar en el iPad**; la **etapa 2 está construida y apagada** (`RECOGNITION_POSITIONS`): se enciende solo si `app.eval --positions` no lee peor que `app.eval`. Fase 1 sigue en prueba en el iPad ([ADR 0006](docs/decisions/0006-fase1-frontend.md)). El 2026-12-24 el usuario pidió, y **se construyó**, lo que el SPEC dejaba fuera: sincronizar varios equipos ([ADR 0016](docs/decisions/0016-varios-dispositivos.md)), y dos hojas con pestañas, importar PDF e imágenes, celdas de Python, exportar PNG y SVG, mapa de temas y examen de los apuntes ([ADR 0017](docs/decisions/0017-estudio.md)). Todo probado en navegador de escritorio con el modelo simulado, **nada en el iPad**. El 2026-12-26 se terminó la prueba gratis de Fly y el servidor **pasó a una PC propia con Windows** (sin Docker, puerto 8787, publicado con Tailscale; `deploy/windows/arranque.ps1`, [opción D](docs/despliegue.md)); ahí la copia externa a R2 todavía no está activada. El mismo día se construyeron las **superficies 3D** ([ADR 0014](docs/decisions/0014-graficar.md)) y las **fotos editables** ([ADR 0018](docs/decisions/0018-fotos.md)), sin probar en el iPad. El usuario confirmó ese día que en el iPad funcionan las superficies y **Revisar** con el API real. También ese día: *Al frente* / *Al fondo* cuentan la tinta, y la interfaz se rehízo con biblioteca de columna lateral y **Configuración** ([ADR 0019](docs/decisions/0019-interfaz.md)), sin probar en el iPad. Después el usuario reportó que con mucho zoom la tinta «manchaba»: se reprodujo y se cambió el motor de tinta ([ADR 0020](docs/decisions/0020-tinta.md)). El usuario publicó ambas cosas y dijo que en el iPad «todo está bien». Quiere ofrecer Write a estudiantes: el [plan de la Fase 6](docs/plan-fase6-cuentas-y-creditos.md) (cuentas y créditos) está **aprobado** (2026-12-26): la entrega **6a** (cuentas y datos separados, [ADR 0021](docs/decisions/0021-cuentas.md)) y la **6b** (créditos, [ADR 0022](docs/decisions/0022-creditos.md), con **precios provisionales**) están construidas en el backend y apagadas de fábrica (`ACCOUNTS_ENABLED`); la **6c** (entrada, Mi cuenta, precios, ejemplo, «Esta revisión está mal», [ADR 0023](docs/decisions/0023-la-app-con-cuentas.md)) está construida y no se ve hasta poner `ACCOUNTS_URL`, **sin probar en el iPad ni con un correo real**. La **6d** (permiso, textos legales en borrador, borrar también de los respaldos, varios verificadores, revisión de seguridad, configuración del servidor de estudiantes, [ADR 0024](docs/decisions/0024-privacidad-y-servidor.md)) está construida; **falta contratar el servidor, el correo y terminar los textos** ([guía](docs/despliegue.md#un-servidor-para-estudiantes)). Los precios no se escriben en el repositorio, que es público. El usuario publicó la 6c y la 6d y pidió afinar toda la app: la pasada de pulido ([ADR 0025](docs/decisions/0025-pulido.md)) está construida, **sin probar en el iPad**. Al publicarla, el usuario reportó que mover la hoja se trababa muchísimo: la causa era copiar el lienzo en cada cuadro y se cambió por mosaicos, **falta que lo confirme en el iPad**. La [lista de espera](docs/lista-de-espera.md) (`waitlist/`) está construida y probada en local; **falta que el usuario la publique**.

## Arquitectura

```
app/schemas.py            contratos Pydantic; el resto cuelga de aquí
app/subjects/             una materia = un YAML (SPEC 12.5)
app/llm/                  proveedor de IA detrás de LLMProvider (SPEC 12.3)
app/llm/openrouter.py     modelos de otras empresas (nombre con «/»)
app/recognition/          imagen -> pasos
app/verification/         pasos -> estados, registro de estrategias
app/tutor/                pasos + verificación -> corrección de un paso, pista, explicación, solución, chat, ejercicios de repaso
app/prompts/              un archivo por prompt; su hash es la versión
app/evaluation/           métricas del banco de pruebas; borradores de casos
app/poc.py, app/eval.py, app/case.py, app/compare.py, app/exam.py   los CLIs
app/api/main.py           API HTTP: token, límite de gasto, persistencia; envuelve lo anterior
app/api/errors.py         banco de errores: rutas y lo que sigue a una corrección
app/api/practice.py       modo repaso: generar la ronda, calificar intentos, racha, modo examen
app/search.py, app/api/search.py   índice de texto (FTS5) sobre las revisiones y su ruta
app/plotting.py           expresión -> árbol graficable, o el motivo por el que no
app/api/notebooks.py      copia de cada cuaderno en el servidor (el .paso.json tal cual) con su revisión
app/api/assets.py         imágenes de las páginas importadas, aparte del cuaderno
app/backup.py             respaldo diario de todo, retención, subida con rclone, restauración; también CLI
app/ownership.py          de quién es cada cosa: la sesión que solo ve lo suyo y la carpeta de cada persona
app/accounts.py, app/api/accounts.py, app/mail.py   entrar con un código por correo, dispositivos; también CLI
app/api/limits.py         lo que puede traer una petición: tamaño, frecuencia por dirección, cabeceras
app/verification/pool.py  varios verificadores a la vez (VERIFY_WORKERS)
app/credits.py, app/api/credits.py   libro de movimientos, precios, apartar y devolver
app/db.py, migrations/    SQLModel + Alembic (el API migra al arrancar)
```

`recognition`, `verification` y `tutor` son **funciones puras sobre los modelos de `schemas.py`**: sin estado global, sin framework. La Fase 2 las envuelve en endpoints sin reescribirlas.

```
frontend/src/db.ts            esquema Dexie; cambios = nueva .version(n) con migración
frontend/src/strokes/         formato de trazo, contorno, geometría, formas (puro, con tests)
frontend/src/canvas/          NotebookCanvas (imperativo), Toolbar, view (zoom/geometría de página)
frontend/src/canvas/photos.ts fotos en la hoja: geometría de mover, estirar, girar y recortar (puro)
frontend/src/library/         biblioteca (Library, Shelf, Dialogs) y acciones de datos (borrados en cascada)
frontend/src/settings/        Configuración por secciones, guía de gestos, recuperar del servidor
frontend/src/backup/          sincronizar equipos (engine, sync, merge puro, live), archivar/desarchivar semestres, recuperar del servidor
frontend/src/export/          PDF vectorial, PNG, SVG (scene.ts), JSON y una revisión a LaTeX
frontend/src/import/          PDF e imágenes -> páginas
frontend/src/python/          celdas de Python: worker con Pyodide, cola de ejecución, capa sobre el lienzo
frontend/src/map/             mapa de temas (graph.ts puro) y su pantalla
frontend/src/ui/              piezas comunes: Leaving (salir con movimiento), confirm, part (cargar después), Screen, SidePanel
frontend/src/canvas/SelectionBar.tsx   lo que se hace con una selección, junto a ella; barPlace.ts decide dónde (puro)
frontend/src/canvas/workspace.ts   pestañas y una o dos hojas (puro)
frontend/src/search/          pantalla de búsqueda
frontend/src/errors/          banco de errores: copia local, resumen y la pantalla «Mis errores»
frontend/src/plot/            evaluar y muestrear el árbol, tarjeta de la gráfica, gráficas guardadas
frontend/src/practice/        modo repaso: la ronda en un cuaderno «Repaso», barra del enunciado
frontend/src/review/          cliente del API, imagen de la selección, panel, ajustes, marcas sobre la hoja
frontend/src/account/         sesión y base de datos de cada cuenta (space.ts), entrar, Mi cuenta, precios, avisar de una revisión mala
frontend/src/native/          lo que solo existe en la app nativa (doble toque del Pencil); inerte en la web
frontend/ios/                 proyecto de Xcode generado por Capacitor; PencilPlugin.swift es nuestro
```

## Decisiones tomadas

| ADR | Qué fija |
|---|---|
| [0001](docs/decisions/0001-fase0-scope.md) | Alcance de la Fase 0 |
| [0002](docs/decisions/0002-sympy-dialect.md) | Dialecto del campo `sympy`; parseo seguro; `j` contra `I` |
| [0003](docs/decisions/0003-step-relations.md) | `relation` y `derives_from`; propagación de error |
| [0004](docs/decisions/0004-eval-metrics.md) | Cómo se mide el eval |
| [0005](docs/decisions/0005-structured-output.md) | Salida estructurada en vez de tool use |
| [0006](docs/decisions/0006-fase1-frontend.md) | Lienzo imperativo, dos capas, coordenadas en puntos PDF, despliegue |
| [0007](docs/decisions/0007-fase2-api.md) | API HTTP: token, límite de gasto, verificador precalentado, banco de pruebas con tinta real |
| [0008](docs/decisions/0008-niveles-2-y-3.md) | Explicación y solución: qué decide el verificador y qué el modelo; la solución parte de los datos del alumno |
| [0009](docs/decisions/0009-verificador-sin-falsos-errores.md) | Cuándo un «no coincide» es error; comprobaciones propias (raíces, sistemas, coeficientes, Laplace); métodos numéricos |
| [0010](docs/decisions/0010-chat-y-cola.md) | Chat por ejercicio en streaming; cola de revisiones sin conexión |
| [0011](docs/decisions/0011-banco-de-errores.md) | Banco de errores: qué entra, dónde vive, cómo sigue a las correcciones |
| [0012](docs/decisions/0012-modo-repaso.md) | Modo repaso: quién reparte los ejercicios, qué cuenta como intento, racha y modo examen |
| [0013](docs/decisions/0013-busqueda-y-latex.md) | Búsqueda con FTS5 mantenida por código; revisión a LaTeX armada en la libreta |
| [0014](docs/decisions/0014-graficar.md) | Graficar: árbol de operaciones permitidas que la libreta evalúa; cuándo se rechaza |
| [0015](docs/decisions/0015-despliegue-y-respaldos.md) | Cuadernos en el servidor, archivar semestres, respaldo diario y restauración, contenedor |
| [0016](docs/decisions/0016-varios-dispositivos.md) | Varios equipos: revisiones, mezcla de tres vías por trazo, motor que pregunta |
| [0017](docs/decisions/0017-estudio.md) | Importar PDF, celdas de Python, mapa, dos hojas y pestañas, examen de los apuntes, PNG y SVG |
| [0018](docs/decisions/0018-fotos.md) | Fotos en la hoja: celdas con `picture`, al frente o al fondo de la tinta, recorte que no destruye |
| [0019](docs/decisions/0019-interfaz.md) | Biblioteca con columna lateral, un solo botón «Nuevo», Configuración única |
| [0020](docs/decisions/0020-tinta.md) | Motor de tinta propio: suavizado en píxeles de pantalla, contorno sin huecos, presión contenida |
| [0021](docs/decisions/0021-cuentas.md) | Servidor personal o con cuentas; sesión de base de datos con dueño; código por correo |
| [0022](docs/decisions/0022-creditos.md) | Créditos: saldo como suma, apartar antes de llamar, qué se devuelve, frenos |
| [0023](docs/decisions/0023-la-app-con-cuentas.md) | La app con cuentas: una base por cuenta, notas escritas antes de entrar, ejemplo, devoluciones |
| [0024](docs/decisions/0024-privacidad-y-servidor.md) | Permiso antes de la IA, borrar también de los respaldos, varios verificadores, revisión de seguridad, servidor de estudiantes |
| [0025](docs/decisions/0025-pulido.md) | Pulido: barra que no cambia, paneles que hacen lugar, hoja en mosaicos, movimiento, carga por partes |
| [0026](docs/decisions/0026-otros-modelos.md) | Modelos de otras empresas por OpenRouter; examen universitario que califica el código |
| [0027](docs/decisions/0027-haiku-con-segunda-lectura.md) | Haiku lee; Sonnet vuelve a leer antes de mostrar un error; límite mensual por persona |

## Reglas que no son obvias en el código

1. **Un falso ❌ es el peor fallo posible.** Cuando el verificador no puede decidir, el resultado es `unverifiable`, nunca `error`. No parsear es un fallo nuestro, no del alumno. Los tests `assert_no_false_errors` existen para esto.
2. **Nunca `sympify()`** sobre texto del modelo. Solo `safe_parse`. El guardia de AST no es adorno: sin él, `().__class__` devuelve el tipo real y abre la vía de escape por `__subclasses__()`. Hay un test que lo fija.
3. **`integrate` no está en la lista blanca** a propósito: evalúa, y eso convertiría un paso «integro ambos lados» en su propia respuesta, tapando el error del paso siguiente.
4. **El timeout usa un subproceso**, no `signal.alarm`, que no existe en Windows.
5. **Los datos del enunciado se buscan en orden de lectura**, no por la cadena `derives_from`: se escriben arriba de la hoja y son premisa de todo el desarrollo, no de una rama.
6. **Antes de tocar el cliente de Anthropic, carga el skill `claude-api`.** Lo pide §4 del spec y la API cambió más de lo que la memoria sugiere.
7. **Antes de cambiar modelo o prompt, corre `app.eval`.** Si baja el porcentaje, no se cambia (§12.4).
8. **El lienzo no pasa por el estado de React.** Tinta, zoom y herramientas viven en `NotebookCanvas`; React solo pinta la barra y la biblioteca. Meter eventos de puntero en `useState` añade latencia al trazo.
9. **Los trazos guardan puntos, no contornos**, en puntos PDF (página 612 × 792). Cambiar cómo se dibuja no toca datos; cambiar el formato exige subir `format_version`, migración de Dexie y actualizar [docs/stroke-format.md](docs/stroke-format.md).
10. **La dirección publicada no se cambia.** IndexedDB va ligado al origen: otra dirección deja vacía la app instalada en el iPad.
11. **`wrangler` reescribe `package.json` y `vite.config.ts` si no encuentra `wrangler.jsonc`.** No borres ese archivo; si pasa, deshaz los cambios (versiones sin fijar).
12. **El doble toque del Apple Pencil no llega a la web.** No lo prometas ni lo busques; ver ADR 0006.
13. **`uv run pytest` falla en esta máquina** («trampoline failed»); usa `uv run python -m pytest`, y lo mismo con `ruff`, `uvicorn` y `alembic`.
14. **`app/api/main.py` no lleva `from __future__ import annotations`**: FastAPI resuelve las anotaciones en tiempo de ejecución y las dependencias son locales a `create_app()`.
15. **Cambios de tablas = migración nueva de Alembic** en `backend/migrations/versions/`; nunca `create_all`. En el frontend, tabla nueva = `db.version(n)` nueva en `db.ts`.
16. **Un script que arranque el API en Windows necesita `if __name__ == "__main__":`**: el verificador usa subprocesos y sin la guarda el hijo vuelve a ejecutar el script.

17. **Qué paso falla lo decide el verificador, no el modelo.** En la pista (`app/tutor/hint.py`), si hay un `error` el modelo solo redacta y clasifica; si no lo hay, solo puede señalar un paso `unverifiable`, y eso se presenta como opinión. Un paso `correct` nunca se señala: sería un falso ❌ por la puerta de atrás. Lo comprobado y lo opinado viajan en campos distintos (`Hint.verified` y `Hint.hint`) y el panel los pinta en recuadros distintos (SPEC §9.4).
18. **`Check.steps_json` no se reescribe.** Es lo que leyó el modelo y lo que mide el banco. Las correcciones del alumno van en `corrected_steps_json`; `verification_json` describe siempre los pasos vigentes (`current_steps()` en `db.py`).
19. **Un borrador de caso no se mide.** `app.case new` escribe `truth.draft.json`; el eval lo ignora hasta `app.case confirm`. Sin esa barrera el banco mediría al modelo contra su propia lectura.
20. **El prompt `restructure` incluye el de reconocimiento** en vez de copiar el dialecto. Editar `recognize.system.md` cambia los dos.

21. **Un gesto de dedos nuevo se decide en `canvas/gestures.ts`** (función pura, con test) y se prueba en el iPad con la mano apoyada antes de darlo por bueno. Dos gestos anteriores fallaron justo ahí.

22. **Un archivo Swift nuevo hay que darlo de alta a mano en `frontend/ios/App/App.xcodeproj/project.pbxproj`** (cuatro entradas, copia las de `PencilPlugin.swift`): el proyecto no detecta archivos solo. `npx cap sync ios` no lo hace por ti. La compilación de `.github/workflows/ios-build.yml` es la única comprobación sin Mac.
23. **La app nativa es otro origen** (`capacitor://localhost`): sus notas son un almacén aparte y el backend debe tenerlo en `ALLOWED_ORIGINS`.

24. **Lo que el modelo propone como correcto pasa por el verificador antes de mostrarse.** El paso corregido de la explicación se descarta si el verificador lo demuestra falso; la solución solo lleva insignia si todas sus fórmulas se comprobaron. La solución parte de los pasos `given` del alumno, y un paso del modelo nunca puede ser `given` (`app/tutor/solve.py`): el verificador acepta los datos sin revisarlos.
25. **«Sin errores» no es «correcto».** Con solo el enunciado en la hoja no se comprobó nada: el resumen y la pista lo dicen así, y un dato lleva marca neutra, no palomita (`summarise` en `frontend/src/review/merge.ts`).

26. **Comparar un paso con el anterior solo prueba un error si el paso no usó nada más.** Antes de devolver `error` desde una comparación pasa por `KindStrategy.settle`; una comprobación nueva que pueda acusar va como juicio propio en `strategies/base.py` y con un caso en `tests/test_career_developments.py`, en las dos listas: uno correcto que no debe marcarse y uno con error que sí. Un paso puede seguirse del anterior sin ser igual (quitar denominadores, renombrar `C`, elevar al cuadrado): eso lo decide `reread`, antes de `settle`.
27. **Una función nueva del dialecto entra por la materia** (`extra_functions` + `notation_notes` en el YAML), no editando `recognize.system.md`. `InverseLaplaceTransform` necesita su envoltorio en `safe_parse.EXTRA_CALLABLES` porque la clase de SymPy pide un cuarto argumento.
28. **Cuánto piensa el modelo lo elige el usuario** en Ajustes de revisión (*Rápida*, *Equilibrada*, *Cuidadosa* = `low`, `medium`, `high`); la libreta lo manda en cada petición y el backend guarda un cliente por nivel. `ANTHROPIC_EFFORT` en `.env` solo vale para los CLIs y para peticiones sin preferencia. Bajar el nivel es un cambio de modelo en la práctica y **no está medido**: no cambies el valor por omisión (*Cuidadosa*) sin `app.eval`.
29. **El trazo en curso se dibuja una vez por cuadro** (`scheduleOverlay`), no por evento del lápiz, y como trazo terminado (`last: true`) para que llegue hasta la punta. `finish()` dibuja de inmediato.
30. **Las pruebas del lienzo deben incluir una mano real**: muestras que retroceden, presión que salta y un lápiz que tiembla mientras «está quieto». Con trazos ideales pasaron pruebas que en el iPad fallaban siempre (`withoutBacktracks`, `steady` en `strokes/outline.ts`; `withoutDwell` en `strokes/shapes.ts`).
31. **Una marca solo se coloca si su lugar es inequívoco** (`placeSteps` en `review/marks.ts`: tantos renglones como pasos). En cualquier otro caso, una sola insignia. Una marca junto al renglón equivocado es un falso ❌ a la vista. Las marcas guardan ids de trazos, nunca coordenadas. Una fracción cuenta como un renglón y un exponente es del renglón de abajo (`groupRows`); al abrir la revisión, la hoja va al renglón del error.

32. **El chat es lo único que no pasa por el verificador**: se rotula como del modelo y el prompt lo ata a los veredictos. Su respuesta viaja por SSE con los datos en JSON; el generador abre su propia sesión de base de datos porque la de la petición puede estar cerrada cuando termina de transmitir.
33. **Nada que cueste dinero se envía solo.** La cola sin conexión avisa y espera un toque; las ayudas son botones.
34. **`render()` puede llamarse antes de que carguen las páginas** (las revisiones llegan por su cuenta): cualquier cosa nueva que dibuje el lienzo debe tolerar `pages` vacío.
35. **Al banco de errores solo se entra con un toque del alumno, y nunca un paso `correct`.** Un renglón mal leído también parece un error; por eso corregir una lectura borra la entrada si el paso queda bien (`follow_correction` en `app/api/errors.py`). El banco vive en el backend; `db.errors` es una copia para leer sin conexión y solo se escribe con lo que el backend respondió.
36. **Las rutas del banco reciben JSON; las demás, formularios.** En un cambio parcial hay que distinguir «no lo mando» de «lo borro» (`model_fields_set`). En el cliente, `call()` añade la velocidad solo a los formularios.
37. **En el repaso, el modelo escribe los ejercicios y nada más.** Cuántos van a cada error lo decide `plan_slots`; si un intento salió bien lo decide el verificador (`attempt_outcome`); un ejercicio cuyo resultado contradice sus propios datos se descarta y un resultado solo se muestra si se comprobó (`app/tutor/practice.py`). El primer intento decide el ejercicio: no lo cambies a «el último», o corregir con la respuesta a la vista contaría como dominar el error.
38. **Toda ruta que cambie una revisión llama a `reindex(db, row)` antes de `commit`.** El índice de búsqueda no tiene disparadores (el texto vive en JSON): una ruta nueva que lo olvide deja resultados viejos. Lo tecleado en la búsqueda pasa siempre por `match_expression`, que lo vuelve palabras entre comillas; nunca se concatena a la consulta de FTS5.
39. **Una gráfica es un árbol de datos, no código.** `app/plotting.py` solo emite nodos de su lista y la libreta solo evalúa los de la suya (`plot/evaluate.ts`, con `Object.hasOwn`). Una función nueva entra en las dos listas y en las pruebas de ambas. Lo que no sea `y = f(x)` de una variable se rechaza con el motivo: no «despejes» ni des valores por tu cuenta para poder dibujar.

40. **Nada sale del iPad sin que el servidor confirme que lo tiene completo.** Archivar y liberar espacio comparan páginas y trazos con lo que el servidor respondió (`backup/archive.ts`); si no coincide, no se borra nada. Un cuaderno `evicted` nunca se sube: aquí está vacío y pisaría la copia buena.
41. **Restaurar un cuaderno desde el servidor conserva los ids** de páginas y trazos (`restoreNotebook`); importar un archivo a mano crea ids nuevos (`importNotebook`). No las unifiques: revisiones, marcas, gráficas y ejercicios apuntan a esos ids.
42. **La retención del almacenamiento externo se decide leyendo su propio listado**, nunca con `rclone sync` desde este disco: un servidor recién creado tiene la carpeta vacía y lo vaciaría.
43. **El contenedor solo escribe en `/data` y `/backups`**, con usuario sin privilegios. Todo archivo temporal va ahí (lo encontró la prueba de restauración). Cambios en `backend/Dockerfile` o `app/backup.py` se prueban con `deploy/prueba-restauracion.sh`, no solo con pytest.
44. **`/api/ping` no pide token** y no debe decir nada más que `{"ok": true}`. Las otras dos rutas abiertas son las de entrar (`/api/auth/code` y `/api/auth/session`), solo con cuentas, y nunca revelan si un correo tiene cuenta.

45. **La app se llama «Write»; por dentro sigue siendo `paso`.** Solo cambió lo que el usuario lee (título, manifiesto, biblioteca, nombre de la app nativa, mensajes). No renombres la dirección publicada (regla 10), la base `paso` de Dexie, las claves `paso:*` de `localStorage`, el formato `paso-notebook` ni la extensión `.paso.json`, `paso.db`, los respaldos `paso-*.tar.gz`, el `appId` de Capacitor ni el repositorio: cada uno de esos nombres está en datos ya guardados. Y «paso» también es la palabra para un renglón del desarrollo: «Paso 3» no es el nombre de la app.

46. **Un `error` de iteración numérica exige un iterado numerado** (`_is_iterate`): `a`, `b`, `c` cambian de valor en cada vuelta. `recomputed_iterate` solo confirma. En materias con `approximate_methods`, un número no se compara con la integral exacta.
47. **Lo que toque `app/backup.py` puede correr como root** (consola de Fly): lo que escriba se entrega con `_hand_over`.
48. **Una tabla local nueva que cuelgue de un cuaderno va en `NOTEBOOK_TABLES`** (`library/actions.ts`), o borrar el cuaderno deja huérfanos. Todo cambio que el servidor deba conocer llama a `markPending`.

49. **El anexo de posiciones va aparte** (`recognize.positions.md`, `PromptSpec.extended`): no lo integres a `recognize.system.md`, o deja de ser comparable lo medido sin él.
50. **Todo POST puede tardar más de lo que un proxy tolera en silencio.** `KeepAlive` lo resuelve para todos: la libreta lee `late_status` en `call()`. Una llamada nueva que use `fetch` por su cuenta debe hacer lo mismo. `/api/check` acepta `request_id`, el id que evita cobrar dos veces; la cola lo conserva como su propio id.

51. **Quien cambie un cuaderno fuera del lienzo llama a `announce` y a `markPending`** (`backup/live.ts`, `backup/sync.ts`): lo primero lo pinta en las vistas abiertas, lo segundo lo sube. Ya no hay que reconstruir la hoja.
52. **La base (`db.bases`) solo se escribe con lo que el servidor confirmó**, y `PUT /api/notebooks` siempre lleva `?base=`. Sin la base, un borrado de aquí parece algo nuevo de allá. En la duda, la mezcla conserva la tinta.
53. **Dentro de una hoja, `position: fixed` se mide contra su mitad** (`.pane` con `contain`). Usa `%`, no `vw`/`dvh`; `--safe-top`, no `env(safe-area-inset-top)`; `useId` para ids; y el tamaño del contenedor, no `window.innerWidth`.
54. **Un `asset` nunca cambia de contenido.** Se sube una vez, y en los respaldos va una vez en `backups/assets` (enlace duro si es el mismo disco), no en cada archivo. Contenido nuevo = id nuevo.
55. **Pyodide y los archivos de pdf.js se sirven con su versión en la ruta** (`runtimeFiles` en `vite.config.ts`) y se guardan con CacheFirst. No los metas en la precarga: son 15 MB. Las celdas nunca se ejecutan solas.

56. **Una `Cell` con `picture` es una foto**, no Python: lo que sea solo de una de las dos filtra con `isPhoto`. Quien junte imágenes de un cuaderno usa `picturesOf` (hojas **y** fotos), nunca solo `page.asset_id`; en el backend, `assets_of_copy`.
57. **La barra de herramientas no cambia con la selección**: lo que actúa sobre lo seleccionado va en `SelectionBar`. Un botón nuevo en cualquiera de las dos se mide a 744, 820, 1024 y en media pantalla: lo primero que desaparece es ⋯.
58. **En una superficie, lo que no cabe en el rango se omite**, no se recorta (`sampleSurface`): un recorte plano es una meseta falsa.
59. **Una hoja recorta lo que se sale de ella, así que nada se deja con coordenadas fuera.** Lo que se arrastra pasa por `landing` (`canvas/landing.ts`), que le cambia la hoja y lo mete completo; soltarlo sin cambiar `page_id` lo vuelve invisible. `strayInk` recupera al abrir la tinta que dejó así la versión del 2026-12-26.
60. **Quien dibuje una hoja pasa por `layered`** (`canvas/photos.ts`): pantalla, imagen a revisar, miniatura, PDF, PNG y SVG. Una foto con `over` va entre los trazos, no antes de todos.
61. **Un ajuste nuevo va en `settings/Settings.tsx`, no en ⋯**, y un gesto nuevo se explica en `settings/Guide.tsx`. Las preferencias de escritura se cambian con `changeWriting`, que avisa a los cuadernos abiertos; no las guardes en `useState`.
62. **Un aviso no se ve detrás de un `<dialog>` abierto**: los errores de Configuración se pintan dentro de ella.
63. **En la tinta, lo que depende de la mano o del vidrio se mide en píxeles de pantalla, no en unidades de página** (`scale` del trazo). Un umbral fijo en la hoja no se nota a 1× y destruye la letra a 6×: todo cambio en `strokes/outline.ts` se mira a los dos zooms.
64. **Las piezas del contorno giran todas en el mismo sentido** (`outline`): al revés, dos que se encimen se cancelan y dejan un hueco. Se rellenan en un solo `fill`, o el marcador se oscurece donde se cruzan.

65. **En el API nunca se abre `Session(engine)` para datos de una persona**: `OwnedSession(engine, owner)` o la dependencia `Db`. Una tabla nueva con algo de alguien hereda de `Owned`; un archivo nuevo va en `folder_for`; el SQL directo filtra por `owner_id` a mano. Saltarse el filtro es `execution_options={"everyone": True}`, y hoy solo lo usan `taken` y el límite de gasto del servidor.
66. **Una ruta nueva se agrega a la tabla de `tests/test_accounts.py`** o la suite falla: ahí se comprueba que otra cuenta no llegue a ella. Si recibe un id creado por la app, llama a `taken` antes de gastar o escribir.
67. **Al modelo solo se llega dentro de `with paying(db, acción, ref) as charged:`**, con `charged(usage)` antes del `commit`. Fuera de ahí no hay límite de gasto ni créditos. Una acción nueva necesita precio en `PRICES` (`app/credits.py`), y `test_every_paid_action_is_charged_its_price_once` falla si no se usa.
68. **El saldo nunca se guarda ni se corrige a mano**: se agrega un movimiento (`app.accounts give`, también negativo).

69. **Una clave de `localStorage` con algo de una persona se nombra con `own()`** (`account/space.ts`), nunca `"paso:…"` a mano: compartida, mezcla cuentas. Fuera quedan solo la herramienta y el grosor. La base y la sesión se leen una vez al cargar; cambiar de cuenta es `enter` o `leave`, que recargan.
70. **Un botón que gaste lleva `<Price of="…">`** (`account/Price.tsx`), con el precio que mandó el servidor.
71. **`library/example.json` no se edita a mano**: lo escribe `tests/test_example.py` con `UPDATE_EXAMPLE=1`, pasando por el verificador. Un cuaderno con `example` no se sube mientras nadie escriba en él.
72. **`app.case` solo usa revisiones propias o compartidas a propósito** (`Report.share`). No abras otro camino hacia lo de un alumno.

73. **El permiso se revisa en `paying`, no en la app** (428). Cambiar lo que dicen los textos legales es cambiar su *Versión* y `TERMS`, y vuelve a preguntar a todos. Lo que promete el aviso (plazos, a quién se manda) tiene que ser cierto en el código: si cambias uno, cambia el otro.
74. **Lo que alguien borra se anota con `note_erased`** (`app/backup.py`): sin eso, sus imágenes se quedan para siempre en los respaldos y restaurar uno viejo lo devuelve. Subir `BACKUP_KEEP_*` en el servidor de estudiantes rompe el aviso; `cuentas ready` lo dice.
75. **Un verificador se pide con `verifiers.borrow()`** y se mata con `kill`, nunca `terminate`; nace con `spawn`. Con `fork`, el valor de fábrica en Linux, hereda del servidor web el ignorar la señal y no termina nunca.
76. **Una ventana (`<dialog>`) abierta desde otra detiene su evento `close`** (`Legal.tsx`): React lo sube, y la de atrás se cierra también.
77. **Una dirección externa nueva en la app se agrega a `frontend/public/_headers`**, o el navegador la bloquea solo en la versión publicada: `npm run preview` no usa ese archivo.

78. **Dos módulos no pueden distinguirse solo por mayúsculas** (`Consent.tsx` y `consent.ts`): aquí y en GitHub compila, y falla en la laptop con Windows que publica. Lo vigila `src/names.test.ts`.

79. **Un color, sombra, radio o duración sale de las variables de `:root`** en `index.css`. `--ok`, `--bad` y `--doubt` solo significan comprobado, error y duda.
80. **Lo que aparece y desaparece va dentro de `<Leaving>`** (`ui/Leaving.tsx`), y mientras se va sigue en el documento, `inert`: una prueba busca `.staying > …`. Se pregunta con `confirm()` de `ui/confirm.tsx`, nunca `window.confirm`.
81. **Lo que flota sobre la hoja respeta `--cover-right` y `--cover-bottom`**, y un panel nuevo usa `SidePanel` para decir cuánto tapa.
82. **Mover la hoja no pinta nada**: la tinta está en mosaicos (`canvas/tiles.ts`) y solo cambia el `transform` del conjunto. Nunca copies ni redibujes un lienzo del tamaño de la pantalla en cada cuadro: en escritorio parece gratis y en el iPad la hoja deja de moverse. `invalidate()` es «cambió todo», `touch(página, caja)` es «cambió esta tinta», `invalidate(true)` es «solo se movió»; usar el último cuando algo cambió deja tinta vieja a la vista.
83. **La hoja empieza en `TOP`** (`canvas/view.ts`), no en el margen: toda cuenta de posición vertical sale de ahí.
84. **Una pantalla o tarjeta que no hace falta para escribir se importa con `part()`.** Un `import` normal en cualquier otro archivo la regresa al arranque (el build avisa con `INEFFECTIVE_DYNAMIC_IMPORT`).

85. **`waitlist/` es otro sitio, con correos de gente.** Lo que promete su aviso está en el código ([guía](docs/lista-de-espera.md)): se cambian juntos. `src/worker.js` solo exporta el `default`; cualquier otra cosa impide que Cloudflare lo arranque, y las pruebas de Node no lo notan solas. El nombre de quien responde vive en `responsable.json`, nunca en git.

86. **`app.compare` orienta, `app.eval` decide.** Compara contra lo que quedó guardado, que casi siempre leyó el modelo de hoy: le da ventaja y no prueba quién leyó bien.
87. **La clave de `evaluation/exam.yaml` se calcula, no se escribe de memoria**: un problema nuevo entra también en `tests/test_exam.py`, resuelto por otro camino. Con cuentas encendidas, `build_provider` rechaza un modelo de otra empresa porque el aviso de privacidad nombra a Anthropic: se cambia primero el aviso.
88. **Lee Haiku y Sonnet confirma** (`read_again` en `app/api/main.py`): ningún `error` de una lectura barata llega al alumno sin segunda lectura o sin el aviso de que faltó. Una ruta nueva que lea una hoja y emita veredictos hace lo mismo. El cambio a Haiku lo decidió el usuario sin medir: `app.compare` y `app.eval` siguen pendientes.

## Idioma

Código, nombres y commits en **inglés**. Interfaz, mensajes al usuario, documentación y ADRs en **español** (§4).
