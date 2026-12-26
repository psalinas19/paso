# ADR 0018 — Fotos en la hoja

**Fecha:** 2026-12-26
**Estado:** aceptado y construido, a petición del usuario. Probado en navegador de escritorio, con ratón y con toques simulados; **sin probar en el iPad**.

## Decisiones

**Una foto es una `Cell` con `picture`**, no una tabla nueva. Mezcla entre equipos, borrado, archivo, respaldo y exportación ya sabían tratar celdas. A cambio, todo lo que sea solo de Python filtra las que tienen `picture`.

**La dibuja el lienzo**, junto con la tinta y no la capa HTML de las celdas: así se escribe encima, entra en la imagen que se manda a revisar y se selecciona con el mismo lazo.

**Al frente y al fondo cuentan la tinta** (cambiado el mismo día, tras probarlo en el iPad: antes solo ordenaban fotos entre sí y parecía que no hacían nada). *Al frente* guarda el momento (`over`): la foto tapa lo escrito hasta entonces, y lo que se escribe después queda encima. Sin eso, el lápiz desaparecería detrás de la foto. Una foto nueva entra al frente, como en las demás apps; las que ya existían siguen bajo la tinta hasta que se les diga otra cosa.

**Recortar no destruye.** Se guarda qué fracción se ve. La imagen original queda entera, y duplicar una foto no la duplica.

**La selección que nace de tocar una foto es «suelta»:** vale con cualquier herramienta y el lápiz fuera de ella sigue escribiendo. Un toque de dedo solo selecciona si el lápiz lleva 1.5 s lejos: una mano que se apoya para escribir no es un toque. Un dedo mueve la foto solo si ya está seleccionada; si no, mueve la hoja.

**Borrar una foto no borra su imagen**, porque deshacer la necesita. Las imágenes que nadie usa se limpian al abrir la app (`sweepPictures`). En el servidor se quedan, como las de las hojas importadas.

**La libreta reduce cada foto a 2000 px** por el lado largo: alcanza para recortar y ampliar sin que Safari se quede sin memoria.

**Un equipo con la versión anterior** devuelve las fotos sin `picture`; la mezcla se la devuelve en vez de tomarlo como un cambio.

## Lo que queda fuera

- Recorte a mano alzada, filtros y brillo.
- Pegar desde el portapapeles o arrastrar desde otra app.
- Una revisión de una foto sin nada escrito no se recupera en otro equipo: las revisiones se ubican por sus trazos.
