$ErrorActionPreference = "Stop"
if (-not $env:CARGO_HOME -or -not (Test-Path "$env:CARGO_HOME\bin")) {
    if (Test-Path "D:\RustTools\.cargo\bin") { $env:CARGO_HOME = "D:\RustTools\.cargo" }
    else { $env:CARGO_HOME = "$env:USERPROFILE\.cargo" }
}
if (-not $env:RUSTUP_HOME -or -not (Test-Path $env:RUSTUP_HOME)) {
    if (Test-Path "D:\RustTools\.rustup") { $env:RUSTUP_HOME = "D:\RustTools\.rustup" }
    else { $env:RUSTUP_HOME = "$env:USERPROFILE\.rustup" }
}
$cargoBin = "$env:CARGO_HOME\bin"
$mingwRoot = "$env:CARGO_HOME\llvm-mingw"
$mingwBin = (Get-ChildItem $mingwRoot -Directory -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
if ($mingwBin) { $mingwBin = Join-Path $mingwBin "bin" }
$env:PATH = "$cargoBin;$mingwBin;$env:PATH"

# Ensure local dev server traffic never goes through a system/VPN proxy
$env:NO_PROXY = "127.0.0.1,localhost,::1"
$env:no_proxy = "127.0.0.1,localhost,::1"

Set-Location $PSScriptRoot

# Clean up any orphaned Vite dev server from this project still holding port 1420
$stale = Get-NetTCPConnection -LocalPort 1420 -State Listen -ErrorAction SilentlyContinue
foreach ($conn in $stale) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $($conn.OwningProcess)" -ErrorAction SilentlyContinue
    if ($proc -and $proc.CommandLine -match "vite" -and $proc.CommandLine -match "price-changer") {
        Write-Host "Stopping orphaned Vite process (PID $($proc.ProcessId)) on port 1420..." -ForegroundColor Yellow
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 300
    }
}

npm run tauri dev
