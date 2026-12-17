#!/usr/bin/env python3
"""
Patch Tauri v2's generated Android project (src-tauri/gen/android/) with:
- JitPack repository + tesseract4android:4.9.0 + androidx.exifinterface
- CAMERA permission, FileProvider, RTL support, Persian app label
- Custom MainActivity.kt (Camera, Gallery, offline Persian+English OCR, Save & Share)
- Bundled tessdata/fas.traineddata + eng.traineddata assets
"""

from pathlib import Path
import json
import re
import shutil
import sys

ROOT = Path(__file__).resolve().parent.parent
OVERLAY = Path(__file__).resolve().parent
ANDROID_DIR = ROOT / "src-tauri" / "gen" / "android"
APP_DIR = ANDROID_DIR / "app"


def ensure_exists(path: Path) -> None:
    if not path.exists():
        raise FileNotFoundError(f"Expected generated path missing: {path}")


def patch_repositories() -> None:
    """Ensure https://jitpack.io is configured for tesseract4android."""
    jitpack_kts = 'maven { url = uri("https://jitpack.io") }'
    jitpack_groovy = 'maven { url "https://jitpack.io" }'

    patched = False
    for name in ("settings.gradle.kts", "settings.gradle", "build.gradle.kts", "build.gradle"):
        f = ANDROID_DIR / name
        if not f.exists():
            continue
        text = f.read_text(encoding="utf-8")
        if "jitpack.io" in text:
            patched = True
            continue
        line = jitpack_kts if name.endswith(".kts") else jitpack_groovy
        if "mavenCentral()" in text:
            text = text.replace("mavenCentral()", f"mavenCentral()\n        {line}")
            f.write_text(text, encoding="utf-8")
            print(f"[patch] Added JitPack repo to {f.relative_to(ROOT)}")
            patched = True

    if not patched:
        # Fallback: append allprojects block to root build.gradle.kts
        bg = ANDROID_DIR / "build.gradle.kts"
        if bg.exists():
            text = bg.read_text(encoding="utf-8")
            text += f"\nallprojects {{\n    repositories {{\n        {jitpack_kts}\n    }}\n}}\n"
            bg.write_text(text, encoding="utf-8")
            print(f"[patch] Appended allprojects JitPack repo to {bg.relative_to(ROOT)}")


def patch_app_gradle() -> None:
    """Add tesseract4android and exifinterface dependencies to app/build.gradle.kts."""
    gradle_file = APP_DIR / "build.gradle.kts"
    ensure_exists(gradle_file)
    text = gradle_file.read_text(encoding="utf-8")

    deps = [
        'implementation("cz.adaptech.tesseract4android:tesseract4android:4.9.0")',
        'implementation("androidx.exifinterface:exifinterface:1.3.7")',
    ]
    missing = [d for d in deps if d not in text]
    if missing:
        block = "\n    ".join(missing)
        m = re.search(r"dependencies\s*\{", text)
        if not m:
            raise RuntimeError(f"Could not find dependencies block in {gradle_file}")
        idx = m.end()
        text = text[:idx] + f"\n    {block}" + text[idx:]
        gradle_file.write_text(text, encoding="utf-8")
        print(f"[patch] Added Android OCR & EXIF dependencies to {gradle_file.relative_to(ROOT)}")


def patch_manifest() -> None:
    """Add CAMERA permission, RTL flag, and FileProvider to AndroidManifest.xml."""
    manifest = APP_DIR / "src" / "main" / "AndroidManifest.xml"
    ensure_exists(manifest)
    text = manifest.read_text(encoding="utf-8")

    if "android.permission.CAMERA" not in text:
        cam_block = (
            '    <uses-feature android:name="android.hardware.camera" android:required="false" />\n'
            '    <uses-permission android:name="android.permission.CAMERA" />\n'
        )
        text = text.replace("<application", cam_block + "    <application", 1)

    if "android.permission.INTERNET" not in text:
        text = text.replace(
            "<application",
            '    <uses-permission android:name="android.permission.INTERNET" />\n    <application',
            1,
        )

    if "android.permission.REQUEST_INSTALL_PACKAGES" not in text:
        text = text.replace(
            "<application",
            '    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />\n    <application',
            1,
        )

    if 'android:supportsRtl=' not in text:
        text = text.replace("<application", '<application\n        android:supportsRtl="true"', 1)

    if "androidx.core.content.FileProvider" not in text:
        provider_block = """
        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>
    </application>"""
        text = text.replace("</application>", provider_block, 1)

    manifest.write_text(text, encoding="utf-8")
    print(f"[patch] Updated {manifest.relative_to(ROOT)}")


