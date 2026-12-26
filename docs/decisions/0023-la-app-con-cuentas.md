# ADR 0023 — La app con cuentas

**Fecha:** 2026-12-26
**Estado:** aceptado y construido (entrega 6c del [plan](../plan-fase6-cuentas-y-creditos.md)). Probado en navegador de escritorio contra un servidor con cuentas y el modelo simulado. **Sin probar en el iPad ni con un correo real.** Apagado hasta la 6d: falta la dirección del servidor de estudiantes.

La 6a y la 6b viven en el servidor. Falta lo que ve alguien que nunca abrió Write, sin que cambie nada para quien ya lo usa con su servidor personal.

## Apagada mientras no haya servidor

`ACCOUNTS_URL` (`frontend/src/account/server.ts`) está vacía. Así la app no menciona cuentas: ni bienvenida, ni «Mi cuenta», ni precios. Se enciende al escribir ahí la dirección, en la 6d. Para probar antes, `VITE_ACCOUNTS_URL` al compilar.

Con la dirección puesta, quien ya tiene un servidor personal configurado tampoco ve la bienvenida.

## Una base de datos por cuenta

Cada cuenta tiene en el equipo su propia base de Dexie y sus propias claves de `localStorage`, con el mismo nombre por delante. No hay una base común filtrada por persona: un filtro olvidado mezclaría trazos, y con bases separadas eso no puede pasar.

- **La base `paso` no se renombra ni se mueve.** Es la de quien usa la app sin cuenta.
- **Qué base está abierta se decide una vez, al cargar.** Entrar o salir es anotar el cambio y recargar. Con la app abierta en otra pestaña, esa también se recarga. Así ningún módulo puede quedarse a medias entre dos cuentas.
- **Lo escrito antes de entrar.** Si hay tinta sin cuenta, se pregunta de quién es. «Son mías» le da esa base a la cuenta, donde está, sin copiar nada; quien después escriba sin cuenta empieza en una vacía. «No son mías» la deja aparte. Lo que tiene un servidor personal nunca se ofrece.
- **Cerrar sesión no borra** los cuadernos del equipo; dejan de verse. Por eso no es una protección frente a quien sepa abrir los datos del navegador. Borrar la cuenta sí los quita.
- **Si el servidor cierra la sesión** (180 días sin usarse, u otro equipo que la cerró), las notas siguen abiertas y se puede escribir. Se pide volver a entrar con el mismo correo.

## El primer minuto

Tras la bienvenida se abre un cuaderno **Ejemplo** con un ejercicio ya revisado: un error al quitar un paréntesis, con su pista, su explicación y su solución. No llama al modelo. Los trazos se dibujan en `library/example.ts`; la revisión está en `example.json`, que **escribe y vigila una prueba del backend** (`tests/test_example.py`) pasándola por el verificador real. Si el verificador cambia de opinión o de palabras, la prueba falla.

El ejemplo vive solo en el equipo: no se sube mientras nadie escriba en él, y no sale si la cuenta ya tenía notas. También está en Configuración → Guía rápida, para todos.

Después, una línea al pie dice el siguiente paso (escribir, encerrar, *Revisar*) y desaparece con la primera revisión.

## Precios a la vista

Cada botón que gasta lleva su costo con `<Price>`, y el precio viene del servidor, nunca escrito en la app. En la barra va debajo de la palabra, para no ensancharla. Con cuentas, el servidor ya no manda dólares.

## «Esta revisión está mal»

Devuelve lo que costó la revisión y sus ayudas, una vez por revisión y hasta `REFUND_CREDITS` por mes. No se discute si la persona tiene razón: sale más barato que perder su confianza, y el tope evita el abuso. Al llegar al tope el aviso se guarda igual, y se dice que no hubo devolución.

Aparte, y **sin marcar de fábrica**, pregunta si el ejercicio se puede usar para mejorar. `app.case` solo ve las revisiones con ese permiso; las demás no existen para el banco de pruebas. En el servidor personal todas son del dueño y todo sigue igual.

## Borrar la cuenta

Hay que escribir el correo. Se borran filas, archivos e índice de búsqueda; quedan los costos, sin nombre, porque el gasto del mes del servidor no puede bajar. **Los respaldos la conservan hasta que vencen**: el plazo de 30 días es de la 6d.

## Lo que se acepta

- Con cuenta no hay conexión manual: para usar un servidor personal en ese equipo se cierra la sesión.
- Un código sin usar impide pedir otro durante casi un minuto. La pantalla cuenta los segundos en vez de callarlo.
- La pantalla no dice si un correo tiene invitación: revelaría quién usa Write. Dice que se entra solo con invitación.
