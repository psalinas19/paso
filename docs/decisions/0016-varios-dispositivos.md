# ADR 0016 — Los cuadernos en todos los dispositivos

**Fecha:** 2026-12-24
**Estado:** aceptado y construido. Probado con dos navegadores a la vez contra el backend real y el modelo simulado; **sin probar con un iPad y una computadora de verdad**.

## Contexto

El usuario pidió el 2026-12-24 escribir en un equipo y verlo en los demás. Sustituye al «un solo dispositivo» del SPEC (§3 y §5) y a «solo subida, sin mezclar» del [ADR 0015](0015-despliegue-y-respaldos.md).

## Decisiones

**Cada cuaderno lleva un número de revisión** que el servidor aumenta en cada subida. La libreta manda de qué revisión partió; si el servidor ya va en otra, responde 409 y la libreta mezcla antes de subir. Nadie pisa a nadie por llegar tarde.

**La mezcla es de tres vías, en la libreta, por trazo** (`backup/merge.ts`, funciones puras). Se compara lo de aquí, lo del servidor y la **base** (tabla `bases`: en qué quedaron la última vez). Así se distingue «lo escribieron allá» de «lo borré aquí». En la duda, la tinta se queda: un trazo borrado que vuelve estorba, uno perdido no se recupera.

**El motor pregunta cada 2.5 s con la app en pantalla** (`backup/engine.ts`): sube lo que cambió, lista lo que hay y trae lo nuevo. Tras cinco minutos sin actividad pregunta cada 20 s, y con errores espera cada vez más. Se descartó una conexión permanente (WebSocket): iOS la corta al mandar la app al fondo y habría que tener las dos cosas. En la prueba un trazo tardó de 3 a 7 segundos en aparecer en el otro equipo.

**Lo que llega se pinta sin reconstruir la hoja** (`backup/live.ts`). Si el lápiz está escribiendo, espera a que se levante. Es el mismo canal que mantiene iguales dos vistas del mismo cuaderno.

**Un cuaderno de otro equipo aparece sin descargarse**, como «En el servidor»; sus páginas bajan al abrirlo.

**La primera vez, un equipo que ya respaldaba no recibe lo que le falta:** o lo borró, o nunca lo tuvo. Eso sigue en *Recuperar del servidor*. Un equipo nuevo sí los lista todos.

**Las imágenes van aparte** (`/api/assets`): pesan y nunca cambian, así que se suben una vez, no con cada trazo. En los respaldos se guardan una sola vez junto a los archivos diarios (`backups/assets`), no dentro de cada uno: con más de 30 archivos retenidos habrían llenado el disco del servidor.

## Consecuencias y límites

- **Borrar un cuaderno en un equipo no lo borra en los demás ni en el servidor.** Es la misma regla de siempre: los datos son el activo.
- **Viaja el nombre del cuaderno; el de la materia y el del semestre no.** Renómbralos en cada equipo.
- Un semestre archivado es de solo lectura y no se mezcla.
- Si el servidor se restaura desde un respaldo viejo, su revisión es menor que la acordada: se trata como un cambio y se unen las dos versiones. Puede volver algo borrado; no se pierde nada.
- Las revisiones hechas en otro equipo llegan al abrir el cuaderno, no al instante.
- El token de la app da acceso a todo. Quien lo tenga puede leer y escribir los cuadernos.