def copy_resources_and_kotlin() -> None:
    # 1. FileProvider XML
    xml_dir = APP_DIR / "src" / "main" / "res" / "xml"
    xml_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(OVERLAY / "file_paths.xml", xml_dir / "file_paths.xml")
    print("[patch] Installed res/xml/file_paths.xml")

    # 2. Persian + English Tesseract traineddata assets
    tess_src = OVERLAY / "ocr-models"
    tess_dst = APP_DIR / "src" / "main" / "assets" / "tessdata"
    tess_dst.mkdir(parents=True, exist_ok=True)
    copied = 0
    for td in tess_src.glob("*.traineddata"):
        shutil.copy2(td, tess_dst / td.name)
        copied += 1
        print(f"[patch] Bundled OCR asset: assets/tessdata/{td.name} ({td.stat().st_size // 1024} KB)")
    if copied == 0:
        raise RuntimeError(f"No .traineddata files found in {tess_src}")

    # 3. MainActivity.kt (preserve exact generated package name)
    java_root = APP_DIR / "src" / "main" / "java"
    found = list(java_root.rglob("MainActivity.kt"))
    if not found:
        raise FileNotFoundError(f"Could not find generated MainActivity.kt under {java_root}")
    target_kt = found[0]
    orig_text = target_kt.read_text(encoding="utf-8")
    pkg_match = re.search(r"^\s*package\s+([\w.]+)", orig_text, re.MULTILINE)
    pkg = pkg_match.group(1) if pkg_match else "com.changeprice.app"

    new_kt = (OVERLAY / "MainActivity.kt").read_text(encoding="utf-8")
    new_kt = re.sub(r"^package\s+[\w.]+", f"package {pkg}", new_kt, count=1, flags=re.MULTILINE)
    target_kt.write_text(new_kt, encoding="utf-8")
    print(f"[patch] Replaced {target_kt.relative_to(ROOT)} (package {pkg})")


def sync_android_version() -> None:
    """Ensure app/tauri.properties versionName & strictly-increasing versionCode match tauri.conf.json."""
    conf_path = ROOT / "src-tauri" / "tauri.conf.json"
    if not conf_path.exists():
        return
    conf = json.loads(conf_path.read_text(encoding="utf-8"))
    version = str(conf.get("version", "2.0.0")).strip().lstrip("vV")
    core = version.split("-", 1)[0].split("+", 1)[0]
    parts = [int(p) for p in core.split(".") if p.isdigit()]
    major = parts[0] if len(parts) > 0 else 2
    minor = parts[1] if len(parts) > 1 else 0
    patch = parts[2] if len(parts) > 2 else 0
    version_code = major * 1_000_000 + minor * 1_000 + patch

    props_path = APP_DIR / "tauri.properties"
    if props_path.exists():
        lines = props_path.read_text(encoding="utf-8").splitlines()
        out_lines = []
        seen_name = False
        seen_code = False
        for line in lines:
            if line.startswith("tauri.android.versionName="):
                out_lines.append(f"tauri.android.versionName={version}")
                seen_name = True
            elif line.startswith("tauri.android.versionCode="):
                out_lines.append(f"tauri.android.versionCode={version_code}")
                seen_code = True
            else:
                out_lines.append(line)
        if not seen_code:
            out_lines.append(f"tauri.android.versionCode={version_code}")
        if not seen_name:
            out_lines.append(f"tauri.android.versionName={version}")
        props_path.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
        print(f"[patch] Synced tauri.properties -> versionName={version}, versionCode={version_code}")


def main() -> int:
    ensure_exists(ANDROID_DIR)
    patch_repositories()
    patch_app_gradle()
    patch_manifest()
    sync_android_version()
    copy_resources_and_kotlin()
    print("[patch] Android project patched cleanly!")
    return 0


if __name__ == "__main__":
    sys.exit(main())
