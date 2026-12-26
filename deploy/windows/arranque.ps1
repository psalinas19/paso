# Deja Write encendido en segundo plano en una maquina con Windows (opcion D de
# docs/despliegue.md): arranca con la maquina, aunque nadie inicie sesion.
#
#   powershell -ExecutionPolicy Bypass -File deploy\windows\arranque.ps1
#   powershell -ExecutionPolicy Bypass -File deploy\windows\arranque.ps1 -Quitar
#
# Necesita una ventana de PowerShell abierta como administrador. Solo crea o
# reemplaza la tarea programada "Write"; no toca ninguna otra.
# (Sin acentos a proposito: PowerShell 5.1 los lee mal en un archivo UTF-8.)
param([int]$Port = 8787, [switch]$Quitar)
$ErrorActionPreference = "Stop"
$Name = "Write"
$Backend = (Resolve-Path (Join-Path $PSScriptRoot "..\..\backend")).Path
$Python = Join-Path $Backend ".venv\Scripts\python.exe"
$Log = Join-Path $Backend "data\servidor.log"

function Test-Listening { [bool](Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) }

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = [Security.Principal.WindowsBuiltInRole]::Administrator
if (-not (New-Object Security.Principal.WindowsPrincipal $me).IsInRole($admin)) {
    Write-Host "Abre PowerShell con clic derecho > Ejecutar como administrador, y repite el comando."
    exit 1
}

$old = Get-ScheduledTask -TaskName $Name -TaskPath "\" -ErrorAction SilentlyContinue
if ($old) {
    if ("$($old.Actions.Arguments)" -notlike "*app.api.main:app*") {
        Write-Host "Ya hay una tarea llamada '$Name' que no es de esta app. No la toco."
        exit 1
    }
    Stop-ScheduledTask -TaskName $Name -TaskPath "\"
    Unregister-ScheduledTask -TaskName $Name -TaskPath "\" -Confirm:$false
    # Stopping the task ends cmd, not the server it started: end that one by its command line.
    Get-CimInstance Win32_Process |
        Where-Object { $_.CommandLine -like "*uvicorn app.api.main:app*--port $Port*" } |
        ForEach-Object { cmd /c "taskkill /T /F /PID $($_.ProcessId) >nul 2>&1" }
    for ($i = 0; $i -lt 15 -and (Test-Listening); $i++) { Start-Sleep 1 }
}
if ($Quitar) { Write-Host "Listo: Write ya no arranca solo. Tus datos siguen en $Backend\data."; exit 0 }

if (-not (Test-Path $Python)) { Write-Host "Falta instalar: en $Backend corre 'py -3.12 -m uv sync --no-dev'."; exit 1 }
if (-not (Test-Path (Join-Path $Backend ".env"))) { Write-Host "Falta el archivo $Backend\.env con tu clave y tu token."; exit 1 }
if (Test-Listening) {
    Write-Host "El puerto $Port ya esta en uso. Si es la ventana donde prendiste Write, detenla con Ctrl + C y repite."
    exit 1
}
New-Item -ItemType Directory -Force (Split-Path $Log) | Out-Null

# cmd only so the output reaches a file; one file per start, so it cannot grow forever.
$run = '/c "set "BACKUP_ENABLED=true"&& "' + $Python + '" -m uvicorn app.api.main:app --host 127.0.0.1 --port ' + $Port + ' --no-access-log > "' + $Log + '" 2>&1"'
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument $run -WorkingDirectory $Backend
$trigger = New-ScheduledTaskTrigger -AtStartup
# S4U: runs without anyone logged in and without storing the password. Not elevated.
$principal = New-ScheduledTaskPrincipal -UserId $me.Name -LogonType S4U -RunLevel Limited
# No time limit (the default stops a task after three days); priority 7 is below normal.
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -Priority 7
Register-ScheduledTask -TaskName $Name -TaskPath "\" -Action $action -Trigger $trigger -Principal $principal `
    -Settings $settings -Description "Servidor de Write (cuadernos y revisiones)" | Out-Null
Start-ScheduledTask -TaskName $Name -TaskPath "\"

for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep 1
    try {
        if ((Invoke-RestMethod "http://127.0.0.1:$Port/api/ping" -TimeoutSec 3).ok) {
            Write-Host "Listo: Write esta encendido y arrancara solo con Windows."
            exit 0
        }
    } catch { }
}
Write-Host "La tarea quedo creada, pero Write no contesta. Lo ultimo que dijo:"
Get-Content $Log -Tail 20 -ErrorAction SilentlyContinue
exit 1
