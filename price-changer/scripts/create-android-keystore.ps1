<#
.SYNOPSIS
  Creates a persistent Android release keystore for seamless in-place APK auto-updates
  and prints the Base64 value to store in GitHub Actions Secrets.
#>
param(
    [string]$OutFile = "$PSScriptRoot\..\pricechanger-release.keystore",
    [string]$Alias = "pricechanger",
    [string]$Password = ""
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command keytool -ErrorAction SilentlyContinue)) {
    Write-Error "keytool not found in PATH. Install JDK 17+ (or run inside GitHub/Android Studio terminal)."
}

if (-not $Password) {
    $sec = Read-Host "Enter a strong keystore password" -AsSecureString
    $Password = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto(
        [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    )
}
if ($Password.Length -lt 6) {
    Write-Error "Keystore password must be at least 6 characters."
}

$fullOut = [System.IO.Path]::GetFullPath($OutFile)
if (Test-Path $fullOut) {
    Write-Error "Keystore already exists at $fullOut. Refusing to overwrite!"
}

keytool -genkeypair -v `
    -keystore $fullOut `
    -alias $Alias `
    -keyalg RSA -keysize 2048 -validity 10000 `
    -storepass $Password -keypass $Password `
    -dname "CN=PriceChanger, OU=Mobile, O=ChangePrice, L=Tehran, C=IR"

$b64 = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($fullOut))
$b64Path = "$fullOut.base64.txt"
[System.IO.File]::WriteAllText($b64Path, $b64, [System.Text.UTF8Encoding]::new($false))

Write-Host ""
Write-Host "Keystore created at: $fullOut (KEEP THIS FILE SAFE & NEVER COMMIT IT!)" -ForegroundColor Green
Write-Host "Base64 saved to:     $b64Path" -ForegroundColor Cyan
Write-Host ""
Write-Host "Add these 4 Repository Secrets in GitHub -> Settings -> Secrets and variables -> Actions:" -ForegroundColor Yellow
Write-Host "  ANDROID_KEYSTORE_BASE64   = <contents of $b64Path>"
Write-Host "  ANDROID_KEYSTORE_PASSWORD = <your password>"
Write-Host "  ANDROID_KEY_ALIAS         = $Alias"
Write-Host "  ANDROID_KEY_PASSWORD      = <your password>"
