# Poner el backend en un servidor

Para dejar de depender de tu laptop y del túnel. La libreta (`paso-libreta.paso-frontend.workers.dev`) no cambia: solo cambia a dónde manda las revisiones.

> **Qué está comprobado.** La opción A (Fly.io) se siguió entera el 2026-11-16 y funciona. La subida de respaldos a R2, el 2026-12-23. La opción B no se ha seguido en un servidor real. La C se probó el 2026-12-26 en una máquina de prueba (arranca, pide el token, respalda), no todavía junto a Nextcloud.

Hay cuatro caminos. Elige uno. El paso 1 (respaldos) es igual en todos. Para dar servicio a otras personas hay un apartado propio: [Un servidor para estudiantes](#un-servidor-para-estudiantes).

## 1. Un lugar para los respaldos, fuera del servidor (Cloudflare R2)

Sin esto los respaldos quedan en el mismo disco que protegen.

1. En el panel de Cloudflare: **Storage & databases → R2 → Overview**. La primera vez hay que activarlo (puede pedir una tarjeta, aunque los primeros 10 GB son gratis).
2. **Create bucket**, con el nombre `paso-respaldos` y la ubicación automática. Déjalo privado: no actives acceso público.
3. De vuelta en **Overview**, en *API Tokens*: **Manage → Create Account API token**.
   - Permiso: **Object Read & Write**.
   - **Apply to specific buckets only** → `paso-respaldos`.
   - Sin fecha de caducidad: si caduca, los respaldos dejan de salir.
4. Copia tres cosas de la pantalla final: *Access Key ID*, *Secret Access Key* (no se vuelve a mostrar) y el *endpoint* (`https://<id-de-cuenta>.r2.cloudflarestorage.com`).

Esos tres datos y el nombre del bucket van en las variables de abajo. Son secretos: no los pegues en ningún chat.

```
BACKUP_REMOTE=r2:paso-respaldos
RCLONE_CONFIG_R2_TYPE=s3
RCLONE_CONFIG_R2_PROVIDER=Cloudflare
RCLONE_CONFIG_R2_ACCESS_KEY_ID=...
RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=...
RCLONE_CONFIG_R2_ENDPOINT=https://<id-de-cuenta>.r2.cloudflarestorage.com
RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
```

Con el servidor ya en marcha, se guardan con un solo comando (desde `backend\`; reinicia el servidor solo):

```powershell
fly secrets set BACKUP_REMOTE=r2:paso-respaldos RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true RCLONE_CONFIG_R2_ACCESS_KEY_ID=... RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=... RCLONE_CONFIG_R2_ENDPOINT=https://....r2.cloudflarestorage.com
```

Y se comprueba pidiendo un respaldo en el momento:

```powershell
fly ssh console -C "respaldo create"
```

```powershell
fly ssh console -C "respaldo list"
```

El respaldo nuevo debe aparecer en las dos listas. Si falla: `Forbidden` es que la clave está mal copiada o el token no cubre ese bucket; `NoSuchBucket`, que el nombre del bucket no coincide.

## Opción A: Fly.io

Desde `backend\` en tu Windows.

1. Instala `flyctl` (cierra y vuelve a abrir PowerShell después, para que reconozca el comando `fly`):

```powershell
powershell -Command "iwr https://fly.io/install.ps1 -useb | iex"
```

Luego entra a tu cuenta (abre el navegador):

```powershell
fly auth login
```

2. Crea la app con un nombre tuyo; será `ese-nombre.fly.dev` y tiene que ser único en todo Fly:

```powershell
fly apps create write-pakal
```

Pon ese mismo nombre en `backend\fly.toml`, en la línea `app = "..."`.

Se usa `fly apps create` y no `fly launch` a propósito: `launch` revisa el proyecto y puede reescribir `fly.toml`, que ya viene listo.

3. Crea el disco donde vivirán los datos:

```powershell
fly volumes create paso_data --size 3 --region dfw
```

4. Guarda los secretos. `APP_TOKEN` puede ser el mismo que ya usas en el iPad. Agrega aquí también las siete variables del paso 1:

```powershell
fly secrets set ANTHROPIC_API_KEY=sk-ant-... APP_TOKEN=... BACKUP_REMOTE=r2:paso-respaldos RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ACCESS_KEY_ID=... RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=... RCLONE_CONFIG_R2_ENDPOINT=https://....r2.cloudflarestorage.com RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
```

5. Despliega:

```powershell
fly deploy
```

6. Comprueba que responde (debe decir `{"ok":true}`):

```powershell
curl https://write-pakal.fly.dev/api/ping
```

El límite de gasto, el modelo y lo demás se cambian en `backend\fly.toml`, sección `[env]`, y se aplican con otro `fly deploy`.

## Opción B: un servidor propio con Docker

1. Renta el servidor más chico con 1 GB de RAM (Ubuntu) e instala Docker.
2. Consigue un nombre que apunte a su dirección IP: un subdominio gratis en DuckDNS o un dominio tuyo.
3. Abre los puertos 80 y 443.
4. En el servidor:

```bash
git clone https://github.com/psalinas19/paso.git
```

```bash
cd paso/deploy && cp ../backend/.env.example .env
```

5. Edita `deploy/.env`: pon `ANTHROPIC_API_KEY`, `APP_TOKEN`, `PASO_DOMAIN` (el nombre del paso 2) y las variables del paso 1. Deja `DATA_DIR` y `BACKUP_DIR` como vienen comentadas: el contenedor ya las trae.
6. Arranca:

```bash
docker compose up -d --build
```

7. Comprueba, desde cualquier lado:

```bash
curl https://tu-nombre.duckdns.org/api/ping
```

Para actualizar después: `git pull` y otra vez `docker compose up -d --build`.

## Opción C: una máquina tuya que ya sirve otras cosas (Nextcloud, Immich…)

Gratis, y siempre disponible si la máquina está siempre prendida. No usa los puertos 80 ni 443 y no toca lo que ya corre ahí: tiene su propia red y sus propios volúmenes.

1. En esa máquina:

```bash
git clone --branch phase-2 https://github.com/psalinas19/paso.git write
```

```bash
cd write/deploy && cp ../backend/.env.example .env && chmod 600 .env
```

2. Edita `deploy/.env`: `ANTHROPIC_API_KEY`, `APP_TOKEN` y, si usas R2, las variables del paso 1.
3. Arranca:

```bash
docker compose -f docker-compose.compartido.yml up -d --build
```

4. Comprueba ahí mismo. Debe responder `{"ok":true}`:

```bash
curl http://localhost:8787/api/ping
```

5. Ponle HTTPS con lo que esa máquina **ya use** para Nextcloud. El iPad lo exige: con `http://` no conecta.
   - **Tailscale:** `tailscale serve --bg --https=8443 http://localhost:8787`. La dirección es `https://<máquina>.<tu-red>.ts.net:8443`, y el iPad necesita la app de Tailscale conectada.
   - **Túnel de Cloudflare:** agrega al túnel otro nombre público que apunte a `http://localhost:8787`.
   - **Nginx Proxy Manager, Caddy o Traefik:** otro nombre que apunte al puerto 8787 de la máquina.

Si el túnel o el proxy corre dentro de un contenedor, su `localhost` no es el de la máquina. Pon `WRITE_BIND` en `deploy/.env` con la dirección de la máquina que ese contenedor alcanza. `WRITE_PORT` cambia el puerto si el 8787 está ocupado.

Para actualizar después: `git pull` y otra vez el paso 3. Los comandos `docker compose` del apartado 2 llevan aquí `-f docker-compose.compartido.yml`.

## Opción D: una PC con Windows, sin Docker

Gratis. Write usa unos 270 MB de memoria en reposo. Es lo que corre hoy, con Tailscale para el HTTPS.

1. Instala Python 3.12 y Tailscale, clona el repositorio (rama `phase-2`) y, desde `write\backend`:

```powershell
py -3.12 -m pip install uv
```

```powershell
py -3.12 -m uv sync --no-dev
```

2. Copia `.env.example` a `.env` y pon `ANTHROPIC_API_KEY` y `APP_TOKEN`.
3. En PowerShell **como administrador**, desde la carpeta `write`, déjalo encendido y con arranque automático:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\arranque.ps1
```

4. Publícalo solo dentro de tu red de Tailscale, y deja que Tailscale conecte sin que nadie inicie sesión:

```powershell
tailscale serve --bg --https=8443 http://localhost:8787
```

```powershell
tailscale set --unattended=true
```

5. En la página *Machines* de Tailscale, menú de esa máquina → **Disable key expiry**. Si no, a los 180 días hay que volver a iniciar sesión.

El arranque crea la tarea programada `Write`: prioridad baja, sin límite de tiempo, y vuelve a levantarse si se cae. Hace un respaldo diario en `backend\backups`, **en el mismo disco**. Lo que diga el servidor queda en `backend\data\servidor.log`. Tras cambiar el `.env` o actualizar con `git pull` y `uv sync`, repite el paso 3. Para quitarlo, el mismo comando con `-Quitar`; los datos se quedan.

`arranque.ps1` se prueba en un Windows de GitHub Actions (`.github/workflows/windows-startup.yml`), que no comprueba un reinicio de verdad.

## Un servidor para estudiantes

Es **otro** servidor: otra app en Fly, otro disco, otra clave de Anthropic y otro bucket. El tuyo no se toca. Los pasos no se han seguido en un servidor real; la restauración con dos cuentas sí se prueba en cada cambio.

Antes necesitas un dominio, una cuenta de [Resend](https://resend.com) y una tarjeta en Fly. Las claves van directo en el comando del paso 4, nunca en un chat.

1. **Correo.** En Resend agrega tu dominio y pon en él los registros que te pida. Espera a que diga *Verified* y crea una clave con permiso solo de envío.
2. **Anthropic.** En la consola crea un *workspace* aparte con su propio límite mensual, y ahí una clave. Ese límite es el que protege tu dinero aunque este servidor falle.
3. **Respaldos.** Repite el [paso 1](#1-un-lugar-para-los-respaldos-fuera-del-servidor-cloudflare-r2) con un bucket nuevo, por ejemplo `write-estudiantes`. No actives en él el bloqueo de objetos ni reglas de retención: impedirían borrar lo que alguien pidió borrar.
4. **Fly**, desde `backend\`. Elige un nombre y ponlo también en `fly.estudiantes.toml`, en `app = "..."`:

```powershell
fly apps create NOMBRE
```

```powershell
fly volumes create write_data --size 10 --region dfw -c fly.estudiantes.toml
```

```powershell
fly secrets set -c fly.estudiantes.toml ANTHROPIC_API_KEY=... SMTP_HOST=smtp.resend.com SMTP_PORT=465 SMTP_USER=resend SMTP_PASSWORD=LA_CLAVE_DE_RESEND "MAIL_FROM=Write <hola@TU-DOMINIO>" BACKUP_REMOTE=r2:write-estudiantes RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true RCLONE_CONFIG_R2_ACCESS_KEY_ID=... RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=... RCLONE_CONFIG_R2_ENDPOINT=https://....r2.cloudflarestorage.com
```

```powershell
fly deploy -c fly.estudiantes.toml
```

5. **Comprueba.** Haz un respaldo, manda un correo de prueba y pide la lista de lo que falta. Debe terminar en «Listo para invitar»:

```powershell
fly ssh console -c fly.estudiantes.toml -C "respaldo create"
```

```powershell
fly ssh console -c fly.estudiantes.toml -C "cuentas mail TU-CORREO"
```

```powershell
fly ssh console -c fly.estudiantes.toml -C "cuentas ready"
```

6. **Textos legales.** Con lo que diga el profesional, edita `frontend/src/account/legal/privacidad.md` y `terminos.md`: llena lo que está entre corchetes y quita la línea de «Borrador». Si cambia el fondo, cambia la fecha de *Versión* en los dos y en `TERMS` de `backend/app/accounts.py`.
7. **Enciende las cuentas en la app.** En `frontend/src/account/server.ts` pon la dirección en `PUBLISHED`, por ejemplo `"https://NOMBRE.fly.dev"`, y publica con `npm run deploy`. Si a los textos les falta algo, no compila y dice qué.
8. **Pon el repositorio en privado** e invita primero a otro correo tuyo. Haz el recorrido completo en el iPad antes de invitar a nadie más:

```powershell
fly ssh console -c fly.estudiantes.toml -C "cuentas invite alguien@correo.com"
```

La app no manda un correo de invitación: avísale tú, con la dirección de la app.

**Para el día a día:** `cuentas list`, `cuentas usage` (lo que cuesta cada quien), `cuentas reports`, `cuentas give`, `cuentas block`, `cuentas delete`. Si a alguien no le llega el código, `cuentas code su@correo.com` te lo dice a ti.

**Si restauras un respaldo:** lo que había queda en una carpeta `antes-de-restaurar-…` que no se borra sola. Bórrala cuando ya no la necesites: el aviso promete 30 días.

## 2. Llevar al servidor lo que ya tienes en la laptop

Tus revisiones, el banco de errores y el gasto del mes están en `backend\data\`. Para no empezar de cero:

1. En la laptop, desde `backend\`, haz un respaldo (queda en `backend\backups\`):

```powershell
py -3.12 -m uv run python -m app.backup create
```

2. Sube ese archivo `paso-AAAAMMDD-HHMMSS.tar.gz` a tu bucket de R2 desde el panel de Cloudflare. **Apunta su nombre exacto**: el servidor guarda ahí también los suyos, y hay que pedir el tuyo.
3. En el servidor, tráelo y restáuralo por su nombre. Con Fly:

```powershell
fly ssh console -C "respaldo fetch paso-AAAAMMDD-HHMMSS.tar.gz"
```

```powershell
fly ssh console -C "respaldo restore /data/backups/paso-AAAAMMDD-HHMMSS.tar.gz --force"
```

```powershell
fly apps restart write-pakal
```

Con Docker (opción B), desde `deploy/`:

```bash
docker compose stop api
```

```bash
docker compose run --rm api respaldo fetch paso-AAAAMMDD-HHMMSS.tar.gz
```

```bash
docker compose run --rm api respaldo restore /backups/paso-AAAAMMDD-HHMMSS.tar.gz --force
```

```bash
docker compose up -d
```

Esto **reemplaza** lo que haya en el servidor, así que hazlo antes de empezar a usarlo en serio.

`--force` no borra lo que había: lo aparta a una carpeta `antes-de-restaurar-...` dentro de los respaldos.

## 3. Apuntar el iPad al servidor

En la libreta: **Configuración** (el engrane) **→ Servidor y respaldo** → pon la dirección nueva (`https://write-pakal.fly.dev` o la de tu dominio) y el token → **Probar conexión**.

El mensaje de la prueba dice también cómo va el respaldo del servidor. Debe decir «con copia fuera del servidor». Si dice «SIN copia fuera del servidor», revisa las variables del paso 1.

Desde ese momento los cuadernos empiezan a subirse solos. En la biblioteca, la línea al pie de la columna dice cuándo todos tienen copia.

## Los respaldos, en corto

- **Cuándo:** una vez al día, solos. También puedes pedir uno: `respaldo create` dentro del servidor (con Fly, `fly ssh console -C "respaldo create"`).
- **Qué llevan:** la base de datos, las imágenes de las revisiones y la copia de cada cuaderno. Son `.tar.gz` normales: se abren sin esta app. Las imágenes de los PDF que importaste van aparte, una sola vez, en la carpeta `assets` junto a los respaldos (aquí y en R2): no la borres. `respaldo fetch` y `respaldo restore` la traen solos.
- **Cuánto se guarda:** todos los de 14 días, luego uno por semana durante 8 semanas, luego uno por mes durante un año. Se cambia con `BACKUP_KEEP_DAYS`, `BACKUP_KEEP_WEEKS` y `BACKUP_KEEP_MONTHS`.
- **Ver cuáles hay:** `respaldo list`.

## Si el servidor se pierde

1. Crea uno nuevo siguiendo la opción A o B, con las mismas variables del paso 1.
2. Mira cuáles hay con `respaldo list`, y trae y restaura el más nuevo con los comandos del apartado 2.
3. Arranca. La base de datos se pone al día sola.

Esto está probado con la imagen real: `deploy/prueba-restauracion.sh` crea un servidor de prueba, le guarda un cuaderno, lo respalda, borra servidor y datos, y lo recupera desde la copia externa. GitHub lo corre en cada cambio del backend.

Para probarlo tú, con Docker instalado:

```bash
docker build -t paso-backend backend
```

```bash
deploy/prueba-restauracion.sh
```

**Haz un simulacro una vez por semestre.** Un respaldo que nunca se ha restaurado es una esperanza, no un respaldo.

## Si el iPad se pierde o Safari borra sus datos

**Configuración → Servidor y respaldo → Buscar en el servidor**. Lista los cuadernos que el servidor guarda y el iPad no tiene, y **Recuperar** los trae a su semestre y materia.

Cada cuaderno vuelve con sus revisiones, sus marcas sobre la hoja y sus chats. Lo que **no** vuelve, porque solo vive en el iPad: las gráficas guardadas, las revisiones en espera y qué página era cada ejercicio de repaso.

## Cambiar el nombre bajo el icono del iPad

El icono instalado antes del cambio de nombre sigue diciendo «Paso»: iOS lo fija al instalar, y solo cambia quitando la app y volviéndola a poner. Quitarla **borra sus datos en el iPad**, así que solo tiene sentido con todo en el servidor. Si el texto no te molesta, déjalo.

1. En la biblioteca, la línea al pie de la columna debe decir «Todos tus cuadernos tienen copia en el servidor».
2. Por si acaso, exporta a JSON el cuaderno que más te importe (**⋯ → Exportar…**) y guárdalo en Archivos.
3. Quita el icono y vuelve a instalarla desde Safari.
4. Pon otra vez la dirección y el token en **Configuración → Servidor y respaldo**.
5. Ahí mismo, **Buscar en el servidor** y *Recuperar*, cuaderno por cuaderno.
