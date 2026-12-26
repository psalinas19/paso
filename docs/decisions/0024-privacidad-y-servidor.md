# ADR 0024 — Privacidad y servidor de estudiantes

**Fecha:** 2026-12-26
**Estado:** aceptado y construido (entrega 6d del [plan](../plan-fase6-cuentas-y-creditos.md)). Probado con el modelo simulado y en navegador de escritorio. **El servidor no está contratado, ningún correo real se ha enviado y los textos legales son un borrador** que debe revisar un profesional.

## Permiso antes de la primera revisión

El servidor decide, no la app. `paying` es el único camino al modelo (ADR 0022), y con cuentas empieza por preguntar si la persona aceptó los términos vigentes. Si no, responde 428 sin gastar ni mandar nada. La app convierte ese 428 en una pregunta y, con un sí, repite la misma petición. Una ruta nueva queda cubierta sola.

- Se guarda qué versión aceptó y cuándo (`user.agreed_to`, `agreed_at`). Cambiar la versión (`TERMS` en `app/accounts.py`) vuelve a preguntar a todos.
- Escribir y guardar notas no pide permiso para la IA. El aviso está a la vista desde la pantalla de entrada.
- Se declara tener 18 años o más. Una app para menores exige otras protecciones.

Los textos son `frontend/src/account/legal/*.md`, un solo lugar para la app y para quien los revise. Una prueba compara sus plazos con los del código. **La app no compila para publicarse con cuentas mientras digan «Borrador» o tengan un dato entre corchetes.**

## Borrar, también de los respaldos

Los archivos diarios vencen solos. Dos cosas no:

1. **Las imágenes** se respaldan una sola vez, aparte (ADR 0017), y nunca se quitaban.
2. **Un respaldo viejo** restaurado devolvía a quien borró su cuenta.

`erased.jsonl`, junto a los respaldos y en la copia externa, anota lo borrado a propósito: el identificador al azar de la cuenta o los nombres de las imágenes, y la fecha. Nunca un correo. Con eso:

- Las imágenes se quitan de los respaldos cuando ya ningún archivo puede necesitarlas, y solo las anotadas. Nunca por comparación con este disco (regla 42).
- Al arrancar, el servidor vuelve a borrar las cuentas anotadas que un respaldo haya traído.
- La anotación se quita cuando venció todo lo que podía contenerla, y solo si el almacenamiento externo respondió.

El servidor de estudiantes guarda 28 días de respaldos y nada más. El aviso promete 30: queda margen para la limpieza, que es diaria. En el servidor personal no cambia la retención.

`respaldo restore --force` aparta lo que había en una carpeta `antes-de-restaurar-…`, y esa **no** vence sola: hay que borrarla a mano.

## Varios verificadores

Prueba de carga con 10 personas a la vez, un ejercicio de cada diez imposible de comprobar en tiempo, y el modelo simulado (`python -m tests.load`). Segundos que se suman a los del modelo:

| Verificadores | Mitad de las revisiones | La peor |
|---|---|---|
| 1 | 7.4 | 14.5 |
| 2 | 0.6 | 14.0 |
| 3 | 0.6 | 14.2 |
| 2, con un solo procesador | 0.7 | 11.8 |

La peor es siempre el ejercicio imposible, que agota sus 10 segundos. Con dos ya no hace esperar a los demás; el tercero no aporta. `VERIFY_WORKERS` vale 1 de fábrica y 2 en el servidor de estudiantes. El servidor ocupa unos 310 MB en reposo y llegó a 406 MB.

SQLite no fue el cuello de botella: guardar tomó centésimas. Solo se alargó a 30 segundos la espera entre escrituras.

### Lo que la prueba encontró

En Linux, un verificador que agotaba su tiempo **no terminaba nunca**. Nacía como copia del servidor web y heredaba su forma de contestar a la señal de terminar, que es ignorarla. Cada uno seguía calculando, hasta casi 2 GB. En Windows no ocurre. Ahora nacen limpios, se matan de verdad y tienen un tope de 384 MB. El tope no cambió ningún veredicto de los desarrollos de prueba.

## Revisión de seguridad

| Hallazgo | Qué se hizo |
|---|---|
| Verificadores que no terminan (arriba) | Corregido |
| Pillow 12.3, que abre las imágenes de los usuarios, con 43 avisos de seguridad | Actualizado a 13.0 |
| El cuerpo de una petición se leía entero antes de saber de quién era | Más de 64 KB exigen una sesión válida; más de 66 MB no entran |
| Una imagen de pocos KB puede ocupar gigabytes al abrirse | Tope de 50 megapíxeles, revisado antes de abrirla |
| Una cuenta podía llenar el disco | `STORAGE_MB` por cuenta |
| Sin freno por red a quien prueba códigos con muchos correos | 60 códigos y 200 entradas por hora y por dirección, además de los límites de cada cuenta |
| El registro de accesos guardaba lo que cada quien busca | Apagado en el servidor de estudiantes |
| La página no traía cabeceras de seguridad | `frontend/public/_headers`: solo corre código propio y nadie puede meter la app en su página |

Lo que ya estaba bien: nadie llega a lo de otro (la prueba que recorre todas las rutas), los códigos y sesiones se guardan como huella, el HTML del modelo nunca se inserta, y en el historial del repositorio no hay claves.

**Lo que queda.** Los límites por dirección viven en memoria: reiniciar los borra. Quien sepa un correo invitado puede agotar sus 10 códigos del día, y esa persona no podría entrar en un equipo nuevo hasta el siguiente; `cuentas code` lo resuelve. No es una auditoría externa.

## El servidor

`backend/fly.estudiantes.toml`: otra app, otro disco, otra clave y otro almacén que los del dueño. `cuentas ready` revisa la configuración y dice qué falta antes de invitar; `cuentas mail` prueba el correo.

`deploy/prueba-restauracion.sh` ensaya con la imagen real la pérdida del servidor con dos cuentas: cada quien recupera lo suyo, y quien borró su cuenta no vuelve.
