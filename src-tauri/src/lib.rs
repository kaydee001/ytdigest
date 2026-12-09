//! Starts the Python engine (sidecar), hands its port + token to the UI, stops it on exit.
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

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
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(EngineState::default())
        .invoke_handler(tauri::generate_handler![engine])
        .setup(|app| {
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
