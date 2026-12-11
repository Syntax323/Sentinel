// No extra console window on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use wallet_core::{Account, Block, NewWords, Price, Result, SendRequest, SendResult, Wallet};
use zeroize::Zeroizing;

const AUTO_LOCK: Duration = Duration::from_secs(5 * 60);
/// Longer during setup, because writing down 12 words takes a while.
const SETUP_LIMIT: Duration = Duration::from_secs(15 * 60);
const MIN_READ: Duration = Duration::from_secs(1);

struct Activity(Mutex<Instant>);

impl Activity {
    fn touch(&self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
    }
    fn idle(&self) -> Duration {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).elapsed()
    }
}

/// A native dialog, so no code in the page can skip or fake it.
/// Esc and the close button cancel. Enter would press the first button, so an answer
/// that comes too fast to have been read (a double-tapped Enter) also counts as no.
///
/// Do not swap the buttons to make Cancel the default: tauri-plugin-dialog reports Esc
/// as the second button, which would turn Esc into "Send".
fn ask(window: &WebviewWindow, title: &str, text: String, yes: &str) -> Result<bool> {
    let shown = Instant::now();
    let agreed = window
        .dialog()
        .message(text)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .parent(window)
        .buttons(MessageDialogButtons::OkCancelCustom(yes.into(), "Cancel".into()))
        .blocking_show();
    if agreed && shown.elapsed() < MIN_READ {
        return Err("That was confirmed too quickly to have been read, so nothing was done. Try again.".into());
    }
    Ok(agreed)
}

/// How long since the keyboard or mouse was last used anywhere on this PC. Comes from Windows itself,
/// so code in the page cannot fake it (unlike the "touch" activity signal).
#[cfg(windows)]
#[allow(unsafe_code)]
fn system_idle() -> Option<Duration> {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: info is a correctly sized LASTINPUTINFO that lives for the whole call.
    if unsafe { GetLastInputInfo(&mut info) } == 0 {
        return None;
    }
    // SAFETY: GetTickCount takes no arguments and cannot fail.
    let now = unsafe { GetTickCount() };
    Some(Duration::from_millis(u64::from(now.wrapping_sub(info.dwTime))))
}

#[cfg(not(windows))]
fn system_idle() -> Option<Duration> {
    None
}

fn lock_now(app: &AppHandle) {
    app.state::<Wallet>().lock();
    let _ = app.emit("locked", ());
}

// "async" keeps slow work (password hashing, network) off the window's thread.

#[tauri::command(async)]
fn state(w: State<Wallet>) -> wallet_core::State {
    w.state()
}

#[tauri::command(async)]
fn touch(a: State<Activity>) {
    a.touch();
}

#[tauri::command(async)]
fn begin_import(w: State<Wallet>, phrase: String) -> Result<Vec<Account>> {
    w.begin_import(&Zeroizing::new(phrase))
}

#[tauri::command(async)]
fn draft_accounts(w: State<Wallet>, start: u32) -> Result<Vec<Account>> {
    w.draft_accounts(start)
}

#[tauri::command(async)]
fn cancel_setup(w: State<Wallet>) {
    w.cancel_setup();
}

#[tauri::command(async)]
fn begin_create(w: State<Wallet>) -> Result<NewWords> {
    w.begin_create()
}

#[tauri::command(async)]
fn created_words(w: State<Wallet>) -> Result<NewWords> {
    w.created_words()
}

#[tauri::command(async)]
fn confirm_backup(w: State<Wallet>, answers: Vec<String>) -> Result<Vec<Account>> {
    w.confirm_backup(&Zeroizing::new(answers))
}

#[tauri::command(async)]
fn finish_setup(window: WebviewWindow, w: State<Wallet>, a: State<Activity>, index: u32, password: String) -> Result<wallet_core::State> {
    a.touch();
    let s = w.finish_setup(index, &Zeroizing::new(password))?;
    let _ = window.set_content_protected(false);
    Ok(s)
}

#[tauri::command(async)]
fn unlock(w: State<Wallet>, a: State<Activity>, password: String) -> Result<wallet_core::State> {
    a.touch();
    w.unlock(&Zeroizing::new(password))
}

#[tauri::command(async)]
fn lock(app: AppHandle) {
    lock_now(&app);
}

#[tauri::command(async)]
fn balance(w: State<Wallet>, network: String) -> Result<String> {
    w.balance(&network)
}

#[tauri::command(async)]
fn eth_price(w: State<Wallet>, network: String) -> Result<Option<Price>> {
    w.eth_price(&network)
}

