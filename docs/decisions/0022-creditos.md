# ADR 0022 — Créditos

**Fecha:** 2026-12-26
**Estado:** aceptado y construido en el backend (entrega 6b del [plan](../plan-fase6-cuentas-y-creditos.md)). Probado con el modelo simulado. **Sin pantalla todavía** (6c) y con **precios provisionales**.

En un servidor con cuentas, quien usa la IA no es quien la paga. Hace falta que cada persona tenga un saldo, que sepa cuánto cuesta cada cosa antes de tocarla y que un fallo nuestro no se le cobre. Un servidor personal no tiene créditos: nada cambia.

## El saldo es una suma

`CreditEntry` es un libro de movimientos: lo del mes, regalos, ajustes y gastos. El saldo **no se guarda**; se suma. Un número guardado aparte acabaría por no coincidir con su historia.

Cada movimiento está en una bolsa: un mes (`2026-12`) o ninguna, para lo que no vence. Los del mes se gastan primero y dejan de contar solos al cambiar el mes, sin ninguna tarea nocturna. Un gasto puede tomar de las dos, y al devolverse regresa a cada una lo suyo.

El día y el mes terminan a medianoche del centro de México, no en UTC: si no, el mes se acabaría a las seis de la tarde.

## Apartar, y luego cobrar o devolver

1. **Se aparta el precio antes de llamar al modelo.** Mirar el saldo y apartar es un solo paso, con un candado. Con saldo para una, de dos peticiones a la vez pasa una.
2. **Si sale bien**, lo apartado se vuelve gasto en la misma transacción que guarda el resultado: quedan los dos o ninguno.
3. **Si falla**, vale cero. También si el fallo es nuestro y ocurre al final.
4. **Si el servidor se cae a la mitad**, lo apartado regresa al arrancar.

Lo que ya estaba pagado (una pista ya escrita, una petición repetida) no llega a este punto y no se cobra.

**Todo pasa por una sola puerta**, `paying` en `app/api/main.py`: revisa el límite del servidor, aparta, y cobra o devuelve. Una ruta no puede registrar un gasto sin ella. El chat es la excepción, porque responde después de que la ruta terminó; hace lo mismo con sus propias manos.

**Si el alumno cierra la app a media respuesta del chat, se cobra.** El servidor termina la respuesta y la guarda (ADR 0010), así que la encuentra al volver.

## Los frenos

- **El saldo.**
- **Un máximo por día** (`DAILY_CREDITS`), para que nadie se acabe el mes en una noche sin darse cuenta.
- **Veinte fallos en un día.** Un fallo no se cobra, pero a nosotros sí puede costarnos. No cuentan las peticiones mal hechas, que no llegan al modelo.
- **El límite mensual del servidor** (`MONTHLY_BUDGET_USD`), que cuenta a todos y se conserva.

Sin créditos se responde 402 con el precio y lo que queda. Lo ya hecho se puede seguir leyendo.

## Precios

Son enteros, uno por acción, en `app/credits.py`. **Son provisionales**: salen de una estimación, no del gasto real. `python -m app.accounts usage` da el promedio y el máximo en dólares de cada acción, y con eso se fijan. Cambiarlos no toca código (`CREDIT_PRICES`), y un nombre mal escrito impide arrancar en vez de ignorarse. El valor en dinero de un crédito no está en el repositorio, que es público.

## Lo que se acepta

- El candado vale para **un solo proceso**, que es como corre hoy el servidor. Con varios, mirar y apartar tendría que ser un paso de la base de datos.
- Si el modelo responde y luego fallamos nosotros, el costo real no queda en el registro de gasto. Es así desde antes de los créditos.
- La API todavía manda el costo en dólares y el límite del servidor en cada respuesta. Hay que quitarlos para los estudiantes en la 6c, junto con la pantalla que los muestra.
