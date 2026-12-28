//! The parts that talk to Windows directly.
use crate::app;
use std::{ffi::c_void, os::windows::ffi::OsStrExt, path::{Path, PathBuf}, ptr::{null, null_mut}};
use windows_sys::Win32::{
    Foundation::*, Graphics::Gdi::*, System::{Com::*, LibraryLoader::GetModuleHandleW, Registry::*, Threading::CreateMutexW},
    UI::{HiDpi::*, Input::KeyboardAndMouse::ReleaseCapture, Shell::*, WindowsAndMessaging::*},
};

pub fn wide(s: impl AsRef<std::ffi::OsStr>) -> Vec<u16> { s.as_ref().encode_wide().chain([0]).collect() }

pub fn alert(title: &str, text: &str) {
    #[cfg(feature = "testing")]
    { crate::driver::event("alert", serde_json::json!(text)); let _ = title; }
    #[cfg(not(feature = "testing"))]
    unsafe { MessageBoxW(null_mut(), wide(text).as_ptr(), wide(title).as_ptr(), MB_OK | MB_ICONWARNING); }
}

fn class_name(data: &Path) -> String {
    let h = data.to_string_lossy().to_lowercase().bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3));
    format!("Veil-{h:016x}")
}
/// Holds a system-wide name while Veil runs. If it is taken, shows the running window instead.
pub fn single_instance(data: &Path) -> Option<HANDLE> {
    let name = wide(class_name(data));
    unsafe {
        let m = CreateMutexW(null(), 1, name.as_ptr());
        if !m.is_null() && GetLastError() != ERROR_ALREADY_EXISTS { return Some(m); }
        let w = FindWindowW(name.as_ptr(), null());
        if !w.is_null() {
            if IsIconic(w) != 0 { ShowWindow(w, SW_RESTORE); }
            SetForegroundWindow(w);
        }
        None
    }
}

/// Must run before the window is made, or it gets the wrong size on scaled displays.
pub fn know_scaling() { unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); } }

/// Is a proxy set up by hand (or by an administrator) in Windows?
pub fn has_proxy() -> bool {
    let key = wide("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");
    let (mut on, mut n) = (0u32, 4u32);
    let mut script = 0u32;
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), wide("ProxyEnable").as_ptr(), RRF_RT_REG_DWORD, null_mut(), &mut on as *mut _ as _, &mut n);
        RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), wide("AutoConfigURL").as_ptr(), RRF_RT_REG_SZ, null_mut(), null_mut(), &mut script);
    }
    on != 0 || script > 2
}

pub fn dark() -> bool {
    let (mut v, mut n) = (1u32, 4u32);
    unsafe { RegGetValueW(HKEY_CURRENT_USER, wide("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize").as_ptr(), wide("AppsUseLightTheme").as_ptr(), RRF_RT_REG_DWORD, null_mut(), &mut v as *mut _ as _, &mut n); }
    v == 0
}

fn icon(size: i32) -> HICON {
    // An .ico is a small table of sizes followed by the pictures.
    let b = include_bytes!("../ui/veil.ico");
    let n = u16::from_le_bytes([b[4], b[5]]) as usize;
    let at = |i: usize, o: usize| u32::from_le_bytes(b[6 + i * 16 + o..][..4].try_into().unwrap()) as usize;
    let width = |i: usize| match b[6 + i * 16] { 0 => 256, w => w as i32 };
    let best = (0..n).min_by_key(|&i| (width(i) < size, (width(i) - size).abs())).unwrap_or(0);
    unsafe { CreateIconFromResourceEx(b[at(best, 12)..].as_ptr(), at(best, 8) as u32, 1, 0x30000, size, size, 0) }
}

