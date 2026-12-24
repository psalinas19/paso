# ADR 0017 — Hojas importadas, celdas de Python, mapa, dos hojas y examen de los apuntes

**Fecha:** 2026-12-24
**Estado:** aceptado y construido, a petición del usuario. Probado en navegador de escritorio; **sin probar en el iPad**. El prompt `practice.notes` solo se ha probado con el modelo simulado.

## Importar apuntes

**Entran PDF e imágenes, no los archivos propios de otras apps.** `.goodnotes`, `.note`, OneNote y Samsung Notes son formatos cerrados. Las cuatro apps exportan a PDF; si alguien elige el archivo propio, el mensaje dice cómo exportarlo. La tinta vieja llega como parte de la imagen: no se edita trazo por trazo.

**Cada página se convierte en una imagen** (JPEG, unos 180 puntos por pulgada) sobre la hoja carta, y se guarda su texto. Dibujar el PDF cada vez habría metido su lector en el camino del lápiz. El texto sirve para buscar, para el mapa y para el examen. Un PDF escaneado o escrito a mano no trae texto.

## Celdas de Python

**Python corre en el iPad** (Pyodide, en un Web Worker), no en el servidor: ejecutar código que llega por la red exigiría aislarlo y no funcionaría sin conexión. En su propio hilo, un ciclo infinito no congela el lápiz; *Detener* termina el hilo y con él las variables de todas las celdas.

**El intérprete se sirve desde nuestra dirección; numpy, matplotlib y las demás se bajan del CDN de Pyodide** la primera vez que se importan, y quedan guardadas. Incluirlas todas serían cientos de megas.

**Las celdas son HTML sobre el lienzo**, en coordenadas de página, dentro de una capa que `NotebookCanvas` mueve sin pasar por React. No se escribe a lápiz encima de una celda.

**Una celda llegada de otro equipo nunca se ejecuta sola.** Solo corre con un toque.

## Mapa

**Sin modelo:** los temas salen de una lista de expresiones de las materias de la carrera, buscadas en lo que la app ya leyó, y de palabras que comparten unas pocas hojas importadas (`map/graph.ts`). Es gratis, funciona sin conexión y da siempre el mismo mapa. A cambio solo conoce las hojas revisadas o importadas con texto. Agregar un tema es agregar un renglón a `KNOWN`.

## Dos hojas y pestañas

**Cada mitad es un `CanvasView` completo** dentro de un contenedor con `contain: layout paint`, que hace que todo lo `position: fixed` quede en su mitad. En horizontal van lado a lado; en vertical, una sobre otra. La tira de pestañas solo aparece si hay algo que elegir.

## Examen de los apuntes

Reusa el modo repaso ([ADR 0012](0012-modo-repaso.md)): cambia de qué se escriben los ejercicios, no cómo se califican. Un intento no cuenta para la racha de ningún error. Lleva un identificador de petición: si la respuesta se pierde en el camino, repetir no se paga dos veces.

## Exportar

PNG (216 puntos por pulgada) y SVG, un archivo por página, desde la misma descripción de la hoja (`export/scene.ts`) que usa el PDF para las celdas. LaTeX sigue siendo por revisión ([ADR 0013](0013-busqueda-y-latex.md)).
