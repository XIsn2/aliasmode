use crate::sidecar::SidecarSupervisor;
use reqwest::{redirect::Policy, Client};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tauri::{webview::PageLoadEvent, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const TRAY_PREF_FILE: &str = "tray-close-pref.json";

#[derive(Default)]
pub(crate) struct CloseState {
    in_progress: AtomicBool,
    cleanup_started: AtomicBool,
    tray_prompt_open: AtomicBool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrayClosePref {
    suppress_close_to_tray_prompt: bool,
}

#[derive(Debug, Deserialize)]
struct Roster {
    profiles: Vec<RosterProfile>,
}

#[derive(Debug, Deserialize)]
struct RosterProfile {
    running: bool,
}

fn tray_pref_path(data_dir: &Path) -> PathBuf {
    data_dir.join(TRAY_PREF_FILE)
}

pub(crate) fn is_close_to_tray_prompt_suppressed(data_dir: &Path) -> bool {
    std::fs::read_to_string(tray_pref_path(data_dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<TrayClosePref>(&raw).ok())
        .map(|pref| pref.suppress_close_to_tray_prompt)
        .unwrap_or(false)
}

pub(crate) fn save_close_to_tray_prompt_suppressed(data_dir: &Path, suppressed: bool) {
    let pref = TrayClosePref {
        suppress_close_to_tray_prompt: suppressed,
    };
    if let Ok(json) = serde_json::to_string_pretty(&pref) {
        let _ = std::fs::create_dir_all(data_dir);
        let _ = std::fs::write(tray_pref_path(data_dir), json);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TrayPromptOutcome {
    confirmed: bool,
    dont_remind: bool,
}

#[cfg(windows)]
fn show_minimize_to_tray_dialog(window: &WebviewWindow) -> TrayPromptOutcome {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Controls::{
        TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TASKDIALOG_BUTTON,
        TDF_ALLOW_DIALOG_CANCELLATION, TDF_POSITION_RELATIVE_TO_WINDOW, TDF_USE_COMMAND_LINKS,
        TD_INFORMATION_ICON,
    };

    const BTN_CONFIRM: i32 = 101;
    const BTN_CANCEL: i32 = 102;

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    let hwnd_owner = window
        .hwnd()
        .ok()
        .map(|h| HWND(h.0 as *mut _))
        .unwrap_or(HWND(std::ptr::null_mut()));

    let title = to_wide("MlioNix");
    let content = to_wide("关闭后程序不会退出，而是最小化到系统托盘区，可以快速唤醒~");
    let confirm_text = to_wide("确定");
    let cancel_text = to_wide("取消");
    let verify_text = to_wide("不再提醒");

    let buttons = [
        TASKDIALOG_BUTTON {
            nButtonID: BTN_CONFIRM,
            pszButtonText: PCWSTR(confirm_text.as_ptr()),
        },
        TASKDIALOG_BUTTON {
            nButtonID: BTN_CANCEL,
            pszButtonText: PCWSTR(cancel_text.as_ptr()),
        },
    ];

    let mut config = TASKDIALOGCONFIG::default();
    config.cbSize = std::mem::size_of::<TASKDIALOGCONFIG>() as u32;
    config.hwndParent = hwnd_owner;
    config.dwFlags =
        TDF_USE_COMMAND_LINKS | TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW;
    config.pszWindowTitle = PCWSTR(title.as_ptr());
    config.Anonymous1 = TASKDIALOGCONFIG_0 {
        pszMainIcon: TD_INFORMATION_ICON,
    };
    config.pszContent = PCWSTR(content.as_ptr());
    config.cButtons = buttons.len() as u32;
    config.pButtons = buttons.as_ptr();
    config.nDefaultButton = BTN_CONFIRM;
    config.pszVerificationText = PCWSTR(verify_text.as_ptr());

    let mut pressed_button: i32 = 0;
    let mut verification_checked = windows::core::BOOL(0);

    let hr = unsafe {
        TaskDialogIndirect(
            &config,
            Some(&mut pressed_button),
            None,
            Some(&mut verification_checked),
        )
    };

    if hr.is_ok() {
        TrayPromptOutcome {
            confirmed: pressed_button == BTN_CONFIRM,
            dont_remind: verification_checked.as_bool(),
        }
    } else {
        // Safe fallback if TaskDialogIndirect fails for any unexpected OS reason: minimize directly
        TrayPromptOutcome {
            confirmed: true,
            dont_remind: false,
        }
    }
}

#[cfg(not(windows))]
fn show_minimize_to_tray_dialog(_window: &WebviewWindow) -> TrayPromptOutcome {
    TrayPromptOutcome {
        confirmed: true,
        dont_remind: false,
    }
}

#[derive(Debug, Deserialize)]
struct WorkspaceCounts {
    ok: bool,
    main: WorkspaceCountBucket,
    temp: WorkspaceCountBucket,
}

#[derive(Debug, Deserialize)]
struct WorkspaceCountBucket {
    running: usize,
}

async fn active_browser_count(origin: &str) -> Result<usize, String> {
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|error| error.to_string())?;
    if let Ok(resp) = client
        .get(format!("{origin}/ui/api/workspace-counts"))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(bytes) = resp.bytes().await {
                if bytes.len() <= 64 * 1024 {
                    if let Ok(counts) = serde_json::from_slice::<WorkspaceCounts>(&bytes) {
                        if counts.ok {
                            return Ok(counts.main.running + counts.temp.running);
                        }
                    }
                }
            }
        }
    }
    let response = client
        .get(format!("{origin}/ui/api/profiles"))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() || response.content_length().unwrap_or(0) > 2 * 1024 * 1024 {
        return Err("profile activity is unavailable".to_owned());
    }
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    if bytes.len() > 2 * 1024 * 1024 {
        return Err("profile activity is unavailable".to_owned());
    }
    let roster: Roster =
        serde_json::from_slice(&bytes).map_err(|_| "profile activity is unavailable".to_owned())?;
    Ok(roster
        .profiles
        .iter()
        .filter(|profile| profile.running)
        .count())
}

#[derive(Clone, Copy)]
enum CleanupAction {
    Exit,
    Restart,
}

pub(crate) async fn graceful_sidecar_cleanup(sidecar: &SidecarSupervisor) -> Result<(), String> {
    sidecar.request_shutdown()?;
    sidecar.wait_for_shutdown().await
}

pub(crate) fn exit_after_cleanup_failure(
    app: AppHandle,
    sidecar: &SidecarSupervisor,
    error: String,
) {
    exit_after_cleanup_failure_message(
        app,
        sidecar,
        "MlioNix 退出失败",
        format!("MlioNix 无法确认浏览器已安全关闭。{error}"),
    );
}

pub(crate) fn exit_after_update_cleanup_failure(
    app: AppHandle,
    sidecar: &SidecarSupervisor,
    error: String,
) {
    exit_after_cleanup_failure_message(
        app,
        sidecar,
        "MlioNix 更新未安装",
        format!(
            "MlioNix 无法确认浏览器已安全关闭，因此未安装本次更新。当前版本保持不变。{error}"
        ),
    );
}

fn exit_after_cleanup_failure_message(
    app: AppHandle,
    sidecar: &SidecarSupervisor,
    title: &str,
    message: String,
) {
    let _ = sidecar.kill_owned();
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::Ok)
        .show(move |_| app.exit(1));
}

fn finish_after_cleanup(
    app: AppHandle,
    window: WebviewWindow,
    sidecar: SidecarSupervisor,
    action: CleanupAction,
) {
    let _ = window.hide();
    tauri::async_runtime::spawn(async move {
        match action {
            CleanupAction::Exit => {
                let _ = tokio::time::timeout(
                    Duration::from_secs(25),
                    graceful_sidecar_cleanup(&sidecar),
                )
                .await;
                let _ = sidecar.kill_owned();
                app.exit(0);
            }
            CleanupAction::Restart => match graceful_sidecar_cleanup(&sidecar).await {
                Ok(()) => app.request_restart(),
                Err(error) => exit_after_cleanup_failure(app, &sidecar, error),
            },
        }
    });
}

#[tauri::command]
pub fn restart_after_mode_change(
    app: AppHandle,
    window: WebviewWindow,
    sidecar: tauri::State<'_, SidecarSupervisor>,
) {
    finish_after_cleanup(app, window, sidecar.inner().clone(), CleanupAction::Restart);
}

fn ask_to_close_fallback_dialog(
    app: AppHandle,
    window: WebviewWindow,
    sidecar: SidecarSupervisor,
    state: Arc<CloseState>,
    active: Result<usize, String>,
) {
    let message = match active {
        Ok(count) => format!(
            "当前有 {count} 个浏览器环境正在运行。MlioNix 将在退出前保存会话状态并关闭浏览器。"
        ),
        Err(_) => "无法确认浏览器运行状态。MlioNix 将在退出前保存会话状态并关闭所有正在运行的浏览器。".to_owned(),
    };
    app.dialog()
        .message(message)
        .title("关闭 MlioNix？")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNo)
        .show(move |confirmed| {
            if confirmed {
                state.cleanup_started.store(true, Ordering::Release);
                finish_after_cleanup(app, window, sidecar, CleanupAction::Exit);
            } else {
                state.in_progress.store(false, Ordering::Release);
            }
        });
}

