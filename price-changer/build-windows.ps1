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

Set-Location $PSScriptRoot

Write-Host "[1/3] Building frontend (Vite + TypeScript)..." -ForegroundColor Cyan
npm run build

Write-Host "[2/3] Building Rust + Tauri v2 release binary (with embedded frontend)..." -ForegroundColor Cyan
cargo build --release -p price-changer --features custom-protocol

Write-Host "[3/3] Packaging portable dist-windows folder..." -ForegroundColor Cyan
$outDir = Join-Path $PSScriptRoot "dist-windows"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$exeSrc = Join-Path $PSScriptRoot "target\release\price-changer.exe"
Copy-Item $exeSrc (Join-Path $outDir "PriceChanger.exe") -Force

# Copy WebView2Loader.dll next to the executable (required for Windows GNU builds)
$loader = Get-ChildItem (Join-Path $PSScriptRoot "target\release\build") -Filter "WebView2Loader.dll" -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match "x64" } | Select-Object -First 1
if (-not $loader) {
    $loader = Get-ChildItem (Join-Path $PSScriptRoot "target\release\build") -Filter "WebView2Loader.dll" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
}
if ($loader) {
    Copy-Item $loader.FullName (Join-Path $outDir "WebView2Loader.dll") -Force
    Write-Host "Copied WebView2Loader.dll from $($loader.FullName)" -ForegroundColor Green
}

$exeSize = [math]::Round((Get-Item (Join-Path $outDir "PriceChanger.exe")).Length / 1MB, 2)
Write-Host "Build complete! Output: $outDir\PriceChanger.exe ($exeSize MB)" -ForegroundColor Green
