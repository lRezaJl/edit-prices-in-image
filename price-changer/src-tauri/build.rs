fn main() {
    // On Windows GNU/gnullvm targets, MinGW's linker defaults to --export-all-symbols
    // for cdylibs when no explicit exports exist, hitting PE's 65,535 export limit in debug builds.
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_os == "windows" && target_env == "gnu" {
        println!("cargo:rustc-cdylib-link-arg=-Wl,--exclude-all-symbols");
    }

    tauri_build::build()
}
