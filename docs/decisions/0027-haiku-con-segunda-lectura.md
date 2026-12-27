# ADR 0027: Haiku lee, Sonnet confirma los errores

**Fecha:** 2026-12-27. **Estado:** construido; **no medido con letra real** ni probado contra el API.

## Contexto

Con el modelo de antes (Sonnet 5.5), una suscripción barata pierde dinero si alguien usa todas sus consultas. Haiku 5.5 cuesta 20 veces menos por token. El usuario decidió usarlo el 2026-12-27, sin esperar a la medición que pide SPEC §12.4: el banco de casos sigue vacío. El riesgo es que lea peor, y una mala lectura se ve como un error que el alumno no cometió: el peor fallo posible (regla 1).

## Decisiones

1. **`ANTHROPIC_MODEL` es `claude-haiku-5-5` de fábrica**, para leer y para todas las ayudas.
2. **Si el verificador encuentra un error en lo que leyó Haiku, `ANTHROPIC_MODEL_CONFIRM` (Sonnet 5.5) vuelve a leer la hoja antes de responder.** Se queda la segunda lectura, sea cual sea su resultado. Una hoja sin errores se lee una sola vez.
3. **La revisión nunca se pierde por esto.** Si la segunda lectura falla, o no encuentra fórmulas, se muestra la primera con el aviso de que el error no se pudo confirmar.
4. **Con cuentas, 30 al mes por persona** (`MONTHLY_CONFIRMATIONS`); pasado el límite, el mismo aviso. En un servidor personal solo manda `MONTHLY_BUDGET_USD`.
5. **Se anota aparte** (`confirm` en el registro de uso) para saber cuánto cuesta. Al alumno se le cobra una consulta, no dos.

## Consecuencias

- Una hoja con error tarda lo de dos lecturas.
- Los errores que Haiku **no ve** no se vuelven a leer: esto protege de acusar de más, no de pasar algo por alto.
- Graficar no confirma: ahí no hay veredicto, y la fórmula leída está a la vista.
- `app.compare` dice cuántas veces acusaría Haiku de más y cuántas se le pasaría un error. Volver atrás es cambiar un renglón del `.env`.
