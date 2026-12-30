#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{Manager, RunEvent};

const SERVER_PORT: u16 = 47821;
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);

struct ServerProcess {
    child: Option<Child>,
    token: String,
    allow_exit: bool,
    activity: mpsc::Sender<()>,
}

impl ServerProcess {
    fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn ensure_started(&mut self) -> Result<(), String> {
        if let Some(child) = &mut self.child {
            if child.try_wait().map_err(|e| e.to_string())?.is_none() {
                return Ok(());
            }
        }
        // 休眠期间端口可能已被其它程序占用，先检查再启动，避免误连。
        TcpListener::bind(("127.0.0.1", SERVER_PORT))
            .map_err(|_| "本地端口 47821 不可用，请检查是否被占用")?;
        self.token = random_token(32);
        self.child = spawn_server(&self.token);
        let child = self.child.as_mut().ok_or("无法启动本地 FastBuild 服务")?;
        for _ in 0..60 {
            if child.try_wait().map_err(|e| e.to_string())?.is_some() {
                break;
            }
            if health(&self.token).is_some() {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(100));
        }
        self.stop();
        Err("本地服务启动失败，请检查端口 47821 是否被占用".into())
    }
}

#[derive(serde::Serialize)]
struct RuntimeOut {
    base: String,
    token: String,
}

/// sidecar 的访问 token：只通过 argv 交给自己刚启动的子进程。
/// 其它进程无法预知，因此即使抢占了本地端口也拿不到带 token 的请求。
fn random_token(len: usize) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos() as u64;
    let mut state = nanos ^ ((std::process::id() as u64) << 32) ^ 0x9E37_79B9_7F4A_7C15;
    const HEX: &[u8] = b"0123456789abcdef";
    let mut out = String::with_capacity(len);
    for _ in 0..len {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        out.push(HEX[(state & 0xF) as usize] as char);
    }
    out
}

/// 启动与主程序同目录的 Node sidecar；开发模式由 `npm run dev:all` 提供，这里不启动。
fn spawn_server(token: &str) -> Option<Child> {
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
        .arg(SERVER_PORT.to_string())
        .arg("--token")
        .arg(token)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()
}

// 健康检查失败时不能认定为空闲，避免误停仍在执行的部署。
fn health(token: &str) -> Option<bool> {
    let address = ([127, 0, 0, 1], SERVER_PORT).into();
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(250)).ok()?;
    stream
        .set_read_timeout(Some(Duration::from_millis(800)))
        .ok()?;
    let request = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{SERVER_PORT}\r\n\
         X-FastBuild-Token: {token}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = String::new();
    stream.take(8192).read_to_string(&mut response).ok()?;
    if !response.starts_with("HTTP/1.1 200 ") || !response.contains("\"app\":\"fastbuild\"") {
        return None;
    }
    Some(response.contains("\"idle\":true"))
}

#[tauri::command]
async fn fastbuild_runtime(app: tauri::AppHandle) -> Result<RuntimeOut, String> {
    // 冷启动在阻塞线程执行。并发请求共用同一个子进程，启动和回收互斥。
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Mutex<ServerProcess>>();
        let mut server = state.lock().map_err(|e| e.to_string())?;
        if !cfg!(debug_assertions) {
            server.ensure_started()?;
            let _ = server.activity.send(());
        }
        Ok(RuntimeOut {
            base: format!("http://127.0.0.1:{SERVER_PORT}"),
            token: server.token.clone(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fastbuild_visibility(
    state: tauri::State<'_, Mutex<ServerProcess>>,
    allow_exit: bool,
) -> Result<(), String> {
    let mut server = state.lock().map_err(|e| e.to_string())?;
    server.allow_exit = allow_exit;
    let _ = server.activity.send(());
    Ok(())
}

fn monitor_idle(app: tauri::AppHandle, activity: mpsc::Receiver<()>) {
    let state = app.state::<Mutex<ServerProcess>>();
    while activity.recv().is_ok() {
        loop {
            match activity.recv_timeout(IDLE_TIMEOUT) {
                Ok(()) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            // 仅用户主动最小化或隐藏时才退出。窗口被遮挡、切换焦点时保留界面。
            let hidden = app.get_webview_window("main").is_some_and(|window| {
                matches!(window.is_minimized(), Ok(true))
                    || matches!(window.is_visible(), Ok(false))
            });
            let Ok(mut server) = state.lock() else { return };
            if activity.try_recv().is_ok() {
                continue;
            }
            if let Some(child) = &mut server.child {
                if !matches!(child.try_wait(), Ok(Some(_))) && health(&server.token) != Some(true) {
                    continue;
                }
                server.stop();
            }
            if hidden && server.allow_exit {
                drop(server);
                app.exit(0);
                return;
            }
            break;
        }
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            fastbuild_runtime,
            fastbuild_visibility
        ])
        .setup(|app| {
            let (activity, receiver) = mpsc::channel();
            app.manage(Mutex::new(ServerProcess {
                child: None,
                token: String::new(),
                allow_exit: false,
                activity,
            }));
            if !cfg!(debug_assertions) {
                let handle = app.handle().clone();
                thread::spawn(move || monitor_idle(handle, receiver));
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build FastBuild");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Ok(mut server) = app_handle.state::<Mutex<ServerProcess>>().lock() {
                server.stop();
            }
        }
    });
}