pub fn create(data: &Path) -> HWND {
    let class = wide(class_name(data));
    unsafe {
        let inst = GetModuleHandleW(null());
        let c = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32, style: 0, lpfnWndProc: Some(proc), cbClsExtra: 0, cbWndExtra: 0, hInstance: inst,
            hIcon: icon(32), hIconSm: icon(16), hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            hbrBackground: CreateSolidBrush(if dark() { 0x171914 } else { 0xf7f9f6 }), lpszMenuName: null(), lpszClassName: class.as_ptr(),
        };
        RegisterClassExW(&c);
        let s = GetDpiForSystem() as i32;
        let mut work: RECT = std::mem::zeroed();
        SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut work as *mut _ as _, 0);
        let (ww, wh) = (work.right - work.left, work.bottom - work.top);
        let (w, h) = ((1200 * s / 96).min(ww), (800 * s / 96).min(wh));
        let window = CreateWindowExW(0, class.as_ptr(), wide("Veil").as_ptr(), WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, work.left + (ww - w) / 2, work.top + (wh - h) / 2, w, h, null_mut(), null_mut(), inst, null());
        // Ask Windows to measure the frame again: the first time it ignores Veil's own title bar.
        SetWindowPos(window, null_mut(), 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        window
    }
}

unsafe extern "system" fn proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match m {
            // Veil draws its own title bar: keep the side and bottom resize borders, drop the top.
            WM_NCCALCSIZE if w != 0 => {
                let p = &mut *(l as *mut NCCALCSIZE_PARAMS);
                let full = p.rgrc[0];
                if app::is_fullscreen() { return 0; }
                let d = GetDpiForWindow(h);
                let edge = GetSystemMetricsForDpi(SM_CXSIZEFRAME, d) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, d);
                p.rgrc[0] = RECT { left: full.left + edge, top: full.top + if IsZoomed(h) != 0 { edge } else { 0 }, right: full.right - edge, bottom: full.bottom - edge };
                return 0;
            }
            WM_GETMINMAXINFO => {
                let d = GetDpiForWindow(h).max(96) as i32;
                (*(l as *mut MINMAXINFO)).ptMinTrackSize = POINT { x: 640 * d / 96, y: 480 * d / 96 };
                return 0;
            }
            WM_SIZE => { if w != SIZE_MINIMIZED as usize { app::resized(); } return 0; }
            WM_MOVE => app::moved(),
            WM_DPICHANGED => {
                let r = &*(l as *const RECT);
                SetWindowPos(h, null_mut(), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
                return 0;
            }
            WM_SETFOCUS => { app::focus_content(); return 0; }
            WM_CLOSE => { app::close_all(); return 0; }
            _ => {}
        }
        DefWindowProcW(h, m, w, l)
    }
}

pub fn client_size(h: HWND) -> (i32, i32) {
    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    unsafe { GetClientRect(h, &mut r); }
    (r.right, r.bottom)
}
pub fn place(h: HWND, r: [i32; 4], show: bool) {
    if h.is_null() { return; }
    unsafe {
        if show { SetWindowPos(h, HWND_TOP, r[0], r[1], r[2], r[3], SWP_NOACTIVATE | SWP_SHOWWINDOW); }
        else { ShowWindow(h, SW_HIDE); }
    }
}
pub fn show(h: HWND) { unsafe { ShowWindow(h, SW_SHOWNORMAL); SetForegroundWindow(h); } }
pub fn destroy(h: HWND) { unsafe { DestroyWindow(h); } }
pub fn title(h: HWND, t: &str) { unsafe { SetWindowTextW(h, wide(t).as_ptr()); } }
pub fn minimize(h: HWND) { unsafe { ShowWindow(h, SW_MINIMIZE); } }
pub fn toggle_maximize(h: HWND) { unsafe { ShowWindow(h, if IsZoomed(h) != 0 { SW_RESTORE } else { SW_MAXIMIZE }); } }
/// Lets Windows take over moving or resizing after a press on Veil's own title bar.
pub fn drag(h: HWND, top: bool) {
    unsafe {
        let mut p = POINT { x: 0, y: 0 };
        GetCursorPos(&mut p);
        ReleaseCapture();
        PostMessageW(h, WM_NCLBUTTONDOWN, if top && IsZoomed(h) == 0 { HTTOP } else { HTCAPTION } as usize, ((p.y as u16 as isize) << 16) | p.x as u16 as isize);
    }
}
/// Hides the window from screenshots, recording and screen-reading tools.
pub fn hide_from_capture(h: HWND, on: bool) -> bool { unsafe { SetWindowDisplayAffinity(h, if on { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE }) != 0 } }
#[cfg(feature = "testing")]
pub fn capture_setting(h: HWND) -> u32 { let mut a = 0; unsafe { GetWindowDisplayAffinity(h, &mut a); } a }
#[cfg(feature = "testing")]
pub fn on_top(h: HWND) { unsafe { SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE); } }
#[cfg(feature = "testing")]
pub fn child_rect(h: HWND) -> [i32; 4] {
    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    unsafe { GetWindowRect(h, &mut r); let p = GetParent(h); let mut o = POINT { x: r.left, y: r.top }; ScreenToClient(p, &mut o); [o.x, o.y, r.right - r.left, r.bottom - r.top] }
}

