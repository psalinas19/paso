# ADR 0019 — Biblioteca con columna lateral y una sola Configuración

**Fecha:** 2026-12-26
**Estado:** aceptado y construido, a petición del usuario. Probado en navegador de escritorio en tamaños de iPad; **sin probar en el iPad**.

El usuario pidió que la app se viera y se usara como una app terminada (mandó de ejemplo la configuración de Notability): los ajustes estaban repartidos en **⋯**, y la biblioteca mostraba formularios de materia y semestre todo el tiempo.

## Decisiones

**Lo que se ajusta vive en Configuración; ⋯ solo tiene acciones.** Un engrane en la barra y en la biblioteca abre la misma ventana, por secciones. Cada ajuste dice qué hace. Los cambios se aplican al momento: no hay botón de guardar. *Guía rápida* explica cada gesto; si se agrega uno, se agrega ahí.

**Un solo botón para crear: «Nuevo»** (cuaderno, materia, importar). El semestre no se crea aparte: es un campo de la materia. Así sigue habiendo orden sin tener que mantenerlo.

**La biblioteca es una columna con las materias y, al lado, sus cuadernos.** Lo poco frecuente (cambiar nombre, archivar, borrar) está en el **⋯** de cada cosa. *Recuperar del servidor* pasó a Configuración.

**«Se revisa como» se propone según el nombre de la materia** y queda a la vista para corregirlo. Solo propone cuando el nombre es claro: «Cálculo diferencial» no es Ecuaciones Diferenciales.

**El color de una materia es adorno** de este equipo: no viaja al servidor. Sin uno guardado, sale del nombre.

**El aviso naranja de respaldo espera 20 segundos.** Lo recién escrito se sube solo en unos segundos; avisar de eso cansaba y le quitaba valor al aviso cuando de verdad algo no sube.

## Lo que queda fuera

- Temas de color y modo oscuro.
- Carpetas dentro de una materia.
