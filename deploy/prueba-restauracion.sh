#!/usr/bin/env bash
# Proves the promise of phase 5 with the real image: the server can be deleted
# and brought back from the copy kept outside it.
#
#   docker build -t paso-backend backend
#   deploy/prueba-restauracion.sh
#
# It uses throwaway containers and volumes with their own names; nothing of a
# real install is touched. A folder stands in for the external storage.
set -euo pipefail

IMAGE="${1:-paso-backend}"
PORT=18000
TOKEN=prueba
NOTEBOOK=0b8f6c1e-2a47-4c5d-9e3f-1a2b3c4d5e6f
OFFSITE="$(mktemp -d)"
chmod 777 "$OFFSITE"

cleanup() {
  docker rm -f paso-prueba >/dev/null 2>&1 || true
  docker volume rm -f paso-prueba-data paso-prueba-backups >/dev/null 2>&1 || true
  rm -rf "$OFFSITE" 2>/dev/null || true
}
trap cleanup EXIT
cleanup; mkdir -p "$OFFSITE"; chmod 777 "$OFFSITE"

run=(-e APP_TOKEN=$TOKEN -e ANTHROPIC_API_KEY=unused -e BACKUP_REMOTE=/offsite
     -v paso-prueba-data:/data -v paso-prueba-backups:/backups -v "$OFFSITE":/offsite)
api() { curl -fsS -H "Authorization: Bearer $TOKEN" "$@"; }
start() {
  docker run -d --name paso-prueba -p $PORT:8000 "${run[@]}" "$IMAGE" >/dev/null
  for _ in $(seq 1 60); do
    curl -fsS "http://localhost:$PORT/api/ping" >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "El API no arrancó:"; docker logs paso-prueba | tail -20; exit 1
}

echo "1. Arranca un servidor nuevo y guarda un cuaderno en él"
start
api -X PUT "http://localhost:$PORT/api/notebooks/$NOTEBOOK?semester=2026-2" \
  -H "Content-Type: application/json" \
  -d '{"format":"paso-notebook","format_version":1,"subject":{"name":"Ecuaciones Diferenciales"},
       "notebook":{"id":"'$NOTEBOOK'","title":"Tarea 3"},
       "pages":[{"page":{"id":"p1","background":"grid"},"strokes":[{"id":"s1","points":[[1,2,0.5]]}]}]}' >/dev/null

# Una página importada: su imagen se respalda aparte de los archivos diarios.
PICTURE=7c9e6679-7425-40de-944b-e07fc1f90ae7
PNG=iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==
base64 -d <<<"$PNG" | api -X POST "http://localhost:$PORT/api/assets/$PICTURE" -F "image=@-;filename=p.png" >/dev/null

echo "2. Hace el respaldo y lo copia fuera del servidor"
docker exec paso-prueba python -m app.backup create
ls "$OFFSITE"/paso-*.tar.gz "$OFFSITE/assets/$PICTURE.png" >/dev/null
api "http://localhost:$PORT/api/backup/status" | grep -q '"offsite":true'

echo "3. Borra el servidor: contenedor, datos y respaldos locales"
docker rm -f paso-prueba >/dev/null
docker volume rm paso-prueba-data paso-prueba-backups >/dev/null

echo "4. En un servidor vacío, trae el respaldo de fuera y lo restaura"
docker run --rm "${run[@]}" "$IMAGE" sh -c \
  'python -m app.backup fetch && python -m app.backup restore /backups/paso-*.tar.gz'

echo "5. Arranca y comprueba que el cuaderno está de vuelta"
start
api "http://localhost:$PORT/api/notebooks" | grep -q '"title":"Tarea 3"'
api "http://localhost:$PORT/api/notebooks/$NOTEBOOK" | grep -q '"paso-notebook"'
api "http://localhost:$PORT/api/notebooks" | grep -q '"semester_name":"2026-2"'
api "http://localhost:$PORT/api/assets/$PICTURE" | cmp - <(base64 -d <<<"$PNG")

echo "6. Restaura otra vez, ahora desde una consola de root (así entra 'fly ssh console')"
docker exec -u root -w / paso-prueba sh -c \
  'respaldo create && respaldo restore "$(ls -t /backups/paso-*.tar.gz | head -1)" --force'
docker restart paso-prueba >/dev/null
for _ in $(seq 1 60); do curl -fsS "http://localhost:$PORT/api/ping" >/dev/null 2>&1 && break; sleep 1; done
# El API no es root: tiene que poder escribir en lo que root dejó, y seguir respaldando.
api -X PUT "http://localhost:$PORT/api/notebooks/$NOTEBOOK?semester=2027-1" \
  -H "Content-Type: application/json" \
  -d '{"format":"paso-notebook","format_version":1,"notebook":{"id":"'$NOTEBOOK'","title":"Tarea 4"},"pages":[]}' >/dev/null
