#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{Manager, RunEvent};

struct ServerProcess(Mutex<Option<Child>>);

fn server_is_running() -> bool {
    match "127.0.0.1:47821".parse() {
        Ok(address) => TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_ok(),
        Err(_) => false,
    }
}

/// 启动与主程序同目录的 Node sidecar；已有实例时复用它，开发模式由 Vite 代理。
fn spawn_server() -> Option<Child> {
    if server_is_running() {
        return None;
    }
    let executable = std::env::current_exe().ok()?;
    let directory = executable.parent()?;
    let candidates = [
        directory.join("fastbuild-server"),
        directory.join("../Resources/fastbuild-server"),
    ];
    let server = candidates.iter().find(|candidate| candidate.exists())?;
    Command::new(server)
        .arg("--sidecar")
        .arg("--port")
        .arg("47821")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            #[cfg(not(debug_assertions))]
            app.manage(ServerProcess(Mutex::new(spawn_server())));
            #[cfg(debug_assertions)]
            app.manage(ServerProcess(Mutex::new(None)));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build FastBuild");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<ServerProcess>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }
    });
}
