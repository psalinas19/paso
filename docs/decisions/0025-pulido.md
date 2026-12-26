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

**Al desplazar, el lienzo se copia sobre sí mismo** y solo se pinta la franja que entra. La vista se ajusta a píxeles enteros para no perder nitidez y, 200 ms después de quedarse quieta, se redibuja completa: el resultado es idéntico punto por punto a dibujarla entera.

**Todo lo que entra, sale** (`Leaving`): 180 ms para irse. Con «Reducir movimiento» del iPad, casi nada se mueve.

**Colores, radios, sombras y tiempos tienen nombre** al principio de `index.css`. Los colores de ✓, ✕ y ⚠ solo significan eso.

**Una sola acción principal por panel.** En la revisión es *Pista*, que ayuda sin dar la respuesta. Primero va el veredicto; *Corregir lectura* está en cada paso, sin gritar.

**Lo que no hace falta para escribir se lee después** (`part()`): un segundo y medio después de arrancar, cuando no hay nada mejor que hacer. Sigue guardado para funcionar sin conexión.

## Costo y límites

Con el procesador frenado 4 veces, la primera pintura bajó de unos 410 a unos 230 ms. **Abrir la app completa, la biblioteca y un cuaderno tarda lo mismo que antes**, y desplazar una hoja llena mejora poco en estas mediciones (cuadro del percentil 95: de 83–133 a 67–83 ms). Es un navegador sin tarjeta gráfica: lo que valga en el iPad se ve ahí.

Copiar el lienzo sobre sí mismo no se ha visto en Safari. Si al desplazar quedan restos, `canSlide` puede devolver siempre `false` y se dibuja como antes.

No hay modo oscuro (ADR 0019).
