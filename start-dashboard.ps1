# Starts the dashboard after checking the local runtime, settings, dependencies, and ODBC driver.
param()

$ErrorActionPreference = 'Stop'

# Resolves the app directory from this script so it can be moved as one folder.
$appDirectory = $PSScriptRoot
# Stores the private app settings without printing their values.
$settingsPath = Join-Path $appDirectory '.env'
# Locates the Node executable used to run the dashboard.
$nodeCommand = Get-Command 'node.exe' -ErrorAction SilentlyContinue

function Stop-WithGuidance {
    param([string]$Message)
    Write-Host $Message -ForegroundColor Yellow
    exit 1
}

function Read-EnvValue {
    param([string]$Name, [string[]]$Lines)
    foreach ($line in $Lines) {
        if ($line -match ('^\s*' + [regex]::Escape($Name) + '\s*=\s*(.*)\s*$')) {
            $value = $matches[1].Trim()
            if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
                return $value.Substring(1, $value.Length - 2)
            }
            return $value
        }
    }
    return ''
}

if (-not $nodeCommand) {
    Stop-WithGuidance 'Node.js를 찾지 못했습니다. 승인된 사내 설치 방법으로 Node.js 24를 설치한 뒤 다시 실행하세요.'
}

# Reads the installed runtime version and enforces the version range declared by package.json.
$nodeVersion = (& $nodeCommand.Source --version).Trim()
if ($nodeVersion -notmatch '^v(\d+)\.') {
    Stop-WithGuidance 'Node.js 버전을 확인하지 못했습니다.'
}
$nodeMajor = [int]$matches[1]
if ($nodeMajor -ne 24) {
    Stop-WithGuidance "현재 Node.js는 $nodeVersion 입니다. 이 프로젝트는 Node.js 24가 필요합니다."
}

if (-not (Test-Path -LiteralPath $settingsPath)) {
    Stop-WithGuidance '.env 설정 파일이 없습니다. 비밀정보가 포함된 승인된 설정 파일을 Node 폴더에 배치하세요.'
}

# Reads setting lines only for local validation and never displays their contents.
$settingsLines = Get-Content -LiteralPath $settingsPath
$serverName = Read-EnvValue 'MSSQL_SERVER' $settingsLines
$databaseName = Read-EnvValue 'MSSQL_DATABASE' $settingsLines
$trustedConnection = (Read-EnvValue 'MSSQL_TRUSTED_CONNECTION' $settingsLines).Trim().ToLowerInvariant() -eq 'true'
$username = Read-EnvValue 'MSSQL_USERNAME' $settingsLines
$password = Read-EnvValue 'MSSQL_PASSWORD' $settingsLines
$dbDriver = Read-EnvValue 'MSSQL_DRIVER' $settingsLines

if (-not $serverName -or -not $databaseName) {
    Stop-WithGuidance '.env에 DB 서버 또는 데이터베이스 설정이 없습니다. 설정값은 화면에 표시하지 않았습니다.'
}
if (-not $trustedConnection -and (-not $username -or -not $password)) {
    Stop-WithGuidance '.env의 DB 계정 설정이 부족합니다. 비밀정보는 출력하지 않았습니다.'
}

# Confirms the configured ODBC driver is registered for the current machine.
if (-not $dbDriver) { $dbDriver = 'ODBC Driver 17 for SQL Server' }
$odbcKey = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SOFTWARE\ODBC\ODBCINST.INI\ODBC Drivers')
if (-not $odbcKey -or -not ($odbcKey.GetValueNames() -contains $dbDriver)) {
    if ($odbcKey) { $odbcKey.Close() }
    Stop-WithGuidance '필요한 SQL Server ODBC 드라이버를 찾지 못했습니다. 사내 승인된 설치 경로를 통해 설치하세요.'
}
$odbcKey.Close()