#[cfg(windows)]
fn play_warning_alert_sound() {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBeep(u_type: u32) -> i32;
    }
    const MB_ICONEXCLAMATION: u32 = 0x00000030;
    unsafe {
        let _ = MessageBeep(MB_ICONEXCLAMATION);
    }
}

fn ask_to_close(
    app: AppHandle,
    window: WebviewWindow,
    sidecar: SidecarSupervisor,
    state: Arc<CloseState>,
    active: Result<usize, String>,
) {
    let app_main = app.clone();
    let dispatch_state = Arc::clone(&state);
    if app
        .run_on_main_thread(move || {
            if let Some(existing) = app_main.get_webview_window("quit-confirm") {
                #[cfg(windows)]
                play_warning_alert_sound();
                let _ = existing.unminimize();
                let _ = existing.show();
                let _ = existing.set_focus();
                return;
            }

            let query = match &active {
                Ok(count) if *count > 0 => format!("count={count}"),
                _ => "count=unknown".to_owned(),
            };
            let decided = Arc::new(AtomicBool::new(false));
            let beeped = Arc::new(AtomicBool::new(false));
            let load_beeped = Arc::clone(&beeped);
            let nav_decided = Arc::clone(&decided);
            let nav_app = app_main.clone();
            let nav_window = window.clone();
            let nav_sidecar = sidecar.clone();
            let nav_state = Arc::clone(&state);

            let builder = WebviewWindowBuilder::new(
                &app_main,
                "quit-confirm",
                WebviewUrl::App(format!("quit-confirm.html?{query}").into()),
            )
            .title("退出 MlioNix")
            .inner_size(380.0, 134.0)
            .resizable(false)
            .minimizable(false)
            .maximizable(false)
            .decorations(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .center()
            .visible(false)
            .on_page_load(move |win, payload| {
                if matches!(payload.event(), PageLoadEvent::Finished) {
                    let _ = win.show();
                    let _ = win.set_focus();
                    #[cfg(windows)]
                    if !load_beeped.swap(true, Ordering::AcqRel) {
                        play_warning_alert_sound();
                    }
                }
            })
            .on_navigation(move |url| {
                if url.scheme() == "mlionix-quit" {
                    if !nav_decided.swap(true, Ordering::AcqRel) {
                        let confirmed = url.host_str() == Some("confirm");
                        if let Some(dlg) = nav_app.get_webview_window("quit-confirm") {
                            let _ = dlg.destroy();
                        }
                        if confirmed {
                            nav_state.cleanup_started.store(true, Ordering::Release);
                            finish_after_cleanup(
                                nav_app.clone(),
                                nav_window.clone(),
                                nav_sidecar.clone(),
                                CleanupAction::Exit,
                            );
                        } else {
                            nav_state.in_progress.store(false, Ordering::Release);
                        }
                    }
                    return false;
                }
                let is_quit_page = matches!(url.scheme(), "tauri" | "http" | "https")
                    && url.host_str() == Some("tauri.localhost")
                    && url.path() == "/quit-confirm.html";
                is_quit_page || url.as_str().starts_with("tauri://")
            });

            match builder.build() {
                Ok(dlg) => {
                    let close_decided = Arc::clone(&decided);
                    let close_state = Arc::clone(&state);
                    dlg.on_window_event(move |event| {
                        if matches!(event, WindowEvent::Destroyed)
                            && !close_decided.swap(true, Ordering::AcqRel)
                        {
                            close_state.in_progress.store(false, Ordering::Release);
                        }
                    });
                }
                Err(_) => {
                    ask_to_close_fallback_dialog(
                        app_main,
                        window,
                        sidecar,
                        state,
                        active,
                    );
                }
            }
        })
        .is_err()
    {
        dispatch_state.in_progress.store(false, Ordering::Release);
    }
}

/// Triggered ONLY by explicit "退出 MlioNix" from the system tray menu.
pub(crate) fn request_real_exit(
    app: AppHandle,
    window: WebviewWindow,
    sidecar: SidecarSupervisor,
    origin: String,
    state: Arc<CloseState>,
) {
    if state.cleanup_started.load(Ordering::Acquire) {
        // Explicit second Tray -> Quit while cleanup is already running: force terminate immediately.
        let _ = sidecar.kill_owned();
        app.exit(0);
        return;
    }
    if state.in_progress.swap(true, Ordering::AcqRel) {
        let app_focus = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(existing) = app_focus.get_webview_window("quit-confirm") {
                let _ = existing.unminimize();
                let _ = existing.show();
                let _ = existing.set_focus();
            }
        });
        return;
    }
    tauri::async_runtime::spawn(async move {
        let active = active_browser_count(&origin).await;
        if matches!(active, Ok(0)) {
            state.cleanup_started.store(true, Ordering::Release);
            finish_after_cleanup(app, window, sidecar, CleanupAction::Exit);
        } else {
            ask_to_close(app, window, sidecar, state, active);
        }
    });
}

