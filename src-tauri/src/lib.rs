mod browser;
mod credentials;
mod releases;
mod runtime_descriptor;
mod shutdown;
mod sidecar;
mod update_attempt;
mod update_download;

use credentials::{credential_delete, credential_get, credential_set, CredentialOrigin};
use rand::random;
use std::{
    error::Error,
    ffi::{OsStr, OsString},
    fs, io,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicI32, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{
    ipc::CapabilityBuilder,
    webview::{NewWindowResponse, PageLoadEvent},
    Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_shell::ShellExt;

const IMPORT_RESTRICTION: &str = "Windows DPAPI protects persisted browser secrets, so this import works only for the same Windows machine and account. Persisted persona fields are preserved, but runtime or browser differences can change the account-visible fingerprint.";

const ALLOWED_EXTERNAL_URLS: [&str; 10] = [
    "https://mlionix.com/support/",
    "https://mlionix.com/supporters/",
    "https://mlionix.com/terms/",
    "https://mlionix.com/privacy/",
    "https://mlionix.com/acceptable-use/",
    "https://nobleproxy.com/t/mlionix",
    "https://t.me/mlionix",
    "https://github.com/mlionix/mlionix",
    "https://xreacher.com/",
    "https://xreacher.com/?utm_source=mlionix&utm_medium=app&utm_campaign=outreach&utm_content=profile-editor",
];

const WINDOWS_ACCEPTANCE_BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

fn windows_acceptance_browser_args(enabled: bool, debug_port: Option<&str>) -> Option<String> {
    if !enabled {
        return None;
    }
    let debug_port = debug_port.unwrap_or("0").parse::<u16>().ok()?;
    Some(format!(
        "{WINDOWS_ACCEPTANCE_BROWSER_ARGS} --remote-debugging-port={debug_port}"
    ))
}

fn allowed_external_url(url: &str) -> bool {
    ALLOWED_EXTERNAL_URLS.contains(&url)
        || proxy_offer_url(url)
        || stripe_checkout_url(url)
        || nobleproxy_handoff_url(url)
        || services_go_url(url)
}

/// A Visit button on the Services page opens mlionix.com/go/<slug>, which counts the click and redirects.
/// Only lowercase letters, digits and hyphens in the slug, with no query and no fragment.
fn services_go_url(url: &str) -> bool {
    let Some(slug) = url.strip_prefix("https://mlionix.com/go/") else {
        return false;
    };
    (1..=64).contains(&slug.len())
        && !slug.starts_with('-')
        && slug
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// "Manage on NobleProxy" opens the short-lived sign-in link that MlioNix Cloud got from NobleProxy.
/// Only this exact form: one `h` token of URL-safe characters, no other parameter and no fragment.
fn nobleproxy_handoff_url(url: &str) -> bool {
    let Some(token) = url.strip_prefix("https://nobleproxy.com/continue/mlionix?h=") else {
        return false;
    };
    token.len() >= 20
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// A wallet top-up by card opens the Stripe Checkout page that MlioNix Cloud created.
/// Only that host, with plain path and fragment characters, so no query can redirect elsewhere.
fn stripe_checkout_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://checkout.stripe.com/") else {
        return false;
    };
    (1..=2000).contains(&rest.len())
        && rest
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"/_-.#%=+~".contains(&byte))
}

/// The proxy offer link can name the button that was clicked, a quantity and the app language.
fn proxy_offer_url(url: &str) -> bool {
    let Some(query) = url.strip_prefix("https://nobleproxy.com/t/mlionix?") else {
        return false;
    };
    query.split('&').all(|pair| {
        pair.split_once('=').is_some_and(|(key, value)| {
            matches!(key, "src" | "qty" | "lang")
                && (1..=32).contains(&value.len())
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
    })
}

#[allow(deprecated)]
fn open_external_url(app: &tauri::AppHandle, url: &str) {
    let _ = app.shell().open(url, None);
}

#[derive(Default)]
struct RevealRequested(AtomicBool);

fn boxed(error: impl Into<String>) -> Box<dyn Error> {
    io::Error::other(error.into()).into()
}

struct StartupCleanup<F: FnOnce()> {
    cleanup: Option<F>,
}

impl<F: FnOnce()> StartupCleanup<F> {
    fn new(cleanup: F) -> Self {
        Self {
            cleanup: Some(cleanup),
        }
    }

    fn disarm(&mut self) {
        let _ = self.cleanup.take();
    }
}

impl<F: FnOnce()> Drop for StartupCleanup<F> {
    fn drop(&mut self) {
        if let Some(cleanup) = self.cleanup.take() {
            cleanup();
        }
    }
}

fn background_requested<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    args.into_iter()
        .any(|arg| arg.as_ref() == OsStr::new("--background"))
}

fn packaged_node_package_version(root: &Path, package: &str) -> Result<String, Box<dyn Error>> {
    let manifest = package
        .split('/')
        .fold(root.join("node_modules"), |path, segment| {
            path.join(segment)
        })
        .join("package.json");
    let value: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest).map_err(|error| {
            boxed(format!(
                "packaged agent dependency is unavailable: {package}: {error}"
            ))
        })?)?;
    value
        .get("version")
        .and_then(|version| version.as_str())
        .map(str::to_owned)
        .ok_or_else(|| {
            boxed(format!(
                "packaged agent dependency has no version: {package}"
            ))
        })
}

fn configured_local_mode(data_dir: &Path) -> bool {
    fs::read(data_dir.join("config.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .is_some_and(|config| {
            config.get("version").and_then(|version| version.as_u64()) == Some(1)
                && config.get("mode").and_then(|mode| mode.as_str()) == Some("local")
        })
}

