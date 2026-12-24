

## Dónde está cada paso

En `box` di qué parte de la imagen ocupa el paso: `x0`, `y0` es la esquina superior izquierda y `x1`, `y1` la inferior derecha, en proporciones de la imagen entre 0 y 1 (`x` hacia la derecha, `y` hacia abajo).

- Incluye **todo** lo que forma el paso (una fracción completa, los límites de una integral) y nada de los renglones vecinos. Los recuadros de dos pasos no se enciman.
- Es una ayuda para señalar el renglón en la hoja, no parte de la lectura: lee primero, ubica después. No cambies ni partas un paso para que quepa en un recuadro.
- Si no puedes ubicarlo con seguridad, `box: null`. Un recuadro sobre otro renglón hace que la app señale como error algo que está bien.