pub(crate) fn install_close_handler(
    window: WebviewWindow,
    data_dir: PathBuf,
) -> Arc<CloseState> {
    let state = Arc::new(CloseState::default());
    let handler_state = Arc::clone(&state);
    let handler_window = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            if handler_state.in_progress.load(Ordering::Acquire) {
                return;
            }
            if is_close_to_tray_prompt_suppressed(&data_dir) {
                let _ = handler_window.hide();
                return;
            }
            if handler_state.tray_prompt_open.swap(true, Ordering::AcqRel) {
                return;
            }
            let win = handler_window.clone();
            let dir = data_dir.clone();
            let st = Arc::clone(&handler_state);
            std::thread::spawn(move || {
                let outcome = show_minimize_to_tray_dialog(&win);
                st.tray_prompt_open.store(false, Ordering::Release);
                if outcome.confirmed {
                    if outcome.dont_remind {
                        save_close_to_tray_prompt_suppressed(&dir, true);
                    }
                    let _ = win.hide();
                }
            });
        }
    });
    state
}

#[cfg(test)]
mod tests {
    use super::{
        is_close_to_tray_prompt_suppressed, save_close_to_tray_prompt_suppressed, Roster,
        RosterProfile,
    };

    #[test]
    fn counts_only_active_roster_entries() {
        let roster = Roster {
            profiles: vec![
                RosterProfile { running: true },
                RosterProfile { running: false },
                RosterProfile { running: true },
            ],
        };
        assert_eq!(
            roster
                .profiles
                .iter()
                .filter(|profile| profile.running)
                .count(),
            2
        );
    }

    #[test]
    fn persists_close_to_tray_suppression_flag() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(!is_close_to_tray_prompt_suppressed(tmp.path()));
        save_close_to_tray_prompt_suppressed(tmp.path(), true);
        assert!(is_close_to_tray_prompt_suppressed(tmp.path()));
        save_close_to_tray_prompt_suppressed(tmp.path(), false);
        assert!(!is_close_to_tray_prompt_suppressed(tmp.path()));
    }
}
