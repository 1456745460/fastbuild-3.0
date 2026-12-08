#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{Manager, RunEvent};

const SERVER_PORT: u16 = 47821;

struct ServerProcess(Mutex<Option<Child>>);

struct RuntimeInfo {
    base: String,
    token: String,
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

/// 只认带本次 token 的 sidecar：不再用“端口能连上”判断服务是否就绪。
fn wait_for_server(token: &str) -> bool {
    let address = match format!("127.0.0.1:{SERVER_PORT}").parse() {
        Ok(address) => address,
        Err(_) => return false,
    };
    for _ in 0..60 {
        if let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(250)) {
            let request = format!(
                "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{SERVER_PORT}\r\n\
                 X-FastBuild-Token: {token}\r\nConnection: close\r\n\r\n"
            );
            if stream.write_all(request.as_bytes()).is_ok() {
                let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
                let mut response = String::new();
                if stream.read_to_string(&mut response).is_ok()
                    && response.contains("\"app\":\"fastbuild\"")
                {
                    return true;
                }
            }
        }
        thread::sleep(Duration::from_millis(150));
    }
    false
}

#[tauri::command]
fn fastbuild_runtime(state: tauri::State<'_, RuntimeInfo>) -> RuntimeOut {
    RuntimeOut {
        base: state.base.clone(),
        token: state.token.clone(),
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![fastbuild_runtime])
        .setup(|app| {
            let token = random_token(32);
            let child = if cfg!(debug_assertions) {
                None
            } else {
                spawn_server(&token)
            };
            app.manage(ServerProcess(Mutex::new(child)));
            app.manage(RuntimeInfo {
                base: format!("http://127.0.0.1:{SERVER_PORT}"),
                token: token.clone(),
            });
            if !cfg!(debug_assertions) {
                thread::spawn(move || {
                    if !wait_for_server(&token) {
                        eprintln!("[fastbuild] 本地服务未在预期时间内就绪，请查看系统日志后重试");
                    }
                });
            }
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
