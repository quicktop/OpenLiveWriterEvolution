fn main() {
    println!("cargo:rerun-if-changed=icon.ico");
    tauri_build::build()
}