# Installs locked project packages automatically when this PC has no complete dependency folder.
$dependencyDirectory = Join-Path $appDirectory 'node_modules'
if (-not (Test-Path -LiteralPath (Join-Path $dependencyDirectory 'mssql')) -or
    -not (Test-Path -LiteralPath (Join-Path $dependencyDirectory 'msnodesqlv8'))) {
    $npmCommand = Get-Command 'npm.cmd' -ErrorAction SilentlyContinue
    if (-not $npmCommand) {
        Stop-WithGuidance 'npm.cmd를 찾지 못했습니다. Node.js 설치 상태를 확인하세요.'
    }
    Write-Host '필요한 Node 패키지를 설치합니다. 네트워크 연결이 필요합니다.' -ForegroundColor Cyan
    Push-Location $appDirectory
    try {
        & $npmCommand.Source 'ci' '--no-audit' '--no-fund'
        if ($LASTEXITCODE -ne 0) {
            Stop-WithGuidance 'Node 패키지 설치에 실패했습니다. 네트워크와 npm 레지스트리 접근을 확인하세요.'
        }
    } finally {
        Pop-Location
    }
}

# Keeps the listener on this computer until an internal sharing plan is approved.
$hostName = Read-EnvValue 'DASHBOARD_HOST' $settingsLines
if (-not $hostName) { $hostName = '127.0.0.1' }
if ($hostName -notin @('127.0.0.1', 'localhost')) {
    Stop-WithGuidance '대시보드가 로컬 PC 밖으로 열리도록 설정되어 있습니다. 사내 공유 설정 승인 전에는 시작하지 않습니다.'
}

# Reads the dashboard port while keeping its value out of this launcher's status messages.
$portText = Read-EnvValue 'DASHBOARD_PORT' $settingsLines
if (-not $portText) { $portText = '8503' }
$portNumber = 0
if (-not [int]::TryParse($portText, [ref]$portNumber) -or $portNumber -lt 1 -or $portNumber -gt 65535) {
    Stop-WithGuidance '대시보드 포트 설정이 올바르지 않습니다.'
}
$dashboardUrl = "http://127.0.0.1:$portNumber"

# Opens an already-running copy only when its dashboard API identifies the expected app.
try {
    $existingConfig = Invoke-RestMethod -Uri "$dashboardUrl/api/config" -TimeoutSec 2
    if ($existingConfig.checks) {
        Start-Process $dashboardUrl
        Write-Host '자료 전송 점검 서버가 이미 실행 중이라 브라우저에서 열었습니다.' -ForegroundColor Green
        exit 0
    }
} catch {
    # An unavailable page means the launcher may start its own dashboard process.
}

# Starts Node in a visible console so the user can stop it with Ctrl+C.
$serverProcess = Start-Process -FilePath $nodeCommand.Source `
    -ArgumentList @('--env-file=.env', 'server.js') `
    -WorkingDirectory $appDirectory `
    -PassThru

# Waits for the expected dashboard API before opening the browser.
$ready = $false
for ($attempt = 0; $attempt -lt 20; $attempt++) {
    if ($serverProcess.HasExited) {
        Stop-WithGuidance '서버가 시작 직후 종료됐습니다. 서버 콘솔의 오류를 확인하세요.'
    }
    try {
        $config = Invoke-RestMethod -Uri "$dashboardUrl/api/config" -TimeoutSec 1
        if ($config.checks) { $ready = $true; break }
    } catch {
        Start-Sleep -Milliseconds 500
    }
}

if (-not $ready) {
    Stop-WithGuidance '대시보드 응답을 확인하지 못했습니다. 서버 콘솔에서 포트 충돌이나 설정 오류를 확인하세요.'
}

Start-Process $dashboardUrl
Write-Host '자료 전송 점검 화면을 브라우저에서 열었습니다. 서버 종료는 새 Node 콘솔에서 Ctrl+C를 누르세요.' -ForegroundColor Green
