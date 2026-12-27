# ADR 0026: modelos de otras empresas y un examen que los compara

**Fecha:** 2026-12-27. **Estado:** construido; no se ha ejecutado contra ningún modelo real.

## Contexto

Para ofrecer Write a muchos estudiantes hace falta un modelo barato, y que resuelva bien problemas de carrera. Los puntajes publicados no se ponen de acuerdo entre sí y ninguno mide lo que hace Write. Elegir por opinión, y menos por la de un modelo sobre sí mismo, no sirve.

## Decisiones

1. **Un nombre con «/» es de otra empresa** (`openai/gpt-6-luna`) y va por OpenRouter: una cuenta y una clave (`OPENROUTER_API_KEY`) para todos. Lo demás de Write no cambia, porque ya hablaba con `LLMProvider`. Lo común a todos está en `llm/structured.py`.
2. **La respuesta se valida aquí siempre**, y `require_parameters` deja fuera a quien ignoraría el esquema. Las referencias y los límites numéricos se quitan del esquema porque algunas empresas los rechazan.
3. **Se anota lo que de verdad se cobró** (`usage.cost`). Si no viene, es un error: el límite de gasto dejaría de contar.
4. **`app.exam` califica con código.** 28 problemas de cálculo, circuitos y control, mecánica y robótica, medicina, fluidos y superficies 3D. Un número se compara con tolerancia; una fórmula pasa por el graficador de la libreta y se compara punto por punto, así que también prueba que se puede dibujar. Un problema con dos resultados vale solo si están los dos.
5. **La clave del examen se vuelve a calcular en `tests/test_exam.py`**, por otro camino. Al escribirla de memoria salieron mal varios valores: sin esa segunda cuenta habrían reprobado los modelos buenos.
6. **Con cuentas encendidas, un modelo de otra empresa no arranca.** El aviso de privacidad nombra a Anthropic y promete que nadie entrena con las hojas. Para cambiar de modelo en el servidor de estudiantes se cambia primero el aviso y `TERMS`, y se vuelve a preguntar a todos (regla 73).

## Lo que no resuelve

- El examen **no mide lectura de letra**: para eso está `app.compare`, y quien decide sigue siendo `app.eval`.
- Son 28 problemas. Una diferencia de uno o dos no dice nada; se repite con `--times 3`.
- Ningún modelo acierta siempre. Lo que protege al alumno es el verificador, y donde no puede comprobar (medicina conceptual, por ejemplo) la respuesta es del modelo y así se rotula.
