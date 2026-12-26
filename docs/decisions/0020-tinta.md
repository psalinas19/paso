# ADR 0020 — Motor de tinta propio

**Fecha:** 2026-12-26
**Estado:** aceptado y construido. Probado en navegador de escritorio con trazos simulados; **sin probar en el iPad**.

En el iPad, escribir con mucho zoom «manchaba»: la letra chica se cerraba y presionar engordaba el trazo. Se reprodujo con trazos simulados antes de tocar nada.

## Qué pasaba

- **La librería (`perfect-freehand`) mide en unidades de página, no de pantalla.** Descarta las muestras de los últimos 3 puntos y simplifica el principio. En una letra de 6 puntos de alto eso es casi toda la letra: la «o» se volvía un círculo relleno.
- **El primer contacto llegaba sin presión** y se guardaba `0.5`: cada trazo empezaba con un punto más gordo.
- **La predicción del navegador se dibujaba siempre.** Con el lápiz frenando o quieto se pasa de largo y se corrige al cuadro siguiente: tinta que tiembla.
- **El camino se redondeaba a dos decimales con curvas encadenadas** (`T` de SVG), donde el error se acumula a lo largo del trazo.
- **Un zigzag rápido perdía puntas**: el filtro de muestras que retroceden las tomaba por errores.

## Decisiones

**El suavizado se mide en píxeles de la pantalla en el momento de escribir.** El temblor de la mano y el redondeo de coordenadas tienen tamaño en el vidrio, no en la hoja. Por eso cada trazo guarda su zoom (`scale`, opcional); los puntos siguen guardándose tal como llegan.

**Se ajusta una parábola a las muestras vecinas**, en vez de promediarlas: un promedio encoge las curvas. Ninguna muestra se mueve más de 0.75 px y las esquinas se ajustan por cada lado, así que quedan nítidas. Con coordenadas redondeadas a píxel entero, el error baja de 0.41 a 0.23–0.25 px.

**El contorno se corta en piezas donde el trazo gira más cerrado que su grosor.** Todas giran en el mismo sentido y se rellenan juntas: no puede haber huecos ni muescas (hay una prueba que lo recorre punto por punto).

**Presionar engrosa cada vez menos**, como un bolígrafo. Entre presión 0.3 y 1 el grosor crece menos de 25 %.

**La predicción solo se usa en línea recta y a velocidad sostenida** (`trusted`).

**La cuadrícula no engorda con el zoom** más allá de un píxel, solo en pantalla.

## Costo

Una hoja con 1500 trazos se pinta en 27 ms (antes 22) en esta máquina. Un trazo de 300 muestras se calcula en 0.2 ms; uno de 3000 seguidas, en 3.5 ms (antes 1.5).

## Consecuencias

- Los trazos viejos se ven con el motor nuevo sin convertir nada; sin `scale` se toma 1.3.
- Los límites de Safari siguen (ADR 0006): la tinta va algo detrás de la punta, y a 60 cuadros por segundo salvo que se apague *Prefer Page Rendering Updates near 60fps* en los ajustes de Safari. Que eso valga para la app instalada en la pantalla de inicio es [lo que reportan usuarios en iPadOS 26](https://bugs.webkit.org/show_bug.cgi?id=272226), no algo documentado por Apple.
