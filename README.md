# Write

Libreta inteligente para iPad que revisa, corrige y explica desarrollos de ingeniería escritos a mano.

Antes se llamaba «Paso»: ese nombre sigue en la dirección publicada, en el repositorio y en los nombres de archivos y de la base de datos, que no se cambian para no perder datos.

El spec completo está en [docs/SPEC.md](docs/SPEC.md). Las decisiones de diseño, en [docs/decisions/](docs/decisions/).

**Estado:** todas las fases del spec están construidas, y también lo pedido el 2026-12-24 (varios equipos, dos hojas, importar PDF, Python, mapa). El backend está en un servidor. Falta probarlo en el iPad con el modelo real y medirlo; ver [Qué falta](#qué-falta).

- **La libreta** (`frontend/`): PWA para iPad que funciona sin conexión. Ver [ADR 0006](docs/decisions/0006-fase1-frontend.md).
- **El revisor** (`backend/`): transcribe y verifica un desarrollo. Se usa desde la libreta por HTTP ([ADR 0007](docs/decisions/0007-fase2-api.md)) o con dos comandos de terminal ([ADR 0001](docs/decisions/0001-fase0-scope.md)).

## La libreta (frontend)

Requiere **Node 22.12 o más nuevo**. Todo se corre desde `frontend\`.

```powershell
npm install          # instalar dependencias (versiones fijas)
npm run dev          # servidor de desarrollo en http://localhost:5173
npm test             # pruebas (sin red)
npm run build        # compila a dist\
npm run preview      # sirve dist\ en http://localhost:4173, como en producción
npm run deploy       # compila y publica en Cloudflare
```

`npm run dev` no activa el modo sin conexión: el service worker solo existe en la versión compilada. Para probar eso usa `npm run preview`.

### Probar en el iPad

El iPad exige HTTPS para instalar la app y trabajar sin conexión, así que se publica en una dirección fija de Cloudflare:

**https://paso-libreta.paso-frontend.workers.dev**

1. La primera vez, inicia sesión: `npx --yes wrangler@4.161.0 login` (abre el navegador para autorizar).
2. Publica: `npm run deploy`.
3. En el iPad, abre la dirección en Safari → Compartir → **Agregar a inicio**.
4. Ábrela desde el ícono con internet una vez; después funciona en modo avión.

Aquí solo se publican los archivos de la app, nunca tus notas: viven en el almacenamiento de Safari para esa dirección, con copia en tu servidor. Por eso la dirección no debe cambiar: en otra dirección la app empieza vacía.

Tras publicar una versión nueva, el iPad la descarga al abrir la app con internet y la usa a partir de la siguiente vez que la abras (ciérrala del todo desde el selector de apps).

### Biblioteca y Configuración

A la izquierda están tus materias por semestre; toca una para ver sus cuadernos. **+ Nuevo** crea un cuaderno o una materia (ahí mismo eliges o creas el semestre) e importa PDF o fotos. Lo demás (cambiar nombre, color, mover a otra materia, archivar, borrar) está en el **⋯** de cada cosa.

El **engrane**, en la biblioteca y en la barra del cuaderno, abre **Configuración**: gestos, guía rápida, velocidad y gasto de la IA, servidor y respaldo, y la versión instalada.

### Gestos y atajos de la libreta

La lista completa, con dibujos, está en **Configuración → Guía rápida**.

- **Deshacer:** toque corto con dos dedos. **Rehacer:** con tres. Si la mano apoyada los dispara, apágalos en **Configuración → Escritura y gestos**.
- **Lazo:** con algo seleccionado aparecen *Duplicar* y *Borrar*. Las esquinas cambian el tamaño sin deformar; los puntos de los lados estiran en un solo sentido.
- **Formas:** traza y deja el lápiz quieto un momento: recta, flecha (un tramo con una o dos barbas en la punta), círculo, triángulo o rectángulo. Las rectas casi horizontales, verticales o a 45° quedan exactas.
- **Páginas:** **⋯ → Ver y ordenar las páginas…** muestra las miniaturas; toca una para ir a ella. El **⋯** de cada una la mueve o la borra.
- **Garabatear para borrar** viene apagado. Se enciende en **Configuración → Escritura y gestos**: un zigzag apretado sobre un trazo lo borra. Una raya que tacha no borra nada.
- Abajo al centro se ve en qué página vas. La barra recuerda la pluma y el grosor que dejaste.

Estos gestos están probados en computadora, **todavía no en el iPad**.

### Respaldo de las notas

Con el servidor configurado, los cuadernos se copian solos ([guía](docs/despliegue.md)); la línea al pie de la columna de la biblioteca dice si falta alguno.

Para una copia a mano: en un cuaderno, **⋯** → *Exportar…*. Eliges qué páginas salen, como **PDF**, **PNG** o **SVG** (estos dos, un archivo por página), o sacas el cuaderno completo como JSON (respaldo). Se abre la hoja de compartir de iOS; desde ahí se guarda en Archivos o Nextcloud. El formato del JSON está en [docs/stroke-format.md](docs/stroke-format.md).

Para **restaurar** un respaldo: en la biblioteca, **+ Nuevo → Importar PDF o fotos**, y elige el archivo `.json`. Entra como un cuaderno nuevo; nunca pisa uno existente.

Instalada en la pantalla de inicio, la app no sufre el borrado a los 7 días que Safari aplica a las páginas web; el riesgo que queda es que iOS reclame espacio si el iPad se llena (según la documentación de WebKit, consultada vía buscador el 2026-11-13). Por eso el respaldo sigue importando.

### En varios equipos

Abre la misma dirección en la computadora (Chrome, Edge o Safari) y pon la misma dirección del servidor y el mismo token en **Configuración → Servidor y respaldo**. Tus cuadernos aparecen como «En el servidor» y se descargan al abrirlos.

- Lo que escribes en un equipo llega al otro en unos segundos, si los dos tienen la app abierta y conexión. Sin conexión se sigue escribiendo; al volver, se juntan los cambios de los dos.
- **Borrar un cuaderno en un equipo no lo borra en los demás.** Es a propósito.
- Cambiar el nombre de un cuaderno viaja; el de una materia o un semestre, su color, o mover un cuaderno a otra materia, no.

### Dos hojas y pestañas

**⋯ → Ver dos hojas a la vez**. La línea azul marca la mitad en uso: ahí se abre la pestaña que toques. Con **+** abres otro cuaderno. Pueden ser dos páginas del mismo cuaderno: lo que escribes en una se ve en la otra.

### Traer notas de otra app

Expórtalas a **PDF** desde GoodNotes, Notability, OneNote o Samsung Notes e impórtalo con **+ Nuevo → Importar PDF o fotos**, o dentro de un cuaderno con **+ → PDF o imágenes como hojas…**. Llegan como hojas para escribir encima. La tinta vieja no se puede editar trazo por trazo: los archivos propios de esas apps son cerrados. Máximo 300 páginas por PDF.

### Mover algo a otra hoja

Enciérralo con el lazo y arrástralo a la otra hoja. Si no está a la vista, mantén lo que arrastras en el borde de abajo o de arriba: el cuaderno avanza solo. Sus marcas de revisión se van con él. Sirve igual para fotos y celdas de Python.

### Fotos en la hoja

Toca **+ → Foto…** en la barra y elige una o varias. La foto queda encima de lo que ya había; lo que escribas después queda encima de ella.

- **Seleccionarla:** tócala con un dedo, o con el lazo.
- **Mover:** arrástrala, con el dedo o el lápiz. **Tamaño:** una esquina conserva la proporción; un lado la estira.
- **Girar:** arrastra el círculo que sale junto a ella; se detiene sola en los ángulos rectos. *Girar 90°* está en la barra de abajo.
- **Recortar:** arrastra las esquinas o los lados. No se pierde nada: *Foto completa* la recupera.
- *Al frente* la pone encima de lo escrito y de las demás fotos; *Al fondo*, debajo de todo. También *Duplicar* y *Borrar*. Todo se puede deshacer. **Listo**, o tocar fuera, la suelta.
- Con el lazo puedes mover juntas la foto y la tinta que tiene encima.
- Sale en PDF, PNG, SVG y en el respaldo, y llega a tus otros equipos.

Una foto que ya habías importado **como hoja** se convierte en una de estas con **⋯ → Soltar la imagen de esta hoja…**

### Celdas de Python

**+ → Celda de Python**, en la barra. Escribe código y toca **Ejecutar** (o Shift + Enter). Las celdas de un cuaderno comparten variables; el resultado y las gráficas de matplotlib quedan guardados bajo el código. Se mueve arrastrando su encabezado y se ensancha desde el borde derecho.

La primera ejecución necesita internet para bajar Python (unos 13 MB), y la primera vez que importes `numpy`, `matplotlib`, `scipy` o `sympy`, también. Después funciona sin conexión.

### Mapa

En la biblioteca, **Mapa** une los temas con las hojas que los tratan. Se arma solo con lo que la app ya leyó: tus revisiones y el texto de los PDF importados. Desde una hoja: **⋯ → Hojas relacionadas**. Es gratis y funciona sin conexión.

### Examen de tus apuntes

En la biblioteca, **⋯** de un cuaderno → **Examen de estos apuntes…**. Escribe ejercicios sobre lo que cubre ese cuaderno (lo revisado y el texto de los PDF importados). Se resuelven y se revisan como en [Repasar](#repasar). Cuesta unos centavos.

### App nativa (opcional)

Existe un proyecto para instalar la libreta como app de iPad y así recibir el **doble toque del Apple Pencil**. Necesita una Mac con Xcode y, con cuenta gratuita, hay que reinstalarla cada 7 días. Todavía no se ha probado en ningún iPad. Guía: [docs/app-nativa.md](docs/app-nativa.md).

## El revisor (backend)

Lo que sigue (requisitos, puesta en marcha, comandos, materias, costos y banco de pruebas) es todo del backend.

## Requisitos

- **Python 3.12.** Ya lo tienes en `C:\Users\pakal\AppData\Local\Programs\Python\Python312`.
- **`uv`** para las dependencias.

Ojo con un detalle de Windows: escribir `python` a secas abre la Microsoft Store, porque el alias de ejecución apunta al stub. Usa **`py -3.12`** en su lugar. Todos los comandos de abajo ya lo hacen.

### Instalar uv

```powershell
py -3.12 -m pip install uv
```

Queda en `...\Python312\Scripts\uv.exe`, que no está en el PATH. Por eso los comandos usan `py -3.12 -m uv`. Si prefieres escribir solo `uv`, agrega esa carpeta al PATH.

## Puesta en marcha

```powershell
cd backend
py -3.12 -m uv sync
Copy-Item .env.example .env
```

Abre `backend\.env` y pon tu `ANTHROPIC_API_KEY`. Ese archivo está en `.gitignore` y nunca debe subirse.

## Comandos

Todos se corren desde `backend\`.

```powershell
# Transcribir y verificar una foto
py -3.12 -m uv run python -m app.poc ..\fotos\ed-01.jpg --materia ED

# Igual, pero imprime el JSON completo (útil para armar truth.json)
py -3.12 -m uv run python -m app.poc ..\fotos\ed-01.jpg --materia ED --json

# Correr el banco de pruebas completo
py -3.12 -m uv run python -m app.eval

# Lo mismo desde la caché, sin gastar API
py -3.12 -m uv run python -m app.eval --no-llm

# Convertir una revisión hecha desde la libreta en un caso del banco de pruebas
py -3.12 -m uv run python -m app.case list
py -3.12 -m uv run python -m app.case new <revisión> --id ed-01
py -3.12 -m uv run python -m app.case confirm ed-01

# Tests (no tocan la red: el modelo va simulado)
py -3.12 -m uv run pytest

# Lint y formato
py -3.12 -m uv run ruff check .
py -3.12 -m uv run ruff format .
```

## Materias

Una materia es un archivo YAML en `backend/app/subjects/`. Agregar una **no requiere tocar código** (SPEC §12.5): copia `ed.yaml`, cámbiale el `slug`, la notación, las estrategias de verificación y la taxonomía de errores.

Hoy existen `general`, `ed` (Ecuaciones Diferenciales), `circuitos1` (Circuitos Eléctricos I, solo DC), `dinamica` (Dinámica) y `metodos` (Métodos Numéricos). `general` y `ed` entienden la transformada de Laplace y su inversa; `metodos` recalcula las iteraciones de Newton-Raphson y de punto fijo a partir de la función, y no toma por error que un valor aproximado difiera del exacto.

En la libreta, la materia se elige al crearla y se puede cambiar después: **⋯** de la materia → *Se revisa como*. Los tipos de error y temas de `dinamica` y `metodos` son una propuesta: edita el YAML si en tu curso se llaman distinto.

## Costos

Cada llamada al API se registra en `backend/usage.jsonl` con tokens y costo estimado. Los precios viven en `backend/app/llm/pricing.yaml`, con la fecha en que se consultaron.

La **caché de reconocimiento** (`backend/.cache/`) guarda la transcripción de cada imagen por (imagen, versión del prompt, modelo). Mientras no cambies el prompt ni el modelo, volver a correr el eval no cuesta nada. Borrarla solo cuesta dinero, nunca datos.

## Banco de pruebas

Cómo agregar ejercicios y anotar la transcripción correcta: [backend/eval/README.md](backend/eval/README.md).

**Hoy el banco está vacío**: nada sobre la calidad de la lectura ni de la pista está medido todavía. El camino corto para llenarlo es revisar ejercicios desde la libreta y convertirlos con `app.case` (ver abajo).

## Revisar desde la libreta

La libreta le manda al backend la selección del lazo y muestra cómo se leyó y qué dice el verificador de cada paso. El backend corre en tu laptop y el iPad lo alcanza por un túnel HTTPS.

### Una sola vez

1. **Clave de Anthropic.** Créala en console.anthropic.com (necesita saldo) y pégala en `backend\.env` como `ANTHROPIC_API_KEY`.
2. **Token de la app.** Genera uno y pégalo en `backend\.env` como `APP_TOKEN`:

```powershell
py -3.12 -c "import secrets; print(secrets.token_hex(24))"
```

3. **Túnel.** Instala cloudflared:

```powershell
winget install Cloudflare.cloudflared
```

### Cada vez que quieras revisar

En una terminal, desde `backend\`:

```powershell
py -3.12 -m uv run python -m uvicorn app.api.main:app --port 8000
```

En otra terminal:

```powershell
cloudflared tunnel --url http://localhost:8000
```

El túnel imprime una dirección `https://….trycloudflare.com`. **Cambia en cada arranque.** En la libreta: **Configuración → Servidor y respaldo**, pega esa dirección y el token, y toca *Probar conexión*.

Luego, en un cuaderno: herramienta **lazo**, encierra el desarrollo y toca **Revisar**. Para revisar la hoja entera sin usar el lazo: **⋯ → Revisar la página completa**.

### Si un paso se leyó mal

Debajo de cada paso hay un enlace **Corregir lectura**. Escribe el paso en LaTeX tal como está en tu hoja (se ve una vista previa mientras tecleas) y toca *Guardar y verificar*. El backend lo vuelve a estructurar y verifica todo el desarrollo otra vez. El paso queda marcado «Corregido por ti».

- Los pasos de **lectura dudosa** (confianza menor a 0.7) siguen resaltados en ámbar: empieza por esos.
- Si el backend no logra convertir lo que escribiste a una forma comprobable, el paso queda como **no verificable**, nunca como error.
- Cada corrección es una llamada pequeña al modelo y se suma al costo de la revisión.

### Marcas sobre la hoja

Después de revisar, junto a cada renglón aparece una marca: **✓** verde (comprobado), **✕** rojo (error, con el renglón subrayado) o **!** ámbar (no se pudo comprobar). El enunciado no lleva marca.

- **Toca una marca**, con el lápiz o con un dedo, y se abre una tarjeta con lo que se comprobó de ese paso y un botón para pedir la pista. Se cierra al volver a escribir; con *Fijar* se queda.
- Si mueves el desarrollo con el lazo, las marcas se van con él. Si borras parte de lo revisado, se ponen **grises**: hay que revisar de nuevo.
- Las marcas por renglón solo aparecen cuando la app puede distinguir sin duda qué renglón es cada paso. Si no, pone **una sola insignia** en la esquina del desarrollo, que abre la revisión completa. Es a propósito: una ✕ junto al renglón equivocado sería peor que ninguna.
- No salen en el PDF.

### Las tres ayudas

Después de revisar, el panel ofrece tres botones. Ninguno se pide solo, porque cada uno cuesta unos centavos:

- **Pista:** dónde mirar, sin dar la respuesta.
- **Explícame:** de qué tipo es el problema y por qué aplica el método, un comentario junto a cada paso (por qué está bien, o qué idea hay detrás del error), cómo debió quedar el paso que falla y qué hacer a continuación si te quedaste a medias.
- **Ver solución:** el problema resuelto paso a paso, con el porqué de cada uno.

Lo que el modelo propone como correcto se comprueba con matemáticas antes de mostrártelo:

- El paso corregido de la explicación aparece en verde si se comprobó, en ámbar si no se pudo comprobar, y **no aparece** si resultó estar mal.
- La solución lleva la insignia «Solución verificada simbólicamente» solo si todas sus fórmulas se comprobaron, partiendo de lo que tú escribiste. Si no, dice «no verificada: revísala con cuidado».

Si en la hoja solo está el enunciado, el panel lo dice («Solo veo el enunciado») en vez de decir que todo está bien.

### La pista

Cuando la lectura esté bien, toca **Pedir pista**. Aparecen dos recuadros que nunca se mezclan:

- **Comprobado con matemáticas** (verde): lo que demostró el verificador. Si encontró un error, aquí dice en qué paso.
- **Opinión del modelo (puede equivocarse)** (ámbar): el tipo de error según la lista de la materia y una pista corta, sin la respuesta.

Qué paso falla lo decide el verificador, no el modelo. Si el verificador no encontró nada, el modelo solo puede opinar sobre pasos que no se pudieron comprobar, y nunca puede señalar un paso que ya se demostró correcto. Si todo quedó comprobado, la pista no cuesta nada porque no se llama al modelo. Corregir un paso después borra la pista, porque se escribió sobre la lectura anterior.

### Llenar el banco de pruebas con tus revisiones

Mide qué tan bien lee el modelo **tu** letra. Hacen falta unas 10 revisiones variadas, algunas con errores tuyos.

**En el iPad**, en cada revisión:

1. Compara lo que se leyó con lo que escribiste. Si algo está mal, **Corregir lectura**.
2. Si un paso tiene un error que sí es tuyo, **Guardar en mi banco de errores** y elige el tipo. El caso saldrá ya clasificado.

**En la laptop**, desde `backend\`. Pide un respaldo al servidor, que es donde están las revisiones, y tráelo:

```powershell
fly ssh console -C "respaldo create"
```

```powershell
fly ssh sftp get /data/backups/paso-AAAAMMDD-HHMMSS.tar.gz
```

(También se puede descargar de R2 en el panel de Cloudflare.) Convierte las revisiones en borradores:

```powershell
py -3.12 -m uv run python -m app.case --from paso-AAAAMMDD-HHMMSS.tar.gz drafts
```

Crea un borrador por revisión y una **página** (`backend\eval\cases\revisar.html`) con cada foto junto a lo que se leyó. Ábrela en el navegador y compara. Los borradores **no cuentan** hasta que los confirmas; el comando exacto te lo escribe al terminar:

```powershell
py -3.12 -m uv run python -m app.case confirm ed-01 ed-02 dinamica-01
```

Luego la medición (llama al modelo real: unos centavos por caso):

```powershell
py -3.12 -m uv run python -m app.eval
```

Sin `--from`, `app.case` lee las revisiones hechas contra el backend de esta computadora. Detalles en [backend/eval/README.md](backend/eval/README.md).

**Los casos se quedan en tu computadora:** llevan la foto de tu letra y el repositorio es público, así que git los ignora. Guarda una copia de `backend\eval\cases` en tu nube. Los resultados sí se guardan en el repositorio.

### Marcas en más revisiones (cuando haya medición)

Las marcas ✓ ✕ ⚠ van junto a cada renglón solo cuando la tinta basta para saber cuál es cuál. Si no, sale una sola insignia. El modelo puede ayudar diciendo dónde está cada paso, pero hay que comprobar que no lea peor por eso:

```powershell
py -3.12 -m uv run python -m app.eval --positions
```

Compara ese resultado con el de la corrida normal y mira los recuadros en `backend\eval\results\posiciones`. Si la exactitud **no baja** y los recuadros caen en su renglón, actívalo en el servidor:

```powershell
fly secrets set RECOGNITION_POSITIONS=true
```

### Preguntarle al tutor

Al final del panel de una revisión hay un chat. Sabe qué escribiste, cómo se leyó, qué dijo el verificador y qué ayuda ya viste. La respuesta aparece mientras se escribe.

- **Para mostrarle otra parte de la hoja,** selecciónala con el lazo y marca *Mostrarle lo que tengo seleccionado* antes de enviar.
- Lo que responde es del modelo y **puede equivocarse**: es lo único de la app que no se comprueba con matemáticas.
- La conversación se guarda con la revisión y se puede releer sin conexión.
- Opcional: en `backend\.env`, `ANTHROPIC_MODEL_CHAT` usa un modelo más barato solo para el chat.

### Mi banco de errores

Cuando una revisión marca un paso con ✕, debajo aparece **Guardar en mi banco de errores**. Tócalo cuando el error sí fue tuyo (si fue una mala lectura, usa *Corregir lectura*). Guardar no cuesta nada.

- **Dónde verlo:** en la biblioteca, botón **Mis errores**. Muestra cada materia con sus conteos por tipo de error y lo que más se repitió en los últimos 30 días.
- **Tipo y tema:** si ya habías pedido la pista, llegan propuestos por el modelo; si no, los eliges tú. Siempre se pueden cambiar.
- **Ya lo superé** lo aparta sin borrarlo; **Quitar** lo borra (para cuando no fue un error tuyo); **Ver la revisión** muestra el desarrollo completo.
- Un paso que se comprobó como correcto no se puede guardar como error.
- Si corriges una lectura y el paso resulta estar bien, su entrada sale sola del banco.
- El banco se guarda en el backend y se puede **leer** sin conexión; para cambiar algo hace falta conexión.

Los tipos de error y los temas de cada materia están en `backend/app/subjects/<materia>.yaml` y se pueden editar.

### Repasar

En **Mis errores**, cada materia con errores pendientes tiene un botón **Repasar**. Eliges cuántos ejercicios (3 a 5) y la app los escribe apuntando a tus errores: más ejercicios para el error que más repites. Cuesta unos centavos, como una revisión.

- Los ejercicios aparecen en un cuaderno **Repaso** de esa materia, uno por página. El enunciado se ve en una barra arriba de la hoja; tócala para plegarla.
- Escribe el enunciado y tu desarrollo, rodéalos con el lazo y toca **Revisar**, como siempre.
- **El primer intento es el que cuenta.** Sin errores suma a la racha de ese tipo de error; con un ✕ la racha vuelve a cero. Puedes corregir y revisar otra vez para aprender, pero ya no cambia el resultado.
- **Tres seguidos sin errores** y ese tipo de error queda como superado en tu banco.
- Después de entregar, el panel muestra el resultado esperado, solo si se comprobó con matemáticas.
- **Modo examen** (casilla al empezar): no hay pista, explicación, solución ni chat hasta que entregues un desarrollo de ese ejercicio.
- En **Mis errores** verás el último repaso de cada materia y un botón para retomarlo donde lo dejaste.

### Graficar una ecuación

Rodea con el lazo una ecuación de la forma `y = f(x)` o `z = f(x, y)` (o solo la expresión) y toca **Graficar**. La app la lee y abre una tarjeta con la gráfica: una curva si depende de una variable, una **superficie 3D** si depende de dos.

- Un dedo la desplaza, dos dedos (o **＋ / －**) hacen zoom, un toque lee el valor en ese punto. **Restablecer** vuelve a la vista inicial. Hay una tabla de valores.
- Una superficie **se gira arrastrando un dedo**. Dos dedos (o **＋ / －**) cambian la región que se dibuja; **Desde arriba** la muestra como mapa. Donde la función no tiene valor, o se dispara, queda un hueco.
- Arrastra la tarjeta por su encabezado para ponerla junto a tu ecuación. **Fijar** la deja abierta mientras escribes.
- Leer la ecuación cuesta como una revisión y necesita conexión. La gráfica queda guardada en el iPad: **⋯ → Gráficas guardadas** la reabre, también sin conexión.
- Si no se puede graficar (no está despejada, tiene más de dos variables, es una integral sin resolver…), la app dice por qué y no dibuja nada.
- La gráfica se calcula con la ecuación **como se leyó**, que aparece arriba de la tarjeta. Si no es la tuya, la lectura falló.

### Buscar

En la biblioteca, **Buscar** encuentra una revisión por lo que dice: lo que se leyó de tu desarrollo, la pista, la explicación, la solución o el chat. Escribe una o varias palabras (deben aparecer todas; los acentos dan igual) y toca el resultado para abrir el cuaderno en esa página con la revisión abierta.

- Solo busca en lo que ya revisaste: la tinta sin revisar no tiene texto.
- También busca en el texto de los PDF que importaste. Eso funciona sin conexión; lo de las revisiones la necesita. No cuesta.

### Exportar una revisión a LaTeX

Al final del panel de una revisión, **Exportar a LaTeX** genera un archivo `.tex` con tu desarrollo, lo que dijo el verificador de cada paso y, si las pediste, la explicación y la solución. Funciona sin conexión. El documento dice qué se comprobó con matemáticas y qué es texto del modelo.

### Tus cuadernos en el servidor

Cuando la libreta tiene configurado el backend, cada cuaderno se sube solo al servidor, en segundo plano. No cuesta nada.

- En la biblioteca, la línea al pie de la columna dice si todos tienen copia o cuántos tienen cambios sin subir. **Respaldar ahora** los sube en el momento.
- **Si el iPad se pierde o Safari borra sus datos:** **Configuración → Servidor y respaldo → Buscar en el servidor**. Cada cuaderno vuelve con sus revisiones, marcas y chats.
- Borrar un cuaderno en el iPad no borra la copia del servidor. Para borrarla también, búscala ahí mismo y toca *Borrar*.

### Archivar un semestre

En la biblioteca, el **⋯** junto al semestre → **Archivar semestre…** Sus cuadernos se suben al servidor, se comprueba que llegaron completos y solo entonces salen del iPad para liberar espacio.

- Siguen en la biblioteca, bajo **Semestres archivados**. Al tocar uno se descarga y se abre **solo para leer** (necesita conexión la primera vez).
- **Liberar espacio** vuelve a quitar del iPad los que descargaste. **Desarchivar** los trae todos y deja escribir de nuevo.

### Sin conexión

Si tocas **Revisar** sin internet (o con el backend apagado), la selección se guarda en una cola y no se pierde. Cuando vuelva la conexión la app te avisa; para enviarlas, **⋯ → Revisiones en espera**. No se envían solas porque cada una cuesta.

### Si tarda mucho

Debajo del costo, el panel dice en qué se fue la espera: «Tardó 9 s: 7 s el modelo, 1 s comprobar, 1 s la conexión».

- Casi todo suele ser **el modelo**. Se le puede pedir que piense menos: **Configuración → Revisión con IA**, elige *Equilibrada* o *Rápida*. Responde antes y cuesta menos, pero puede leer o explicar peor; no está medido. *Cuidadosa* es como venía funcionando.
- Si lo que pesa es **la conexión**, es el túnel o el wifi.

### Si la app dice que hay un error y tú crees que no

Es el fallo más grave que puede tener. Mándame la revisión tal cual:

```powershell
py -3.12 -m uv run python -m app.case list
```

```powershell
py -3.12 -m uv run python -m app.case show a1b2c3d4
```

El segundo comando imprime qué se leyó y qué dijo el verificador de cada paso. No incluye la imagen.

### Lo que conviene saber

- Cada revisión cuesta dinero (centavos de dólar), y cada corrección y cada pista un poco más. El panel muestra el costo acumulado de la revisión y el gasto del mes. Al llegar a `MONTHLY_BUDGET_USD` el backend rechaza revisiones nuevas.
- La materia del cuaderno decide la notación y las comprobaciones. La plantilla genérica usa la materia `general`.
- Las revisiones se guardan en `backend\data\` (base de datos e imágenes) y también en el iPad: **⋯ → Revisiones guardadas** funciona sin conexión.
- Quien tenga la dirección del túnel **y** el token puede gastar tu clave. No compartas el token; si se filtra, cámbialo en `.env` y reinicia.

## Poner el backend en un servidor

Para no depender de la laptop ni del túnel: [docs/despliegue.md](docs/despliegue.md). Hay dos opciones preparadas (Fly.io, unos 4 USD al mes, y un servidor propio con Docker, 6 USD al mes); el [plan de la Fase 5](docs/plan-fase5.md) las compara.

El servidor hace un respaldo diario de todo (base de datos, imágenes y cuadernos), lo copia fuera y se puede borrar y restaurar: está probado con `deploy/prueba-restauracion.sh`.

```powershell
# Respaldo a mano, también en la laptop (queda en backend\backups\)
py -3.12 -m uv run python -m app.backup create

# Ver cuáles hay
py -3.12 -m uv run python -m app.backup list

# Dejar los datos como estaban en un respaldo (lo actual se aparta, no se borra)
py -3.12 -m uv run python -m app.backup restore backups\paso-AAAAMMDD-HHMMSS.tar.gz --force
```

## Qué falta

Todo lo del [SPEC](docs/SPEC.md) §10 está construido. Lo que falta no es código, es comprobarlo en el mundo real:

1. ~~Terminar el servidor.~~ Hecho en Fly.io (2026-11-16); terminada su prueba gratis, desde el 2026-12-26 corre en una PC propia con Windows, publicado con Tailscale ([opción D](docs/despliegue.md)). Falta volver a activar ahí la copia a R2.
2. **Probar en el iPad.** Casi todo lo de las fases 2 a 5 solo se ha probado en un navegador de escritorio: gestos, marcas sobre la hoja, la tarjeta de la gráfica con los dedos, el repaso, archivar un semestre.
3. **Probar con el modelo real.** La corrección de un paso, la pista, la explicación, la solución, el chat y los ejercicios de repaso se construyeron con un modelo simulado. La lectura de la hoja sí se ha usado con el modelo real.
4. **Medir.** El banco de pruebas (`backend/eval/cases/`) está vacío: no se sabe qué tan bien lee el modelo ni se puede ajustar un prompt (SPEC §12.4). Hacen falta unas 10 revisiones tuyas convertidas con `app.case` (ver «Llenar el banco de pruebas con tus revisiones») y una corrida de `app.eval`.
5. **Segunda etapa de las marcas** ([plan](docs/plan-fase2c-marcas.md)): construida y apagada. Se activa si la medición del punto 4 sale bien.
6. **La app nativa** ([guía](docs/app-nativa.md)): compila en GitHub, pero nunca se ha instalado en un iPad; necesita una Mac.

Qué se decidió y por qué está en [docs/decisions/](docs/decisions/), un archivo corto por decisión.
