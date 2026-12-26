param(
  [Parameter(Mandatory = $true)][string]$BackendUrl,
  [Parameter(Mandatory = $true)][string]$StorageHost,
  [Parameter(Mandatory = $true)][string]$Token,
  [string]$PrinterName = ""
)
$ErrorActionPreference = "Stop"
if ($Token.Length -ne 43) { throw "The agent token must be copied exactly from QuickPrint Admin." }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Get-Command py -ErrorAction SilentlyContinue)) { throw "Install Python 3.11 or newer from python.org first." }
& py -3 -m venv "$root\.venv"
& "$root\.venv\Scripts\python.exe" -m pip install --upgrade pip
& "$root\.venv\Scripts\python.exe" -m pip install -r "$root\requirements.txt"
$state = Join-Path $env:LOCALAPPDATA "QuickPrint"
New-Item -ItemType Directory -Force $state | Out-Null
$config = @{ backend_url = $BackendUrl.TrimEnd('/'); storage_host = $StorageHost; token = $Token; state_directory = $state; printers = @{} }
if ($PrinterName) { $config.printers[$PrinterName] = @{ options = @{} } } else { $config.printers["*"] = @{ options = @{} } }
$config | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 "$root\config.json"
Write-Host "QuickPrint Windows agent configured at $root\config.json"
Write-Host "Start it with: & '$root\.venv\Scripts\python.exe' '$root\agent.py' --config '$root\config.json'"