#[tauri::command(async)]
fn latest_block(w: State<Wallet>, network: String) -> Result<Block> {
    w.latest_block(&network)
}

#[tauri::command(async)]
fn tx_status(w: State<Wallet>, network: String, hash: String) -> Result<&'static str> {
    w.tx_status(&network, &hash)
}

#[tauri::command(async)]
fn copy_address(app: AppHandle, w: State<Wallet>) -> Result<()> {
    let address = w.state().address.ok_or("The wallet is locked.")?;
    app.clipboard().write_text(address).map_err(|e| format!("Could not copy. {e}"))
}

#[tauri::command(async)]
fn open_explorer(app: AppHandle, w: State<Wallet>, network: String, kind: String, id: String) -> Result<()> {
    let url = w.explorer_url(&network, &kind, &id)?;
    app.opener().open_url(url, None::<&str>).map_err(|e| format!("Could not open your browser. {e}"))
}

#[tauri::command(async)]
fn send(window: WebviewWindow, w: State<Wallet>, request: SendRequest) -> Result<SendResult> {
    let q = w.prepare_send(&request)?;
    let mut text = format!(
        "Send {} {s}?\n\nTo:\n{}\n\nNetwork: {}\n\nNetwork fee: up to {} {s}\n\nMost you can spend: {} {s}",
        q.amount, q.to, q.network, q.max_fee, q.max_total, s = q.symbol
    );
    for warning in &q.warnings {
        text.push_str(&format!("\n\nWARNING: {warning}"));
    }
    text.push_str("\n\nCheck the whole address. This cannot be undone.");
    match ask(&window, "Confirm transaction", text, "Send") {
        Ok(true) => w.confirm_send(q.id),
        other => {
            w.cancel_send();
            other.map(|_| SendResult { status: "cancelled", hash: None })
        }
    }
}

#[tauri::command(async)]
fn forget(window: WebviewWindow, w: State<Wallet>) -> Result<bool> {
    let text = "Remove this wallet from this PC?\n\nYour ETH stays on the blockchain, but you will need your recovery phrase to get back in. If you do not have it written down, press Cancel.";
    if !ask(&window, "Remove wallet", text.into(), "Remove")? {
        return Ok(false);
    }
    w.forget()?;
    let _ = window.set_content_protected(true);
    Ok(true)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let file = wallet_core::vault_path(&app.path().data_dir()?);
            let wallet = Wallet::new(file, wallet_core::default_networks());
            let setting_up = !wallet.state().has_wallet;
            app.manage(wallet);
            app.manage(Activity(Mutex::new(Instant::now())));

            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Sentinel")
                .inner_size(1080.0, 680.0)
                .min_inner_size(900.0, 600.0)
                .background_color(tauri::window::Color(13, 11, 16, 255))
                // Hide from screenshots and screen sharing while a phrase is typed or shown.
                .content_protected(setting_up)
                // Keep nothing the page sees: no history, cache or form data on disk.
                .incognito(true)
                .general_autofill_enabled(false)
                // The page may never leave the app's own files.
                .on_navigation(|url| {
                    let dev_server = tauri::is_dev() && url.host_str() == Some("127.0.0.1");
                    let app_files = match url.scheme() {
                        "tauri" => url.host_str() == Some("localhost"),
                        "http" | "https" => url.host_str() == Some("tauri.localhost"),
                        _ => false,
                    };
                    app_files || dev_server
                })
                .build()?;

            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                const TICK: Duration = Duration::from_secs(5);
                let before = SystemTime::now();
                std::thread::sleep(TICK);
                // A big jump in the clock means the PC was asleep.
                let slept = before.elapsed().map_or(true, |d| d > TICK * 6);
                // The quieter of the two: no use of this app, or no keyboard or mouse use at all.
                let idle = handle.state::<Activity>().idle().max(system_idle().unwrap_or_default());
                let wallet = handle.state::<Wallet>();
                if slept || (wallet.state().unlocked && idle >= AUTO_LOCK) || (wallet.setting_up() && idle >= SETUP_LIMIT) {
                    lock_now(&handle);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            state, touch, begin_import, draft_accounts, cancel_setup, begin_create, created_words, confirm_backup,
            finish_setup, unlock, lock, balance, eth_price, latest_block, tx_status, copy_address, open_explorer, send, forget
        ])
        .run(tauri::generate_context!())
        .expect("could not start Sentinel");
}
