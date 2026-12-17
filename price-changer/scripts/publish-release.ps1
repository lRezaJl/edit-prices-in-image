<#
.SYNOPSIS
  Bumps Price Changer version across Cargo.toml, package.json, and tauri.conf.json,
  commits the bump, creates an annotated git tag vX.Y.Z, and optionally pushes it
  to trigger the unified Windows + Android GitHub Release auto-update workflow.
.EXAMPLE
  .\scripts\publish-release.ps1 -Version 2.1.0 -Notes "بهبود رابط کاربری موبایل و سیستم بروزرسانی خودکار" -Push
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$Version,
    [string]$Notes = "",
    [switch]$Push
)

$ErrorActionPreference = "Stop"
$cleanVer = $Version.Trim().TrimStart('v', 'V')
if ($cleanVer -notmatch '^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$') {
    Write-Error "Invalid SemVer version: '$Version' (expected e.g. 2.1.0)"
}

$appRoot = [System.IO.Path]::GetFullPath("$PSScriptRoot\..")
$repoRoot = [System.IO.Path]::GetFullPath("$appRoot\..")
$tag = "v$cleanVer"

# 1. Update package.json
$pkgPath = Join-Path $appRoot "package.json"
$pkg = Get-Content $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
$pkg.version = $cleanVer
$pkg | ConvertTo-Json -Depth 10 | Set-Content -Path $pkgPath -Encoding UTF8

# 2. Update src-tauri/tauri.conf.json
$tauriConfPath = Join-Path $appRoot "src-tauri\tauri.conf.json"
$tauriConf = Get-Content $tauriConfPath -Raw -Encoding UTF8 | ConvertFrom-Json
$tauriConf.version = $cleanVer
$tauriConf | ConvertTo-Json -Depth 10 | Set-Content -Path $tauriConfPath -Encoding UTF8

# 3. Update Cargo.toml workspace version
$cargoPath = Join-Path $appRoot "Cargo.toml"
$cargoRaw = Get-Content $cargoPath -Raw -Encoding UTF8
$cargoUpdated = [regex]::Replace($cargoRaw, '(?m)^version\s*=\s*"[^"]+"', "version = `"$cleanVer`"", 1)
[System.IO.File]::WriteAllText($cargoPath, $cargoUpdated, [System.Text.UTF8Encoding]::new($false))

Write-Host "Updated version to $cleanVer in package.json, tauri.conf.json, and Cargo.toml." -ForegroundColor Green

Set-Location $repoRoot
git add "price-changer/package.json" "price-changer/src-tauri/tauri.conf.json" "price-changer/Cargo.toml"
git commit -m "chore(release): bump version to $tag"

$tagMsg = if ($Notes.Trim()) { $Notes.Trim() } else { "Release $tag" }
git tag -a $tag -m $tagMsg

Write-Host "Created git tag $tag." -ForegroundColor Cyan
if ($Push) {
    git push origin HEAD
    git push origin $tag
    Write-Host "Pushed commit and tag $tag! GitHub Actions will now build Windows + Android and publish the update." -ForegroundColor Green
} else {
    Write-Host "Next step to publish to all Windows & Android users:" -ForegroundColor Yellow
    Write-Host "  git push origin HEAD && git push origin $tag"
}
