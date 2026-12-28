//! Veil.exe: starts the version the user chose, and changes over when that version asks for it.
//! The old version has ended, and deleted its temporary files, before the other one starts.
#![windows_subsystem = "windows"]
use std::{env, fs, os::windows::ffi::OsStrExt, path::Path, process::{Command, exit}};

const SWITCH: i32 = 77;
const REFUSED: i32 = 3;

fn main() {
    // Command-line switches are how automation tools take over a browser. Veil has none.
    if env::args_os().len() > 1 { exit(REFUSED); }
    let exe = env::current_exe().unwrap_or_default();
    let root = exe.parent().unwrap_or(Path::new("."));
    let data = root.join("data");
    let choice = data.join("version.txt");
    let mut rust = fs::read_to_string(&choice).is_ok_and(|s| s.trim() == "rust");
    loop {
        // Anything the other version could not delete when it last ended.
        clear(&data, !rust);
        let folder = root.join(if rust { "rust" } else { "js" });
        let ended = Command::new(folder.join("Veil.exe")).current_dir(&folder).env("VEIL_STARTER", "1")
            .env_remove("ELECTRON_RUN_AS_NODE").env_remove("NODE_OPTIONS").status();
        let Ok(ended) = ended else {
            alert("Veil could not start. If you opened it from inside the ZIP file, extract the whole ZIP first.");
            exit(1);
        };
        match ended.code() {
            Some(SWITCH) => {
                rust = !rust;
                let _ = fs::write(&choice, if rust { "rust" } else { "js" });
            }
            Some(0) => exit(0),
            Some(REFUSED) => exit(REFUSED),
            code => { clear(&data, rust); exit(code.unwrap_or(1)); } // it crashed, so it could not tidy up
        }
    }
}

fn clear(data: &Path, rust: bool) {
    let Ok(list) = fs::read_dir(data.join(if rust { "temp-rust" } else { "temp" })) else { return };
    for e in list.flatten() { let _ = fs::remove_dir_all(e.path()); }
}

fn alert(text: &str) {
    #[link(name = "user32")]
    unsafe extern "system" { fn MessageBoxW(w: *mut core::ffi::c_void, text: *const u16, title: *const u16, kind: u32) -> i32; }
    let wide = |s: &str| std::ffi::OsStr::new(s).encode_wide().chain([0]).collect::<Vec<u16>>();
    unsafe { MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), wide("Veil").as_ptr(), 0x30); }
}