fn cli_compatible_windows_path(path: &Path) -> PathBuf {
    let text = path.as_os_str().to_string_lossy();
    text.strip_prefix(r"\\?\UNC\")
        .map(|path| PathBuf::from(format!(r"\\{path}")))
        .or_else(|| text.strip_prefix(r"\\?\").map(PathBuf::from))
        .unwrap_or_else(|| path.to_path_buf())
}

#[derive(Debug, PartialEq)]
struct CloakpitImportRequest {
    source: Option<PathBuf>,
    profile_root: Option<PathBuf>,
}

fn parse_cloakpit_import_args(
    args: impl IntoIterator<Item = OsString>,
) -> Result<Option<CloakpitImportRequest>, String> {
    let args: Vec<OsString> = args.into_iter().collect();
    let marker = OsString::from("--import-cloakpit");
    let Some(index) = args.iter().position(|arg| arg == &marker) else {
        return Ok(None);
    };
    if args[..index].iter().any(|arg| !arg.is_empty()) {
        return Err("--import-cloakpit cannot be combined with other arguments".to_owned());
    }
    let mut source = None;
    let mut profile_root = None;
    let mut cursor = index + 1;
    while cursor < args.len() {
        if args[cursor] == "--cloakpit-profile-root" {
            cursor += 1;
            let value = args
                .get(cursor)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| "--cloakpit-profile-root requires a directory".to_owned())?;
            if profile_root.replace(PathBuf::from(value)).is_some() {
                return Err("--cloakpit-profile-root was provided more than once".to_owned());
            }
        } else if args[cursor].to_string_lossy().starts_with("--") {
            return Err(format!(
                "unknown import option: {}",
                args[cursor].to_string_lossy()
            ));
        } else if source.replace(PathBuf::from(&args[cursor])).is_some() {
            return Err("only one Cloakpit source directory can be imported".to_owned());
        }
        cursor += 1;
    }
    Ok(Some(CloakpitImportRequest {
        source,
        profile_root,
    }))
}

fn present_import_result(app: &tauri::AppHandle, ok: bool, message: &str) {
    app.dialog()
        .message(message)
        .title(if ok {
            "导入完成"
        } else {
            "导入失败"
        })
        .kind(if ok {
            MessageDialogKind::Info
        } else {
            MessageDialogKind::Error
        })
        .buttons(MessageDialogButtons::Ok)
        .blocking_show();
}

/// Brings the browser window of `pid` to the front on Windows. Firefox's own raise only restores
/// a minimized window, and Windows lets only the active app move another app's window forward;
/// this app is active while the user clicks "Bring to front".
#[tauri::command]
fn raise_window(pid: u32) {
    #[cfg(windows)]
    {
        use windows::core::BOOL;
        use windows::Win32::Foundation::{HWND, LPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindow, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
            SetForegroundWindow, ShowWindow, GW_OWNER, SW_RESTORE,
        };
        struct Search {
            pid: u32,
            found: Option<HWND>,
        }
        // Windows lists top-level windows front to back, so the first match is the one last used.
        unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> BOOL {
            // SAFETY: `data` points at the Search below for the whole EnumWindows call.
            let search = unsafe { &mut *(data.0 as *mut Search) };
            let mut owner = 0;
            unsafe { GetWindowThreadProcessId(window, Some(&mut owner as *mut u32)) };
            let owned = unsafe { GetWindow(window, GW_OWNER) }.is_ok();
            if owner == search.pid && unsafe { IsWindowVisible(window) }.as_bool() && !owned {
                search.found = Some(window);
                return false.into();
            }
            true.into()
        }
        let mut search = Search { pid, found: None };
        // SAFETY: the callback reads `search` only during this call.
        let _ = unsafe { EnumWindows(Some(visit), LPARAM(&mut search as *mut Search as isize)) };
        if let Some(window) = search.found {
            // SAFETY: plain Win32 calls on a window handle that EnumWindows returned.
            unsafe {
                if IsIconic(window).as_bool() {
                    let _ = ShowWindow(window, SW_RESTORE);
                }
                let _ = SetForegroundWindow(window);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = pid;
}

/// Allows a newly launched or woken companion window (such as the MlioNix synchronizer)
/// to move to the foreground on Windows while this app is the active foreground window.
#[tauri::command]
fn allow_foreground_handoff() {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};
        // SAFETY: Plain Win32 API call granting foreground permission to companion windows.
        let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    }
}

/// Finds the MlioNix synchronizer window ("MlioNix 同步器") and raises/focuses it directly
/// from the active foreground Tauri process, polling briefly when the process was just spawned.
#[tauri::command]
async fn raise_sync_window() -> bool {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| {
            use std::time::Duration;
            use windows::core::BOOL;
            use windows::Win32::Foundation::{HWND, LPARAM};
            use windows::Win32::UI::WindowsAndMessaging::{
                AllowSetForegroundWindow, BringWindowToTop, EnumWindows, GetWindow,
                GetWindowLongPtrW, GetWindowTextW, IsIconic, IsWindowVisible,
                SetForegroundWindow, SetWindowPos, ShowWindow, ASFW_ANY, GWL_EXSTYLE,
                GW_OWNER, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE,
                SWP_NOSIZE, SWP_SHOWWINDOW, SW_RESTORE, SW_SHOW, WS_EX_TOPMOST,
            };

            const TARGET_TITLE: &str = "MlioNix 同步器";

            unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> BOOL {
                // SAFETY: `data` points to `found: Option<HWND>` for the duration of EnumWindows.
                let found = unsafe { &mut *(data.0 as *mut Option<HWND>) };
                let owned = unsafe { GetWindow(window, GW_OWNER) }.is_ok();
                if owned || !unsafe { IsWindowVisible(window) }.as_bool() {
                    return true.into();
                }
                let mut buf = [0u16; 128];
                let len = unsafe { GetWindowTextW(window, &mut buf) };
                if len > 0 {
                    let title = String::from_utf16_lossy(&buf[..len as usize]);
                    if title == TARGET_TITLE {
                        *found = Some(window);
                        return false.into();
                    }
                }
                true.into()
            }

            // Poll briefly (up to ~1.5s) in case mlio-sync-engine.exe was just cold-started
            // or un-hidden from syncing mode.
            for attempt in 0..30 {
                let mut found: Option<HWND> = None;
                let _ = unsafe {
                    EnumWindows(Some(visit), LPARAM(&mut found as *mut Option<HWND> as isize))
                };
                if let Some(window) = found {
                    unsafe {
                        let was_topmost =
                            (GetWindowLongPtrW(window, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0) != 0;
                        let _ = AllowSetForegroundWindow(ASFW_ANY);
                        if IsIconic(window).as_bool() {
                            let _ = ShowWindow(window, SW_RESTORE);
                        } else {
                            let _ = ShowWindow(window, SW_SHOW);
                        }
                        let _ = SetWindowPos(
                            window,
                            Some(HWND_TOPMOST),
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                        );
                        let _ = BringWindowToTop(window);
                        let _ = SetForegroundWindow(window);
                        if !was_topmost {
                            let _ = SetWindowPos(
                                window,
                                Some(HWND_NOTOPMOST),
                                0,
                                0,
                                0,
                                0,
                                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                            );
                        }
                    }
                    return true;
                }
                if attempt < 29 {
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
            false
        })
        .await
        .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[tauri::command]
async fn pick_folder(app: tauri::AppHandle, initial_dir: Option<String>) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app.dialog().file();
        if let Some(dir) = initial_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let path = PathBuf::from(dir);
            if path.is_dir() {
                builder = builder.set_directory(path);
            }
        }
        builder
            .blocking_pick_folder()
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::{
        allowed_external_url, background_requested, cli_compatible_windows_path,
        configured_local_mode, parse_cloakpit_import_args, windows_acceptance_browser_args,
        CloakpitImportRequest, StartupCleanup,
    };
    use std::{
        cell::Cell,
        ffi::OsString,
        fs,
        path::{Path, PathBuf},
    };

    #[test]
    fn startup_cleanup_runs_only_while_armed() {
        let cleaned = Cell::new(0);
        {
            let _guard = StartupCleanup::new(|| cleaned.set(cleaned.get() + 1));
        }
        assert_eq!(cleaned.get(), 1);

        {
            let mut guard = StartupCleanup::new(|| cleaned.set(cleaned.get() + 1));
            guard.disarm();
        }
        assert_eq!(cleaned.get(), 1);
    }

    #[test]
    fn recognizes_only_the_explicit_background_switch() {
        assert!(background_requested(["mlionix.exe", "--background"]));
        assert!(!background_requested([
            "mlionix.exe",
            "--background-worker"
        ]));
        assert!(!background_requested(["mlionix.exe"]));
    }

    #[test]
    fn recognizes_configured_local_mode() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!configured_local_mode(dir.path()));
        fs::write(
            dir.path().join("config.json"),
            br#"{"version":1,"mode":"local","localAnalytics":false}"#,
        )
        .unwrap();
        assert!(configured_local_mode(dir.path()));
        fs::write(dir.path().join("config.json"), br#"{"mode":"local"}"#).unwrap();
        assert!(!configured_local_mode(dir.path()));
        fs::write(
            dir.path().join("config.json"),
            br#"{"version":1,"mode":"cloud"}"#,
        )
        .unwrap();
        assert!(!configured_local_mode(dir.path()));
    }

    #[test]
    fn allows_only_explicit_external_pages() {
        for url in [
            "https://mlionix.com/support/",
            "https://mlionix.com/supporters/",
            "https://mlionix.com/terms/",
            "https://mlionix.com/privacy/",
            "https://mlionix.com/acceptable-use/",
            "https://nobleproxy.com/t/mlionix",
            "https://t.me/mlionix",
            "https://github.com/mlionix/mlionix",
            "https://xreacher.com/",
            "https://xreacher.com/?utm_source=mlionix&utm_medium=app&utm_campaign=outreach&utm_content=profile-editor",
            "https://nobleproxy.com/t/mlionix?src=sidebar-cart",
            "https://nobleproxy.com/t/mlionix?src=proxies-no-proxy&qty=12",
            "https://nobleproxy.com/t/mlionix?src=profile-dialog&lang=zh-CN",
            "https://nobleproxy.com/t/mlionix?src=import-no-proxy&qty=3&lang=ru-RU",
            "https://checkout.stripe.com/c/pay/cs_test_a1B2c3D4e5#fidkdWxOYHwnPyd1blpxYHZxWjA0SmZ%2FPWBWfQ%3D%3D",
            "https://checkout.stripe.com/g/pay/cs_live_a1jR9tbRvftQTDnmkkEdu4o1ARCgIj9J3DTTo8l00zJaV7fDtKOBAig94s#fidkIqPtHjp%2FJquzcfcZx1PosH%2Bk1gj53e5bB%2FYEU9Qeax5zomqD%2BbPa6YlsAE%2BmL8aLtkhyX%3DK4spAcpw7fMm%2Bbs9vYnQYSD%2FwifHdJs%2BCcwEWQ5Ke%2Bl41LGRZa0Bt1%3DgVgfpLfu%2FzO89tc6XiCHUD%3DS5R5GSWN12T3%2B3Aqr9O%2FIhWPKNwrb%3DiJ2AdzHwM%2FZMNWNVJgF%3Da3J29nmKI%2BWnnH9Xl4iUX5%2BS5tRschFC3YGY%2F6XLgHVx7O5pQeG%2FCB%3D%3D",
            "https://nobleproxy.com/continue/mlionix?h=Ab3_x-Yz09Ab3_x-Yz09",
            "https://nobleproxy.com/continue/mlionix?h=hJ8kQ2mN5pR7sT9vW1xY3zA6bC8dE0fG",
            "https://mlionix.com/go/nobleproxy",
            "https://mlionix.com/go/sms-activate-2",
        ] {
            assert!(allowed_external_url(url));
        }
        for url in [
            "http://mlionix.com/terms/",
            "https://cloud.mlionix.com/terms/",
            "https://mlionix.com/terms/extra",
            "https://mlionix.com/terms/?continue=https://example.com",
            "https://example.com/terms/",
            "http://nobleproxy.com/t/mlionix",
            "https://nobleproxy.com/t/mlionix/",
            "https://nobleproxy.com/t/mlionix?source=app",
            "https://nobleproxy.com/t/mlionix?",
            "https://nobleproxy.com/t/mlionix?src=",
            "https://nobleproxy.com/t/mlionix?src=sidebar-cart&next=https://example.com",
            "https://nobleproxy.com/t/mlionix?src=a%2Fb",
            "https://nobleproxy.com/t/mlionix?src=sidebar-cart#fragment",
            "https://nobleproxy.com/t/mlionix/?src=sidebar-cart",
            "https://nobleproxy.com/t/other?src=sidebar-cart",
            "https://nobleproxy.com/t/another-campaign",
            "https://example.com/t/mlionix",
            "https://xreacher.com/?utm_source=mlionix&utm_medium=app&utm_campaign=outreach&utm_content=profile-editor&profile=example",
            "https://checkout.stripe.com/",
            "http://checkout.stripe.com/c/pay/cs_test_a1",
            "https://checkout.stripe.com.example.com/c/pay/cs_test_a1",
            "https://checkout.stripe.com@example.com/c/pay/cs_test_a1",
            "https://checkout.stripe.com/c/pay/cs_test_a1?redirect=https://example.com",
            "https://checkout.stripe.com/c/pay/cs test",
            "https://checkout.stripe.com/c/pay/cs_test\\@example.com",
            "https://dashboard.stripe.com/c/pay/cs_test_a1",
            "https://stripe.com/c/pay/cs_test_a1",
            "https://nobleproxy.com/continue/mlionix?h=",
            "https://nobleproxy.com/continue/mlionix?h=Ab3_x-Yz09Ab3_x-Yz0",
            "https://nobleproxy.com/continue/mlionix?h=Ab3_x-Yz09Ab3_x-Yz09&next=https://example.com",
            "https://nobleproxy.com/continue/mlionix?h=Ab3_x-Yz09Ab3_x-Yz09#fragment",
            "https://nobleproxy.com/continue/mlionix?next=x&h=Ab3_x-Yz09Ab3_x-Yz09",
            "https://nobleproxy.com/continue/mlionix?h=Ab3_x-Yz09Ab3_x-Yz09%2F",
            "https://nobleproxy.com/continue/mlionix?h=Ab3_x-Yz09.Ab3_x-Yz09",
            "https://nobleproxy.com/continue/mlionix/?h=Ab3_x-Yz09Ab3_x-Yz09",
            "https://nobleproxy.com/continue/other?h=Ab3_x-Yz09Ab3_x-Yz09",
            "http://nobleproxy.com/continue/mlionix?h=Ab3_x-Yz09Ab3_x-Yz09",
            "https://nobleproxy.com.example.com/continue/mlionix?h=Ab3_x-Yz09Ab3_x-Yz09",
            "https://nobleproxy.com@example.com/continue/mlionix?h=Ab3_x-Yz09Ab3_x-Yz09",
            "https://app.nobleproxy.com/continue/mlionix?h=Ab3_x-Yz09Ab3_x-Yz09",
            "https://mlionix.com/go/",
            "https://mlionix.com/go/-nobleproxy",
            "https://mlionix.com/go/NobleProxy",
            "https://mlionix.com/go/nobleproxy/",
            "https://mlionix.com/go/nobleproxy?next=https://example.com",
            "https://mlionix.com/go/nobleproxy#fragment",
            "https://mlionix.com/go/a%2Fb",
            "https://mlionix.com/go/../terms/",
            "http://mlionix.com/go/nobleproxy",
            "https://cloud.mlionix.com/go/nobleproxy",
            "https://mlionix.com.example.com/go/nobleproxy",
            "https://mlionix.com@example.com/go/nobleproxy",
        ] {
            assert!(!allowed_external_url(url));
        }
    }

    #[test]
    fn enables_webview_debugging_only_for_acceptance() {
        assert_eq!(windows_acceptance_browser_args(false, Some("50401")), None);
        assert_eq!(
            windows_acceptance_browser_args(true, None),
            Some("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=0".to_owned()),
        );
        assert_eq!(
            windows_acceptance_browser_args(true, Some("50401")),
            Some("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=50401".to_owned()),
        );
    }

    #[test]
    fn removes_windows_namespace_prefix_before_cli_use() {
        assert_eq!(
            cli_compatible_windows_path(Path::new(r"\\?\C:\Users\MlioNix\playwright")),
            PathBuf::from(r"C:\Users\MlioNix\playwright"),
        );
        assert_eq!(
            cli_compatible_windows_path(Path::new(r"\\?\UNC\server\share\playwright")),
            PathBuf::from(r"\\server\share\playwright"),
        );
    }

    #[test]
    fn parses_installed_cloakpit_import_arguments() {
        let args = [
            "--import-cloakpit",
            r"C:\Cloakpit",
            "--cloakpit-profile-root",
            r"D:\Legacy\profiles",
        ]
        .map(OsString::from);
        assert_eq!(
            parse_cloakpit_import_args(args).unwrap(),
            Some(CloakpitImportRequest {
                source: Some(PathBuf::from(r"C:\Cloakpit")),
                profile_root: Some(PathBuf::from(r"D:\Legacy\profiles")),
            }),
        );
        assert_eq!(
            parse_cloakpit_import_args([OsString::from("--import-cloakpit")]).unwrap(),
            Some(CloakpitImportRequest {
                source: None,
                profile_root: None
            }),
        );
        assert!(parse_cloakpit_import_args(
            ["--import-cloakpit", "one", "two"].map(OsString::from)
        )
        .is_err());
        assert_eq!(
            parse_cloakpit_import_args(Vec::<OsString>::new()).unwrap(),
            None
        );
    }

    #[test]
    fn migrates_legacy_com_mlionix_plus_data_dir_and_runtime_folder() {
        let base = tempfile::tempdir().unwrap();
        let legacy = base.path().join("com.aliasmode.plus");
        let next = base.path().join("com.mlionix");
        fs::create_dir_all(legacy.join("profiles")).unwrap();
        fs::create_dir_all(legacy.join("runtimes").join("chromium-155.0.8059.85-mlionix.5")).unwrap();
        fs::write(legacy.join("profiles.sqlite"), b"db").unwrap();
        fs::write(
            legacy.join("runtimes").join("chromium-155.0.8059.85-mlionix.5").join("chrome.exe"),
            b"bin",
        )
        .unwrap();

        super::migrate_legacy_data_dir(&next);

        assert!(!legacy.exists());
        assert_eq!(fs::read(next.join("profiles.sqlite")).unwrap(), b"db");
        assert!(next.join("runtimes").join("chromium-155.0.8059.85-mlionix.5").join("chrome.exe").is_file());

        // If target already has profiles.sqlite, legacy dir must NOT overwrite it.
        fs::create_dir_all(legacy.join("profiles")).unwrap();
        fs::write(legacy.join("profiles.sqlite"), b"old").unwrap();
        super::migrate_legacy_data_dir(&next);
        assert_eq!(fs::read(next.join("profiles.sqlite")).unwrap(), b"db");
        assert!(legacy.join("profiles.sqlite").is_file());
    }

    #[test]
    fn persists_and_sanitizes_main_window_state() {
        let dir = tempfile::tempdir().unwrap();
        let default_state = super::load_main_window_state(dir.path());
        assert_eq!(default_state.width, 1498.0);
        assert_eq!(default_state.height, 871.0);
        assert!(!default_state.maximized);

        let custom = super::MainWindowState {
            width: 1280.4,
            height: 760.6,
            maximized: true,
        };
        super::save_main_window_state(dir.path(), custom);
        let loaded = super::load_main_window_state(dir.path());
        assert_eq!(loaded.width, 1280.0);
        assert_eq!(loaded.height, 761.0);
        assert!(loaded.maximized);

        fs::write(
            dir.path().join(super::MAIN_WINDOW_STATE_FILE),
            r#"{"width": 100, "height": 99999, "maximized": false}"#,
        )
        .unwrap();
        let clamped = super::load_main_window_state(dir.path());
        assert_eq!(clamped.width, super::MIN_MAIN_WINDOW_WIDTH);
        assert_eq!(clamped.height, super::MAX_MAIN_WINDOW_HEIGHT);
    }
}

const DEFAULT_MAIN_WINDOW_WIDTH: f64 = 1498.0;
const DEFAULT_MAIN_WINDOW_HEIGHT: f64 = 871.0;
const MIN_MAIN_WINDOW_WIDTH: f64 = 960.0;
const MIN_MAIN_WINDOW_HEIGHT: f64 = 640.0;
const MAX_MAIN_WINDOW_WIDTH: f64 = 7680.0;
const MAX_MAIN_WINDOW_HEIGHT: f64 = 4320.0;
const MAIN_WINDOW_STATE_FILE: &str = "window-state.json";

#[derive(Debug, Clone, Copy, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct MainWindowState {
    width: f64,
    height: f64,
    #[serde(default)]
    maximized: bool,
}

impl Default for MainWindowState {
    fn default() -> Self {
        Self {
            width: DEFAULT_MAIN_WINDOW_WIDTH,
            height: DEFAULT_MAIN_WINDOW_HEIGHT,
            maximized: false,
        }
    }
}

impl MainWindowState {
    fn sanitized(self) -> Self {
        let width = if self.width.is_finite() {
            self.width.round().clamp(MIN_MAIN_WINDOW_WIDTH, MAX_MAIN_WINDOW_WIDTH)
        } else {
            DEFAULT_MAIN_WINDOW_WIDTH
        };
        let height = if self.height.is_finite() {
            self.height.round().clamp(MIN_MAIN_WINDOW_HEIGHT, MAX_MAIN_WINDOW_HEIGHT)
        } else {
            DEFAULT_MAIN_WINDOW_HEIGHT
        };
        Self {
            width,
            height,
            maximized: self.maximized,
        }
    }
}

fn main_window_state_path(data_dir: &Path) -> PathBuf {
    data_dir.join(MAIN_WINDOW_STATE_FILE)
}

fn load_main_window_state(data_dir: &Path) -> MainWindowState {
    fs::read_to_string(main_window_state_path(data_dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<MainWindowState>(&raw).ok())
        .map(MainWindowState::sanitized)
        .unwrap_or_default()
}

fn save_main_window_state(data_dir: &Path, state: MainWindowState) {
    let clean = state.sanitized();
    if let Ok(json) = serde_json::to_string_pretty(&clean) {
        let _ = fs::create_dir_all(data_dir);
        let target = main_window_state_path(data_dir);
        let tmp = data_dir.join(format!("{MAIN_WINDOW_STATE_FILE}.tmp"));
        if fs::write(&tmp, &json).is_ok() && fs::rename(&tmp, &target).is_ok() {
            return;
        }
        let _ = fs::write(&target, &json);
        let _ = fs::remove_file(&tmp);
    }
}

fn update_main_window_state_from_window(
    window: &tauri::WebviewWindow,
    state: &mut MainWindowState,
) -> bool {
    if window.is_minimized().unwrap_or(false) {
        return false;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let mut changed = state.maximized != maximized;
    state.maximized = maximized;
    if !maximized {
        if let Ok(size) = window.inner_size() {
            let scale = window.scale_factor().ok().filter(|v| v.is_finite() && *v > 0.0).unwrap_or(1.0);
            let logical_w = (size.width as f64 / scale).round();
            let logical_h = (size.height as f64 / scale).round();
            if logical_w >= MIN_MAIN_WINDOW_WIDTH && logical_h >= MIN_MAIN_WINDOW_HEIGHT {
                let next = MainWindowState {
                    width: logical_w,
                    height: logical_h,
                    maximized: false,
                }
                .sanitized();
                if (state.width - next.width).abs() >= 1.0 || (state.height - next.height).abs() >= 1.0 {
                    state.width = next.width;
                    state.height = next.height;
                    changed = true;
                }
            }
        }
    }
    changed
}

struct TrayMenuState {
    show_item: Mutex<tauri::menu::MenuItem<tauri::Wry>>,
    quit_item: Mutex<tauri::menu::MenuItem<tauri::Wry>>,
}

fn tray_labels_for_language(lang: &str) -> (&'static str, &'static str) {
    match lang.to_ascii_lowercase().as_str() {
        "zh-cn" | "zh" => ("显示主界面", "退出 MlioNix"),
        "zh-tw" | "zh-hk" => ("顯示主介面", "結束 MlioNix"),
        "ja-jp" | "ja" => ("メイン画面を表示", "MlioNix を終了"),
        "tr-tr" | "tr" => ("Ana pencereyi göster", "MlioNix'ten çık"),
        "vi-vn" | "vi" => ("Hiển thị cửa sổ chính", "Thoát MlioNix"),
        "es-la" | "es" => ("Mostrar ventana principal", "Salir de MlioNix"),
        "pt-br" | "pt" => ("Mostrar janela principal", "Sair do MlioNix"),
        "ru-ru" | "ru" => ("Показать главное окно", "Выйти из MlioNix"),
        "uk-ua" | "uk" => ("Показати головне вікно", "Вийти з MlioNix"),
        _ => ("Show MlioNix", "Quit MlioNix"),
    }
}

fn read_saved_shell_language(data_dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(data_dir.join("shell.json")).ok()?;
    let parsed: serde_json::Value = serde_json::from_str(&raw).ok()?;
    parsed
        .get("language")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

#[tauri::command]
fn set_tray_language(app: tauri::AppHandle, language: String) {
    if let Some(tray) = app.try_state::<TrayMenuState>() {
        let (show_label, quit_label) = tray_labels_for_language(&language);
        if let Ok(item) = tray.show_item.lock() {
            let _ = item.set_text(show_label);
        }
        if let Ok(item) = tray.quit_item.lock() {
            let _ = item.set_text(quit_label);
        }
    }
}

fn migrate_legacy_data_dir(data_dir: &Path) {
    if let Some(parent) = data_dir.parent() {
        let legacy_dir = parent.join("com.aliasmode.plus");
        if legacy_dir != data_dir
            && legacy_dir.is_dir()
            && !data_dir.join("profiles.sqlite").exists()
            && (legacy_dir.join("profiles.sqlite").exists()
                || legacy_dir.join("profiles").is_dir()
                || legacy_dir.join("runtimes").is_dir())
        {
            if !data_dir.exists() {
                if fs::rename(&legacy_dir, data_dir).is_err() {
                    let _ = fs::create_dir_all(data_dir);
                }
            }
            if legacy_dir.is_dir() {
                let _ = fs::create_dir_all(data_dir);
                if let Ok(entries) = fs::read_dir(&legacy_dir) {
                    for entry in entries.flatten() {
                        let dst = data_dir.join(entry.file_name());
                        if !dst.exists() {
                            let _ = fs::rename(entry.path(), dst);
                        }
                    }
                }
                let _ = fs::remove_dir(&legacy_dir);
            }
        }
    }

    let runtimes = data_dir.join("runtimes");
    let legacy_rt = runtimes.join("chromium-155.0.8059.85-mlionix.5");
    let next_rt = runtimes.join("chromium-155.0.8059.85-mlionix.5");
    if legacy_rt.is_dir() && !next_rt.exists() {
        let _ = fs::rename(&legacy_rt, &next_rt);
    }
}

fn format_unix_date(secs: u64) -> (i64, u32, u32, u64, u64, u64) {
    let days = (secs / 86400) as i64;
    let rem = secs % 86400;
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm)
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32, hh, mm, ss)
}

pub(crate) fn record_rust_error_log(source: &str, message: &str) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(install_dir) = exe.parent() else {
        return;
    };
    let logs_dir = install_dir.join("logs");
    if fs::create_dir_all(&logs_dir).is_err() {
        return;
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let (year, month, day, hh, mm, ss) = format_unix_date(now);
    let path = logs_dir.join(format!("error-{year:04}-{month:02}-{day:02}.log"));
    let line = format!("[{year:04}-{month:02}-{day:02} {hh:02}:{mm:02}:{ss:02} UTC] [{source}] {message}\n");
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = io::Write::write_all(&mut file, line.as_bytes());
    }
}

pub fn run() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_owned()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "unknown panic".to_owned()
        };
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown location".to_owned());
        record_rust_error_log("desktop.panic", &format!("{payload} @ {location}"));
        default_hook(info);
    }));
    // WebKitGTK's DMA-BUF renderer shows an empty window with several graphics drivers
    // (NVIDIA in particular). The dashboard needs no GPU path.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    let background = background_requested(std::env::args_os());
    let update_relaunch = update_attempt::parse_relaunch_argument(std::env::args_os().skip(1));
    let import_request = parse_cloakpit_import_args(std::env::args_os().skip(1));
    let app = tauri::Builder::default()
        .manage(RevealRequested::default())
        .manage(releases::UpdateCoordinator::default())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if background_requested(argv) {
                return;
            }
            app.state::<RevealRequested>()
                .0
                .store(true, Ordering::Release);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            credential_get,
            credential_set,
            credential_delete,
            raise_window,
            allow_foreground_handoff,
            raise_sync_window,
            pick_folder,
            runtime_descriptor::agent_runtime_ready,
            runtime_descriptor::script_capability,
            shutdown::restart_after_mode_change,
            releases::check_for_updates,
            releases::last_update_result,
            releases::update_now,
            set_tray_language,
        ])
        .setup(move |app| {
            let data_dir = app.path().app_data_dir()?;
            migrate_legacy_data_dir(&data_dir);
            match import_request {
                Err(error) => {
                    present_import_result(
                        app.handle(),
                        false,
                        &format!("{error}. {IMPORT_RESTRICTION}"),
                    );
                    app.handle().exit(1);
                    return Ok(());
                }
                Ok(Some(request)) => {
                    let result = tauri::async_runtime::block_on(sidecar::run_import(
                        app.handle(),
                        &data_dir,
                        request.source.as_deref(),
                        request.profile_root.as_deref(),
                    ));
                    match result {
                        Ok(record) => {
                            present_import_result(app.handle(), record.ok, &record.message);
                            app.handle().exit(if record.ok { 0 } else { 1 });
                        }
                        Err(error) => {
                            present_import_result(
                                app.handle(),
                                false,
                                &format!("{error}. {IMPORT_RESTRICTION}"),
                            );
                            app.handle().exit(1);
                        }
                    }
                    return Ok(());
                }
                Ok(None) => {}
            }
            fs::create_dir_all(data_dir.join("profiles"))?;
            fs::create_dir_all(data_dir.join("inbox"))?;
            #[cfg(not(windows))]
            credentials::set_secret_dir(&data_dir);

            let resource_dir = app.path().resource_dir()?;
            let mut firefox = browser::verify_firefox_resource(&resource_dir).map_err(boxed)?;
            firefox.executable = cli_compatible_windows_path(&firefox.executable);
            let playwright_runtime = cli_compatible_windows_path(
                &resource_dir
                    .join("playwright")
                    .canonicalize()
                    .map_err(|error| {
                        boxed(format!(
                            "packaged Playwright runtime is unavailable: {error}"
                        ))
                    })?,
            );
            let playwright_manifest = playwright_runtime
                .join("node_modules")
                .join("playwright-core")
                .join("package.json");
            let node_executable = playwright_runtime.join("node").join(if cfg!(windows) {
                "node.exe"
            } else {
                "node"
            });
            let worker_script = playwright_runtime.join("worker.mjs");
            let firefox_worker_script = playwright_runtime.join("firefox-worker.mjs");
            let playwright_worker_script = playwright_runtime.join("playwright-worker.mjs");
            let agent_root = playwright_runtime.join("agent");
            if !playwright_manifest.is_file()
                || !node_executable.is_file()
                || !worker_script.is_file()
                || !firefox_worker_script.is_file()
                || !playwright_worker_script.is_file()
                || !agent_root.join("mcp-host.mjs").is_file()
                || !agent_root.join("playwright-proxy.mjs").is_file()
                || !agent_root.join("playwright-runner.mjs").is_file()
                || !agent_root.join("runtime-client.mjs").is_file()
            {
                return Err(boxed("packaged Playwright and MCP runtime is incomplete"));
            }
            for (package, expected) in [
                ("playwright-core", "1.58.2"),
                ("@modelcontextprotocol/sdk", "1.30.0"),
                ("@playwright/mcp", "0.0.56"),
                ("playwright", "1.58.0-alpha-2026-01-16"),
            ] {
                if packaged_node_package_version(&playwright_runtime, package)? != expected {
                    return Err(boxed(format!(
                        "packaged agent dependency version mismatch: {package}"
                    )));
                }
            }
            if !cfg!(dev) {
                let helper = std::env::current_exe()?
                    .parent()
                    .ok_or_else(|| boxed("MlioNix installation directory is unavailable"))?
                    .join(if cfg!(windows) {
                        "mlionix-mcp.exe"
                    } else {
                        "mlionix-mcp"
                    });
                if !helper.is_file() {
                    return Err(boxed("installed MlioNix agent helper is unavailable"));
                }
            }
            let nonce = hex::encode(random::<[u8; 32]>());
            let agent_nonce = hex::encode(random::<[u8; 32]>());
            let ui_nonce = hex::encode(random::<[u8; 32]>());
            let handle = app.handle().clone();
            let (sidecar, port) = tauri::async_runtime::block_on(sidecar::launch_and_verify(
                &handle,
                &data_dir,
                &firefox,
                &playwright_runtime,
                &nonce,
                &agent_nonce,
                &ui_nonce,
                background,
            ))
            .map_err(boxed)?;
            let cleanup_sidecar = sidecar.clone();
            let mut startup_cleanup = StartupCleanup::new(move || {
                let _ = cleanup_sidecar.kill_owned();
            });

            let runtime_descriptor = runtime_descriptor::RuntimeDescriptorState::new(
                &data_dir,
                nonce,
                agent_nonce,
                port,
                sidecar.pid(),
            )
            .map_err(boxed)?;
            app.manage(runtime_descriptor);

            let origin = format!("http://127.0.0.1:{port}");
            app.manage(CredentialOrigin(origin.clone()));
            app.manage(sidecar.clone());
            if let Err(error) = app.add_capability(
                CapabilityBuilder::new(format!("loopback-{port}"))
                    .local(false)
                    .window("main")
                    .remote(format!("{origin}/*"))
                    .permission("allow-credential-bridge")
                    .permission("allow-runtime-ready")
                    .permission("allow-script-capability")
                    .permission("allow-update-bridge")
                    .permission("allow-raise-window"),
            ) {
                return Err(error.into());
            }

            let allowed_port = port;
            let shell_handle = handle.clone();
            let navigation_shell_handle = handle.clone();
            let url = format!("{origin}/")
                .parse()
                .map_err(|error| boxed(format!("invalid sidecar URL: {error}")))?;
            let readiness_data_dir = data_dir.clone();
            let ui_nonce_init_script = format!(
                "if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {{ Object.defineProperty(window, '__MLIONIX_UI_NONCE__', {{ value: '{}', configurable: false, writable: false }}); }}",
                ui_nonce
            );
            let initial_window_state = load_main_window_state(&data_dir);
            let webview_builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("MlioNix")
                .visible(!background)
                .inner_size(initial_window_state.width, initial_window_state.height)
                .min_inner_size(MIN_MAIN_WINDOW_WIDTH, MIN_MAIN_WINDOW_HEIGHT)
                .maximized(initial_window_state.maximized)
                .center()
                .initialization_script(&ui_nonce_init_script)
                .on_page_load(move |window, payload| {
                    if !matches!(payload.event(), PageLoadEvent::Finished) {
                        return;
                    }
                    let reveal_requested = window
                        .app_handle()
                        .state::<RevealRequested>()
                        .0
                        .load(Ordering::Acquire);
                    if background
                        && !reveal_requested
                        && (window.hide().is_err() || window.is_visible().unwrap_or(true))
                    {
                        window.app_handle().exit(1);
                        return;
                    }
                    let runtime = window
                        .app_handle()
                        .state::<runtime_descriptor::RuntimeDescriptorState>();
                    runtime.activate();
                    if configured_local_mode(&readiness_data_dir)
                        && runtime.publish("local").is_err()
                    {
                        window.app_handle().exit(1);
                    }
                });
            #[cfg(windows)]
            let webview_builder = if let Some(args) = windows_acceptance_browser_args(
                matches!(
                    std::env::var("MLIONIX_ACCEPTANCE_WEBVIEW_DEBUG").as_deref(),
                    Ok("1")
                ),
                std::env::var("MLIONIX_ACCEPTANCE_WEBVIEW_DEBUG_PORT")
                    .ok()
                    .as_deref(),
            ) {
                webview_builder.additional_browser_args(&args)
            } else {
                webview_builder
            };
            let window = match webview_builder
                .on_navigation(move |url| {
                    // WKWebView asks this rule before it asks for a new window, and a refusal
                    // here ends the click. So on macOS the allowed outside links open from here.
                    if cfg!(target_os = "macos") && allowed_external_url(url.as_str()) {
                        open_external_url(&navigation_shell_handle, url.as_str());
                        return false;
                    }
                    (url.scheme() == "http"
                        && url.host_str() == Some("127.0.0.1")
                        && url.port() == Some(allowed_port))
                        || ((url.scheme() == "https" || url.scheme() == "http")
                            && url.host_str() == Some("tauri.localhost"))
                        || (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                })
                .on_new_window(move |url, _| {
                    if allowed_external_url(url.as_str()) {
                        open_external_url(&shell_handle, url.as_str());
                    }
                    NewWindowResponse::Deny
                })
                .build()
            {
                Ok(window) => window,
                Err(error) => return Err(error.into()),
            };

            #[cfg(windows)]
            apply_crisp_windows_window_icon(&window);

            let persisted_window_state = Arc::new(Mutex::new((initial_window_state, None::<Instant>)));
            {
                let state_tracker = Arc::clone(&persisted_window_state);
                let state_window = window.clone();
                let state_data_dir = data_dir.clone();
                window.on_window_event(move |event| match event {
                    WindowEvent::Resized(_) => {
                        let to_save = if let Ok(mut guard) = state_tracker.lock() {
                            let changed = update_main_window_state_from_window(&state_window, &mut guard.0);
                            let now = Instant::now();
                            let due = guard
                                .1
                                .map(|last| now.duration_since(last) >= Duration::from_millis(250))
                                .unwrap_or(true);
                            if changed && due {
                                guard.1 = Some(now);
                                Some(guard.0)
                            } else {
                                None
                            }
                        } else {
                            None
                        };
                        if let Some(snapshot) = to_save {
                            save_main_window_state(&state_data_dir, snapshot);
                        }
                    }
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
                        let snapshot = if let Ok(mut guard) = state_tracker.lock() {
                            let _ = update_main_window_state_from_window(&state_window, &mut guard.0);
                            guard.1 = Some(Instant::now());
                            Some(guard.0)
                        } else {
                            None
                        };
                        if let Some(snapshot) = snapshot {
                            save_main_window_state(&state_data_dir, snapshot);
                        }
                    }
                    _ => {}
                });
            }

            let close_state = shutdown::install_close_handler(window.clone(), data_dir.clone());
            {
                use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
                use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

                let initial_tray_lang = read_saved_shell_language(&data_dir).unwrap_or_else(|| "zh-CN".to_string());
                let (show_label, quit_label) = tray_labels_for_language(&initial_tray_lang);
                let show_item = MenuItem::with_id(app, "tray_show", show_label, true, None::<&str>)?;
                let sep_item = PredefinedMenuItem::separator(app)?;
                let quit_item = MenuItem::with_id(app, "tray_quit", quit_label, true, None::<&str>)?;
                let tray_menu = Menu::with_items(app, &[&show_item, &sep_item, &quit_item])?;
                app.manage(TrayMenuState {
                    show_item: Mutex::new(show_item.clone()),
                    quit_item: Mutex::new(quit_item.clone()),
                });

                let menu_window = window.clone();
                let menu_sidecar = sidecar.clone();
                let menu_origin = origin.clone();
                let menu_close_state = Arc::clone(&close_state);
                let menu_window_state = Arc::clone(&persisted_window_state);
                let menu_data_dir = data_dir.clone();

                let click_window = window.clone();

                let mut tray_builder = TrayIconBuilder::with_id("mlionix-tray")
                    .tooltip("MlioNix")
                    .menu(&tray_menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(move |app_handle, event| match event.id().as_ref() {
                        "tray_show" => {
                            let _ = menu_window.unminimize();
                            let _ = menu_window.show();
                            let _ = menu_window.set_focus();
                        }
                        "tray_quit" => {
                            if let Ok(mut guard) = menu_window_state.lock() {
                                let _ = update_main_window_state_from_window(&menu_window, &mut guard.0);
                                save_main_window_state(&menu_data_dir, guard.0);
                            }
                            shutdown::request_real_exit(
                                app_handle.clone(),
                                menu_window.clone(),
                                menu_sidecar.clone(),
                                menu_origin.clone(),
                                Arc::clone(&menu_close_state),
                            );
                        }
                        _ => {}
                    })
                    .on_tray_icon_event(move |_tray, event| {
                        let should_reveal = matches!(
                            event,
                            TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                ..
                            } | TrayIconEvent::DoubleClick {
                                button: MouseButton::Left,
                                ..
                            }
                        );
                        if should_reveal {
                            let _ = click_window.unminimize();
                            let _ = click_window.show();
                            let _ = click_window.set_focus();
                        }
                    });
                let tray_icon = tauri::image::Image::new(include_bytes!("../icons/tray-32.rgba"), 32, 32);
                tray_builder = tray_builder.icon(tray_icon);
                let _tray = tray_builder.build(app)?;
            }
            if app.state::<RevealRequested>().0.load(Ordering::Acquire) {
                let _ = window.show();
                let _ = window.set_focus();
            } else if background {
                window.hide()?;
            }
            if let Err(error) = update_attempt::reconcile_after_startup(&data_dir, &update_relaunch)
            {
                eprintln!("MlioNix could not reconcile the previous update result: {error}");
            }
            startup_cleanup.disarm();
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("MlioNix desktop failed");

    let requested_exit_code = Arc::new(AtomicI32::new(0));
    let exit_code = Arc::clone(&requested_exit_code);
    app.run_return(move |app, event| match event {
        tauri::RunEvent::ExitRequested {
            code: Some(code), ..
        } => exit_code.store(code, Ordering::Release),
        tauri::RunEvent::Exit => {
            if let Some(runtime) = app.try_state::<runtime_descriptor::RuntimeDescriptorState>() {
                let _ = runtime.remove_owned();
            }
            if let Some(sidecar) = app.try_state::<sidecar::SidecarSupervisor>() {
                // Cmd+Q, the Dock's Quit and a Linux desktop session end the app without
                // a close request, so save sessions and close browsers here before the
                // sidecar stops.
                #[cfg(not(windows))]
                let _ = tauri::async_runtime::block_on(shutdown::graceful_sidecar_cleanup(
                    sidecar.inner(),
                ));
                let _ = sidecar.kill_owned();
            }
        }
        _ => {}
    });

    let exit_code = requested_exit_code.load(Ordering::Acquire);
    if exit_code != 0 {
        std::process::exit(exit_code);
    }
}

#[cfg(windows)]
fn apply_crisp_windows_window_icon(window: &tauri::WebviewWindow) {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, LoadImageW, SendMessageW, SetClassLongPtrW, GCLP_HICON, GCLP_HICONSM,
        ICON_BIG, ICON_SMALL, IMAGE_ICON, LR_DEFAULTCOLOR, SM_CXICON, SM_CXSMICON, WM_SETICON,
    };

    let Ok(raw_hwnd) = window.hwnd() else { return };
    let hwnd = HWND(raw_hwnd.0);
    unsafe {
        let Ok(hmod) = GetModuleHandleW(None) else { return };
        let hinst = HINSTANCE(hmod.0);
        let dpi = GetDpiForWindow(hwnd);
        let big_px = if dpi > 0 {
            GetSystemMetricsForDpi(SM_CXICON, dpi)
        } else {
            GetSystemMetrics(SM_CXICON)
        }
        .max(32);
        let small_px = if dpi > 0 {
            GetSystemMetricsForDpi(SM_CXSMICON, dpi)
        } else {
            GetSystemMetrics(SM_CXSMICON)
        }
        .max(16);

        let icon_res = PCWSTR(32512usize as *const u16);
        if let Ok(h_big) = LoadImageW(Some(hinst), icon_res, IMAGE_ICON, big_px, big_px, LR_DEFAULTCOLOR) {
            if !h_big.0.is_null() {
                SendMessageW(hwnd, WM_SETICON, Some(WPARAM(ICON_BIG as usize)), Some(LPARAM(h_big.0 as isize)));
                SetClassLongPtrW(hwnd, GCLP_HICON, h_big.0 as isize);
            }
        }
        if let Ok(h_small) = LoadImageW(Some(hinst), icon_res, IMAGE_ICON, small_px, small_px, LR_DEFAULTCOLOR) {
            if !h_small.0.is_null() {
                SendMessageW(hwnd, WM_SETICON, Some(WPARAM(ICON_SMALL as usize)), Some(LPARAM(h_small.0 as isize)));
                SetClassLongPtrW(hwnd, GCLP_HICONSM, h_small.0 as isize);
            }
        }
    }
}
