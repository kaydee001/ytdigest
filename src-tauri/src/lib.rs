//! Starts the Python engine (sidecar), hands its port + token to the UI, stops it on exit.
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// When the paste box last hid itself on losing focus: clicking the tray icon to close it
/// takes focus first, and that click must not open it straight back up.
static MINI_BLURRED: Mutex<Option<Instant>> = Mutex::new(None);
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

#[derive(Clone, serde::Serialize)]
struct Engine {
    port: u16,
    token: String,
}

#[derive(Default)]
struct EngineState {
    ready: Mutex<Option<Result<Engine, String>>>, // None while starting
    child: Mutex<Option<Child>>,
}

/// The UI polls this until the engine is up (Ok(Some)), or failed to start (Err).
#[tauri::command]
fn engine(state: tauri::State<EngineState>) -> Result<Option<Engine>, String> {
    state.ready.lock().unwrap().clone().transpose()
}

/// The UI keeps the tray icon's hover text up to date.
#[tauri::command]
fn set_status(app: AppHandle, text: String) {
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(text));
    }
}

/// The paste box hides as soon as its page loses focus (the window event alone can come late).
#[tauri::command]
fn hide_mini(app: AppHandle) {
    *MINI_BLURRED.lock().unwrap() = Some(Instant::now());
    if let Some(w) = app.get_webview_window("mini") {
        let _ = w.hide();
    }
}

/// The paste box's "Open YT Digest" button.
#[tauri::command]
fn open_main(app: AppHandle) {
    show(&app, "main");
}

/// The paste box grows with its content (the playlist options), keeping its bottom edge where it was.
#[tauri::command]
fn fit_mini(app: AppHandle, height: f64) {
    let Some(w) = app.get_webview_window("mini") else { return };
    let (Ok(before), Ok(pos)) = (w.outer_size(), w.outer_position()) else { return };
    let _ = w.set_size(tauri::LogicalSize::new(440.0, height));
    let Ok(after) = w.outer_size() else { return };
    let _ = w.set_position(tauri::PhysicalPosition::new(pos.x, (pos.y + before.height as i32 - after.height as i32).max(0)));
}

fn show(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Show the small paste box just above (or below, for a top taskbar) the tray icon.
fn toggle_mini(app: &AppHandle, rect: tauri::Rect) {
    let Some(w) = app.get_webview_window("mini") else { return };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        return;
    }
    if MINI_BLURRED.lock().unwrap().is_some_and(|t| t.elapsed() < Duration::from_millis(300)) {
        return;
    }
    let scale = w.scale_factor().unwrap_or(1.0);
    let (pos, size) = (rect.position.to_physical::<f64>(scale), rect.size.to_physical::<f64>(scale));
    let win = w.outer_size().unwrap_or_default();
    let (ww, wh) = (win.width as f64, win.height as f64);
    let mut y = pos.y - wh - 8.0;
    if y < 0.0 {
        y = pos.y + size.height + 8.0;
    }
    let mut x = (pos.x + size.width / 2.0 - ww / 2.0).max(0.0);
    if let Ok(Some(m)) = w.monitor_from_point(pos.x, pos.y) {
        x = x.min(m.position().x as f64 + m.size().width as f64 - ww);  // keep it on screen near the right edge
    }
    let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    show(app, "mini");
}

fn start_engine(data_dir: &Path) -> Result<(Child, Engine), String> {
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let mut cmd = if cfg!(debug_assertions) {
        // dev: run the script from the project's venv, so engine changes need no rebuild
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut c = Command::new(root.join("../.venv/Scripts/python.exe"));
        c.arg(root.join("engine/engine.py"));
        c
    } else {
        // release: the PyInstaller build that Tauri installs next to this exe
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        Command::new(exe.with_file_name("ytdigest-engine.exe"))
    };
    let log = OpenOptions::new().create(true).append(true).open(data_dir.join("engine.log")).map_err(|e| e.to_string())?;
    cmd.arg(data_dir)
        .stdin(Stdio::piped()) // kept open while the app runs; the engine exits when it closes
        .stdout(Stdio::piped())
        .stderr(log.try_clone().map_err(|e| e.to_string())?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console popping up
    }
    let mut child = cmd.spawn().map_err(|e| format!("Couldn't start the engine: {e}"))?;
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    while out.read_line(&mut line).map_err(|e| e.to_string())? > 0 {
        if let ["READY", port, token] = line.split_whitespace().collect::<Vec<_>>()[..] {
            let engine = Engine { port: port.parse().map_err(|_| "bad port")?, token: token.into() };
            // keep draining stdout into the log, or the engine blocks once the pipe fills up
            std::thread::spawn(move || {
                let mut log = log;
                let _ = std::io::copy(&mut out, &mut log);
            });
            return Ok((child, engine));
        }
        line.clear();
    }
    let _ = child.kill();
    Err(format!("The engine stopped while starting. See {}", data_dir.join("engine.log").display()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // opening the app again while it sits in the tray shows it, instead of a second engine on the same database
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app, "main")))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(EngineState::default())
        .invoke_handler(tauri::generate_handler![engine, set_status, open_main, fit_mini, hide_mini])
        .on_window_event(|w, e| match e {
            // closing the main window keeps the app running in the tray; Quit is in the tray menu
            WindowEvent::CloseRequested { api, .. } if w.label() == "main" => {
                api.prevent_close();
                let _ = w.hide();
            }
            WindowEvent::Focused(false) if w.label() == "mini" => {
                *MINI_BLURRED.lock().unwrap() = Some(Instant::now());
                let _ = w.hide();
            }
            _ => {}
        })
        .setup(|app| {
            let open = MenuItem::with_id(app, "open", "Open YT Digest", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("YT Digest")
                .menu(&Menu::with_items(app, &[&open, &quit])?)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "open" => show(app, "main"),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| match e {
                    TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } => {
                        toggle_mini(tray.app_handle(), rect)
                    }
                    TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => {
                        if let Some(w) = tray.app_handle().get_webview_window("mini") {
                            let _ = w.hide();
                        }
                        show(tray.app_handle(), "main");
                    }
                    _ => {}
                })
                .build(app)?;
            // started with Windows (--tray): stay hidden in the tray
            if !std::env::args().any(|a| a == "--tray") {
                show(app.handle(), "main");
            }
            let handle = app.handle().clone();
            // dev builds only: YTDIGEST_DATA points at a scratch folder, so testing doesn't touch your real data
            let data_dir = match std::env::var_os("YTDIGEST_DATA") {
                Some(d) if cfg!(debug_assertions) => std::path::PathBuf::from(d),
                _ => app.path().app_data_dir()?,
            };
            std::thread::spawn(move || {
                let state = handle.state::<EngineState>();
                let result = start_engine(&data_dir).map(|(child, engine)| {
                    *state.child.lock().unwrap() = Some(child);
                    engine
                });
                *state.ready.lock().unwrap() = Some(result);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|handle, event| {
            if let RunEvent::Exit = event {
                if let Some(mut child) = handle.state::<EngineState>().child.lock().unwrap().take() {
                    let _ = child.kill();
                }
            }
        });
}
