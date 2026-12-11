fn main() {
    // Example binaries link Tauri too but don't get the app's manifest, so on Windows they fail
    // to load (STATUS_ENTRYPOINT_NOT_FOUND) without the Common Controls v6 dependency.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("windows-test.manifest");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg-examples=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-examples=/MANIFESTINPUT:{}", manifest.display());
    }
    tauri_build::build()
}