docker exec paso-prueba respaldo create

echo "7. Lo mismo con cuentas: dos personas, y una se va"
docker rm -f paso-prueba >/dev/null
docker volume rm paso-prueba-data paso-prueba-backups >/dev/null
rm -rf "${OFFSITE:?}"/* 2>/dev/null || docker run --rm -u root -v "$OFFSITE":/offsite "$IMAGE" sh -c 'rm -rf /offsite/*'
run+=(-e ACCOUNTS_ENABLED=true -e BACKUP_KEEP_DAYS=28 -e BACKUP_KEEP_WEEKS=0 -e BACKUP_KEEP_MONTHS=0)
URL="http://localhost:$PORT/api"
enter() { # correo -> imprime el token de su sesión. Como root, igual que la consola de Fly.
  docker exec -u root -w / paso-prueba cuentas invite "$1" >/dev/null
  local code
  code="$(docker exec -u root -w / paso-prueba cuentas code "$1" | grep -oE '[0-9]{6}' | head -1)"
  curl -fsS -X POST "$URL/auth/session" -H "Content-Type: application/json" \
    -d "{\"email\":\"$1\",\"code\":\"$code\"}" | sed -E 's/.*"token":"([0-9a-f]+)".*/\1/'
}
as() { local token="$1"; shift; curl -fsS -H "Authorization: Bearer $token" "$@"; }
keep() { # token, id del cuaderno, título
  as "$1" -X PUT "$URL/notebooks/$2" -H "Content-Type: application/json" \
    -d '{"format":"paso-notebook","format_version":1,"notebook":{"id":"'"$2"'","title":"'"$3"'"},"pages":[]}' >/dev/null
}
start
ANA="$(enter ana@example.com)"; BETO="$(enter beto@example.com)"
THEIRS=1b8f6c1e-2a47-4c5d-9e3f-1a2b3c4d5e6f
keep "$ANA" $NOTEBOOK "De Ana"
keep "$BETO" $THEIRS "De Beto"
base64 -d <<<"$PNG" | as "$ANA" -X POST "$URL/assets/$PICTURE" -F "image=@-;filename=p.png" >/dev/null
docker exec paso-prueba respaldo create >/dev/null
WITH_BOTH="$(basename "$(ls -t "$OFFSITE"/paso-*.tar.gz | head -1)")"

says() { local what="$1"; shift; "$@" | grep -q -- "$what"; }
# Con "! orden" un fallo no detendría el script: esto sí.
never() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then echo "MAL: $what"; exit 1; fi; }

lose_and_restore() {
  docker rm -f paso-prueba >/dev/null
  docker volume rm paso-prueba-data paso-prueba-backups >/dev/null
  docker run --rm "${run[@]}" "$IMAGE" sh -c "respaldo fetch $WITH_BOTH && respaldo restore /backups/$WITH_BOTH"
  start
}

echo "8. Se pierde el servidor: cada quien recupera lo suyo y nada del otro"
lose_and_restore
as "$ANA" "$URL/notebooks" | grep -q "De Ana"
as "$BETO" "$URL/notebooks" | grep -q "De Beto"
never "Ana ve lo de Beto" says "De Beto" as "$ANA" "$URL/notebooks"
never "Beto ve lo de Ana" says "De Ana" as "$BETO" "$URL/notebooks"
as "$ANA" "$URL/assets/$PICTURE" | cmp - <(base64 -d <<<"$PNG")
never "Beto abre la imagen de Ana" as "$BETO" "$URL/assets/$PICTURE"

echo "9. Ana borra su cuenta, y un respaldo de antes no la trae de vuelta"
as "$ANA" -X POST "$URL/account/delete" -H "Content-Type: application/json" -d '{"email":"ana@example.com"}' >/dev/null
sleep 1 # los respaldos se nombran por segundo
docker exec paso-prueba respaldo create >/dev/null
lose_and_restore
never "la cuenta de Ana volvió" says ana@ docker exec paso-prueba cuentas list
docker exec paso-prueba cuentas list | grep -q beto@
never "la sesión de Ana sirve" as "$ANA" "$URL/notebooks"
as "$BETO" "$URL/notebooks" | grep -q "De Beto"
never "quedaron archivos de Ana" says "$NOTEBOOK" docker exec paso-prueba find /data/notebooks /data/assets

echo
echo "BIEN: el servidor se borró y volvió desde el respaldo externo, y sigue funcionando."
