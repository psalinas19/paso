# ADR 0025 — Pulido de la interfaz: orden, movimiento y fluidez

**Fecha:** 2026-12-26
**Estado:** aceptado y construido. Probado en navegador de escritorio (1180, 1024, 820, 744 y media pantalla) con el modelo simulado; **sin probar en el iPad**.

El usuario pidió que la app se sienta lo más cuidada, fluida y ordenada posible. Se revisó pantalla por pantalla contra la versión publicada y se midió antes y después.

## Qué estorbaba

- **La barra cambiaba de tamaño al seleccionar algo**: aparecían botones y todos se corrían de lugar. Lo que la mano ya sabe dónde está no se mueve.
- **Un panel tapaba la barra y lo que se estaba revisando.** La respuesta hablaba de un renglón que no se veía.
- **Las cosas aparecían y desaparecían de golpe.**
- **La primera hoja quedaba en parte debajo de la barra**, sin forma de escribir ahí. Y en vertical, una hoja sola se centraba: al agregarse la segunda, la hoja brincaba.
- **Desplazar redibujaba la hoja completa en cada cuadro.**
- **Preguntas del navegador** (`confirm`) con otra letra y otros botones.

## Decisiones

**La barra no cambia.** Lo que se puede hacer con una selección sale junto a ella (`SelectionBar`), se quita mientras se arrastra y nunca se sale de la pantalla ni tapa la barra (`barPlace.ts`, puro y con pruebas).

**Lo que tapa, avisa cuánto** (`SidePanel` y `setCovered`). La barra, los avisos y la hoja se acomodan en lo que queda; al cerrar, la hoja regresa a donde estaba, salvo que alguien la haya movido.

**La hoja empieza bajo la barra** (`TOP` en `view.ts`) y siempre cuelga de arriba: agregar páginas no la mueve.

**La hoja se dibuja en mosaicos, como un mapa** (`canvas/tiles.ts`). Cada mosaico se dibuja una vez, a la resolución de la pantalla; al mover la hoja solo se desplaza el conjunto, sin pintar nada. Los que están por entrar se dibujan antes, uno por cuadro y nunca mientras se escribe. Al pellizcar se estira lo que hay y se redibuja cuando los dedos se detienen. Escribir, borrar o deshacer solo toca los mosaicos donde está esa tinta.

**Todo lo que entra, sale** (`Leaving`): 180 ms para irse. Con «Reducir movimiento» del iPad, casi nada se mueve.

**Colores, radios, sombras y tiempos tienen nombre** al principio de `index.css`. Los colores de ✓, ✕ y ⚠ solo significan eso.

**Una sola acción principal por panel.** En la revisión es *Pista*, que ayuda sin dar la respuesta. Primero va el veredicto; *Corregir lectura* está en cada paso, sin gritar.

**Lo que no hace falta para escribir se lee después** (`part()`): un segundo y medio después de arrancar, cuando no hay nada mejor que hacer. Sigue guardado para funcionar sin conexión.

## Costo y límites

Con el procesador frenado 4 veces, la primera pintura bajó de unos 410 a unos 230 ms. **Abrir la app completa, la biblioteca y un cuaderno tarda lo mismo que antes**, y desplazar una hoja llena mejora poco en estas mediciones (cuadro del percentil 95: de 83–133 a 67–83 ms). Es un navegador sin tarjeta gráfica: lo que valga en el iPad se ve ahí.

**La primera versión se equivocó aquí** (2026-12-26): al desplazar, copiaba el lienzo entero sobre sí mismo y pintaba solo la franja nueva. En el navegador de escritorio salía bien; en el iPad casi no se podía mover la hoja. Con una hoja llena, esa versión movía 3.4 millones de puntos por cuadro; los mosaicos, entre 0.02 y 0.08, y el cuadro del percentil 95 al arrastrar baja de 83 a 33–50 ms con el procesador frenado 4 veces. El resultado es idéntico punto por punto a dibujarla entera. **Falta confirmarlo en el iPad.**

Los mosaicos ocupan unos 25 MB a lo ancho de la hoja y unos 90 MB al zoom máximo.

No hay modo oscuro (ADR 0019).
