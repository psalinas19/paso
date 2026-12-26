# Lista de espera

La página pública donde la gente pide su invitación. Está en `waitlist/`, aparte de la app: la dirección de Write no cambia y la app no guarda correos de nadie.

Tiene el reto del video («un paso está mal, tócalo»), el formulario, un aviso de privacidad propio y un botón para quitarse de la lista. Usa Cloudflare: la página es estática y los correos van a una base D1. No necesita la Beelink ni ningún otro servidor encendido.

## Publicarla

Desde `waitlist/`, en la computadora donde ya publicas la app:

```powershell
npm run deploy
```

La primera vez pregunta nombre completo, ciudad y correo de contacto: el aviso de privacidad tiene que decir quién guarda los datos, y **eso se ve en internet**. Se guarda en `waitlist/responsable.json`, que git ignora porque el repositorio es público. Para cambiarlo, borra ese archivo y publica otra vez.

La base de datos se crea sola en la primera publicación. La página queda en `https://write.paso-frontend.workers.dev`.

## Ver quién se apuntó

```powershell
npm run list
```

```powershell
npm run count
```

El segundo cuenta cuántos llegaron por cada publicación. Para que funcione, cada una lleva su enlace: `https://write.paso-frontend.workers.dev/?de=video-1`. Después de `de=` van minúsculas, números y guiones. La lista también se ve en el panel de Cloudflare, en *Storage & Databases → D1 → write-waitlist*.

## Qué promete el aviso, y dónde se cumple

| Promesa | Dónde |
| --- | --- |
| Se borra a los 12 meses | Tarea diaria, `scheduled` en `src/list.js` |
| Cualquiera se quita sin escribir a nadie | `/api/leave` |
| La dirección de internet no se guarda | Solo se usa para el límite de 8 intentos por minuto |
| No se dice quién está en la lista | La respuesta es la misma esté o no el correo |
| Sin cookies ni rastreadores | `public/_headers` bloquea todo lo que no sea de la página |

Si cambias lo que se guarda, cambia el aviso y su versión, que también va en `data-notice` del formulario. El texto lo tiene que revisar un profesional antes de pagar anuncios.

## Lo que no hace

No manda correos: no confirma la dirección ni avisa. Las invitaciones se mandan aparte cuando haya dominio y servicio de correo.