pub type Placement = (WINDOWPLACEMENT, RECT);
/// Remembers how the window was, covers the screen, and puts it back afterwards.
pub fn fullscreen(h: HWND, saved: &mut Option<Placement>, on: bool) {
    unsafe {
        let style = GetWindowLongPtrW(h, GWL_STYLE);
        if on {
            let mut p: WINDOWPLACEMENT = std::mem::zeroed();
            p.length = size_of::<WINDOWPLACEMENT>() as u32;
            GetWindowPlacement(h, &mut p);
            let mut r: RECT = std::mem::zeroed();
            GetWindowRect(h, &mut r);
            *saved = Some((p, r));
            let mut mi: MONITORINFO = std::mem::zeroed();
            mi.cbSize = size_of::<MONITORINFO>() as u32;
            GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &mut mi);
            let r = mi.rcMonitor;
            SetWindowLongPtrW(h, GWL_STYLE, style & !(WS_OVERLAPPEDWINDOW as isize));
            SetWindowPos(h, HWND_TOP, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_FRAMECHANGED | SWP_NOOWNERZORDER);
        } else if let Some((p, r)) = saved.take() {
            SetWindowLongPtrW(h, GWL_STYLE, style | WS_OVERLAPPEDWINDOW as isize);
            SetWindowPlacement(h, &p);
            SetWindowPos(h, null_mut(), 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER);
            if IsZoomed(h) == 0 { SetWindowPos(h, null_mut(), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOOWNERZORDER); }
        }
    }
}

pub fn downloads_folder() -> PathBuf {
    unsafe {
        let mut p: *mut u16 = null_mut();
        if SHGetKnownFolderPath(&FOLDERID_Downloads, 0, null_mut(), &mut p) != 0 { return PathBuf::new(); }
        let n = (0..).take_while(|&i| *p.add(i) != 0).count();
        let s = String::from_utf16_lossy(std::slice::from_raw_parts(p, n));
        CoTaskMemFree(p as *const c_void);
        s.into()
    }
}
/// Opens a file with its usual app. Runs on its own thread because Windows may ask questions first.
pub fn open_file(p: &Path) -> bool {
    unsafe {
        let _ = CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32);
        ShellExecuteW(null_mut(), wide("open").as_ptr(), wide(p).as_ptr(), null(), null(), SW_SHOWNORMAL) as isize > 32
    }
}
pub fn copy_text(owner: HWND, text: &str) {
    use windows_sys::Win32::System::{DataExchange::*, Memory::*};
    let w = wide(text);
    unsafe {
        if OpenClipboard(owner) == 0 { return; }
        EmptyClipboard();
        let g = GlobalAlloc(GMEM_MOVEABLE, w.len() * 2);
        if !g.is_null() {
            std::ptr::copy_nonoverlapping(w.as_ptr(), GlobalLock(g) as *mut u16, w.len());
            GlobalUnlock(g);
            if SetClipboardData(13, g).is_null() { GlobalFree(g); }
        }
        CloseClipboard();
    }
}
