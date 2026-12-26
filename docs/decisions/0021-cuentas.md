# ADR 0021 — Cuentas y datos separados

**Fecha:** 2026-12-26
**Estado:** aceptado y construido (entrega 6a del [plan](../plan-fase6-cuentas-y-creditos.md)). Probado con pruebas automáticas y con un servidor local. **Sin pantalla de entrada todavía** (6c) y **sin probar con un servicio de correo real**.

Write era de una sola persona: un token y ninguna tabla que dijera de quién es cada cosa. Para ofrecerlo a estudiantes, cada quien debe ver solo lo suyo.

## Dos modos, un solo código

`ACCOUNTS_ENABLED=false` (de fábrica) es el servidor personal de siempre, con `APP_TOKEN`. Con `true` se entra con cuenta y `APP_TOKEN` no abre nada: una llave maestra sería la forma más fácil de perderlo todo. Lo escrito antes de las cuentas pertenece al dueño (`owner`) y sus archivos no se mueven.

## Quién ve qué

**La sesión de base de datos pertenece a una persona** (`OwnedSession`, en `app/ownership.py`). Añade «y es tuyo» a cada consulta y firma cada fila nueva. Se descartó filtrar ruta por ruta: son 26, y basta olvidar una. Así, una ruta que olvide al dueño no muestra nada ajeno.

Quedan fuera del ORM dos cosas, que reciben al dueño a mano:

- **El índice de búsqueda** es SQL directo. Sin el filtro no habría fuga, porque la revisión se vuelve a pedir por la sesión, pero los resultados ajenos desplazarían a los propios.
- **Los archivos** van en una carpeta por persona dentro de `images`, `notebooks` y `assets`. Los respaldos los incluyen sin cambios de formato.

**Lo ajeno responde 404**, no 403: ni siquiera se confirma que existe. Los ids los crea la app, así que antes de gastar o escribir se comprueba que no sean de otro (`taken`).

**La caché de lecturas se apaga** con cuentas: se busca por imagen, no por persona.

La prueba `test_no_route_reaches_what_belongs_to_another_account` recorre **todas** las rutas con dos cuentas y compara filas y archivos antes y después. Una ruta nueva que no esté en su tabla la hace fallar. Se comprobó quitando cada protección por separado: las pruebas lo detectan siempre.

## Cómo se entra

Un código de 6 dígitos por correo, sin contraseña. Un enlace puede abrirse en Safari y no en la app instalada; un código se teclea donde estés.

- Seis dígitos son pocos, así que lo que protege es lo poco que se puede intentar: 10 minutos, 5 intentos, 5 códigos por hora y 10 al día. El intento se cuenta **antes** de comparar, para que muchos a la vez no compartan uno.
- Códigos y sesiones se guardan como *hash*.
- Pedir un código responde lo mismo, y tarda lo mismo, exista o no la cuenta: todo ocurre después de responder.
- Una sesión por dispositivo. Se cierra desde otro dispositivo, y sola tras 180 días sin uso.
- El correo sale por SMTP, que cualquier servicio ofrece. Nunca sin cifrar.

`python -m app.accounts` invita, lista, bloquea y cierra sesiones. También da un código en pantalla, por si el correo no llega.

## Lo que se acepta

- Alguien que sepa tu correo puede agotar tus 10 códigos del día y no dejarte entrar en un dispositivo nuevo. Los que ya tienen sesión siguen funcionando, y el comando da un código sin límite.
- Quien administra el servidor puede leer los apuntes. El aviso de privacidad tiene que decirlo (6d).
- El gasto sigue teniendo un solo límite para todo el servidor. El saldo por persona es la entrega 6b.
