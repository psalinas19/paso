# Plan de la Fase 6: cuentas y créditos

**Fecha:** 2026-12-26 · **Estado:** aprobado el 2026-12-26. **6a** ([ADR 0021](decisions/0021-cuentas.md)), **6b** ([ADR 0022](decisions/0022-creditos.md)), **6c** ([ADR 0023](decisions/0023-la-app-con-cuentas.md)) y **6d** ([ADR 0024](decisions/0024-privacidad-y-servidor.md)) construidas. Falta contratar y encender el servidor, terminar los textos legales y [la primera invitación](despliegue.md#un-servidor-para-estudiantes).

**Meta:** que unos 10 estudiantes usen Write, cada uno con sus cuadernos y su saldo de IA, sin ver nada de los demás y sin que el gasto se salga de control. Es una prueba por invitación y gratuita: **cobrar y la App Store son fases posteriores**.

Esto cambia el SPEC, que dice «un solo usuario» (§1 y §7) y deja fuera «cuentas o multiusuario» (§3). El SPEC ya se actualizó. La colaboración entre alumnos sigue fuera. Los precios no están en este documento porque el repositorio es público.

## Qué hay hoy

- Un solo `APP_TOKEN`: quien lo tiene ve y borra todo.
- Ninguna tabla dice de quién es cada cosa. Tampoco el índice de búsqueda ni los archivos de imágenes.
- Un solo límite de gasto mensual para todos (`MONTHLY_BUDGET_USD`).
- 26 rutas piden el token. Todas tienen que aprender a preguntar «¿esto es tuyo?».
- En el iPad hay una sola base de datos: dos personas en el mismo iPad mezclarían sus cuadernos.
- El verificador atiende una revisión a la vez. Basta para una persona; para varias hay que medirlo.

## Tu Write no cambia

El mismo código funciona de dos modos, según la configuración del servidor:

- **Personal** (el de fábrica): como hoy, con tu token, en la Beelink. Sin créditos.
- **Con cuentas:** un servidor aparte para los estudiantes, con su propia base de datos.

Tus cuadernos no se mudan ni se mezclan con los de nadie. La dirección publicada tampoco cambia (regla 10).

## Decisiones que propongo

| Tema | Propuesta | Por qué |
|---|---|---|
| Entrar | Correo y un **código de 6 dígitos**. Sin contraseñas | No hay contraseñas que guardar ni recuperar. Un enlace por correo puede abrirse en Safari y no en la app instalada; un código se teclea donde estés |
| Google o Apple | Todavía no | Agregan trámites. Si después entra Google, Apple pide ofrecer otra opción equivalente |
| Quién entra | Solo correos **invitados** | Limita el gasto y permite acompañar a cada persona |
| Edad | Declarar 18 años o más | Con menores, Anthropic pide medidas adicionales |
| Sin cuenta | Se puede escribir; la IA y la copia en el servidor piden entrar | Así funciona ya sin servidor, y Apple lo pide |
| Unidad | **Créditos** enteros, con precio fijo por acción visible antes de tocar | El costo real varía en cada llamada; el alumno necesita saberlo antes |
| Dos bolsas | Los créditos del mes se gastan primero y vencen; los comprados no vencen | Apple no permite que venza lo que se compra dentro de la app |
| Si algo falla | No se cobra | Un error nuestro no lo paga el alumno |
| Base de datos | Seguir con SQLite, en una sola máquina | Alcanza para la prueba y conserva la búsqueda y los respaldos ya probados. Se revisa antes de abrirla al público |

## Entregas

Cada una termina probada y se detiene para que la revises.

### 6a. Cuentas y separación de datos

- Tablas nuevas: usuarios, códigos de acceso y sesiones. Los códigos caducan en 10 minutos y permiten 5 intentos. Códigos y sesiones se guardan cifrados de un solo sentido (*hash*), nunca tal cual.
- Una sesión por dispositivo, que se puede cerrar a distancia.
- Cada revisión, cuaderno, imagen, error, repaso, consumo y resultado de búsqueda queda con dueño. Lo que ya existe se asigna al dueño del servidor.
- Un solo lugar del código decide si algo es tuyo. Lo ajeno responde «no existe», para no confirmar ni que está ahí.
- La caché de lecturas se separa por usuario o se apaga en este modo.

**Listo cuando:** una prueba automática recorre **todas** las rutas con dos cuentas y ninguna puede ver, cambiar ni borrar lo de la otra. Una ruta nueva que no esté en esa prueba la hace fallar.

### 6b. Créditos y control de gasto

- Un libro de movimientos: regalo, gasto, devolución y, más adelante, compra. El saldo es la suma; nunca un número que se pueda descuadrar.
- Antes de llamar al modelo se apartan los créditos. Si sale bien se cobran; si falla, regresan. Una petición repetida se cobra una vez, con el mismo identificador que hoy evita pagar doble.
- El costo real en dólares se sigue guardando por persona, para saber si el precio cubre el gasto.
- Tres frenos: el saldo, un máximo diario por persona y el límite mensual de todo el servidor, que se conserva.
- Un comando para ti: invitar, dar créditos, ver consumo y bloquear.

**Listo cuando:** dos peticiones a la vez con saldo para una sola no gastan de más, y un fallo del modelo deja el saldo igual.

### 6c. La app para una persona nueva

- Pantalla de entrada: correo, código y listo. La dirección del servidor viene puesta. La conexión manual queda en Configuración, para tu servidor personal.
- **Configuración → Mi cuenta:** saldo, movimientos, dispositivos, cerrar sesión y borrar la cuenta.
- El costo en créditos junto a cada botón que gasta. Sin saldo, un mensaje claro y nada de cobros automáticos.
- Un cuaderno de ejemplo con un ejercicio ya revisado, para ver qué hace Write sin gastar.
- Una base de datos por cuenta en el iPad. La tuya conserva su nombre y su contenido.
- Botón **«Esta revisión está mal»**: devuelve los créditos, con un tope mensual, y pregunta si puedes usar ese ejercicio para mejorar. Así la calidad se mide con casos reales de cada materia sin detener nada.

**Listo cuando:** alguien que nunca vio Write entra y hace su primera revisión sin ayuda, y cambiar de cuenta en un iPad no pierde ni mezcla trazos.

### 6d. Privacidad y servidor

- Aviso de privacidad y términos en borrador, para que los revise un profesional. Dicen qué se guarda, dónde y que las imágenes seleccionadas se envían a Anthropic.
- Permiso explícito antes de la primera revisión.
- **Borrar cuenta** elimina filas y archivos. Los respaldos conservan copias hasta que vencen, y hoy eso llega a un año: en este servidor se baja a 30 días y se dice en el aviso.
- Servidor aparte, con respaldo diario fuera de él y una restauración probada con dos cuentas.
- Prueba de carga con el modelo simulado: 10 personas revisando a la vez. Si el verificador hace fila, se ponen varios.
- Revisión de seguridad antes de la primera invitación.

**Listo cuando:** borrar una cuenta no deja nada suyo fuera de los respaldos, y las 10 revisiones simultáneas terminan sin errores.

## Lo que necesito de ti

1. **Un dominio.** Hace falta para mandar los códigos por correo y para que la dirección no dependa del hosting. No reemplaza la dirección actual.
2. **Un servicio de correo.** Propongo Resend: 3,000 correos gratis al mes y 100 al día ([su página](https://resend.com/docs/knowledge-base/what-is-resend-pricing), consultada el 2026-12-26).
3. **El servidor.** Propongo Fly.io: la configuración ya existe y ya funcionó. No usaría la Beelink: es de VICA, depende de su internet y ahí correría la información de otras personas.
4. **Una clave de Anthropic aparte**, con su propio límite de gasto.
5. **El repositorio privado** antes de la primera invitación. Ojo: la prueba de restauración de GitHub se salta en un repositorio privado, para no gastar minutos.
6. **Los textos legales**, revisados por un profesional y con tus datos (`frontend/src/account/legal/`).

Las entregas 6a, 6b y 6c se construyen y prueban sin nada de esto. Solo la 6d lo necesita. Las claves van directo en el servidor, nunca en un chat.

## Riesgos

- **Que alguien vea datos ajenos.** Es el peor fallo de esta fase. Por eso la 6a va primero y sola, con la prueba que recorre todas las rutas.
- **Un falso error a quien apenas conoce la app.** Lo cubren el botón de reporte y mantener, al inicio, solo las materias que ya existen.
- **Abuso de cuentas gratis.** La invitación lo evita durante la prueba. Antes de abrir el registro hay que volver a verlo.
- **La migración de tus datos.** Se prueba sobre una copia de tu respaldo antes de instalarla en la Beelink.

## Después de esta fase

La prueba dura de 3 a 4 semanas y responde cuatro preguntas: cuántas revisiones hace cada quien, cuánto cuestan, si regresan la segunda semana y si pagarían. Con eso se fijan los precios y siguen, en este orden: cobro en la web, y app nativa con la App Store.
