//! Mascote desktop shell.
//!
//! A native window (WebView2 on Windows, WebKit on macOS) that opens the company's Mascote server.
//! Security model:
//! - Only the bundled setup page can call the app's commands; the remote server gets no IPC access
//!   (no `remote` capability, and every command re-checks the caller's URL).
//! - The window only navigates inside the configured server's origin (and back to the setup page);
//!   any other link opens in the system browser.
//! - Only https:// servers are accepted (http:// only for localhost, for development).

use std::{fs, path::PathBuf, sync::Mutex};

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Manager, State, Url, Webview, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;

#[derive(Default)]
struct AppState {
    server: Mutex<Option<Url>>,
    setup_url: Mutex<Option<Url>>,
}

/// Normalizes and validates a server address. Returns the origin (scheme://host[:port]/).
pub fn validate_server(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "Endereço inválido.".to_string())?;
    let host = url.host_str().ok_or("O endereço precisa ter um servidor.")?;
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return Err("Use um endereço https:// (http:// só para localhost).".into()),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("O endereço não pode conter usuário ou senha.".into());
    }
    let mut origin = url.clone();
    origin.set_path("/");
    origin.set_query(None);
    origin.set_fragment(None);
    Ok(origin)
}

fn is_setup_page(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default()
}

fn config_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("servidor.json"))
}

fn load_server(app: &AppHandle) -> Option<Url> {
    let raw = fs::read_to_string(config_file(app)?).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    validate_server(v.get("url")?.as_str()?).ok()
}

fn save_server(app: &AppHandle, url: &Url) -> Result<(), String> {
    let path = config_file(app).ok_or("Pasta de configuração indisponível.")?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("Não foi possível salvar: {e}"))?;
    }
    fs::write(&path, serde_json::json!({ "url": url.as_str() }).to_string())
        .map_err(|e| format!("Não foi possível salvar: {e}"))
}

fn require_setup_page(webview: &Webview) -> Result<(), String> {
    match webview.url() {
        Ok(u) if is_setup_page(&u) => Ok(()),
        _ => Err("não permitido".into()),
    }
}

#[tauri::command]
fn get_server(webview: Webview, state: State<'_, AppState>) -> Result<Option<String>, String> {
    require_setup_page(&webview)?;
    Ok(state.server.lock().unwrap().as_ref().map(|u| u.to_string()))
}

#[tauri::command]
fn set_server(webview: Webview, app: AppHandle, state: State<'_, AppState>, url: String) -> Result<(), String> {
    require_setup_page(&webview)?;
    let origin = validate_server(&url)?;
    save_server(&app, &origin)?;
    *state.server.lock().unwrap() = Some(origin.clone());
    let window = app.get_webview_window("main").ok_or("janela não encontrada")?;
    window.navigate(origin).map_err(|e| e.to_string())
}

fn open_setup(app: &AppHandle) {
    let state = app.state::<AppState>();
    let setup = state.setup_url.lock().unwrap().clone();
    if let (Some(mut url), Some(window)) = (setup, app.get_webview_window("main")) {
        url.set_query(Some("trocar=1"));
        let _ = window.navigate(url);
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let change = MenuItem::with_id(app, "trocar", "Trocar servidor…", true, Some("CmdOrCtrl+Shift+S"))?;
    let reload = MenuItem::with_id(app, "recarregar", "Recarregar", true, Some("CmdOrCtrl+R"))?;
    let app_menu = Submenu::with_items(
        app,
        "Mascote",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("Sobre o Mascote"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &change,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::quit(app, Some("Sair do Mascote"))?,
        ],
    )?;
    // The Edit menu is what makes copy/paste shortcuts work in text fields on macOS.
    let edit_menu = Submenu::with_items(
        app,
        "Editar",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view_menu = Submenu::with_items(app, "Ver", true, &[&reload, &PredefinedMenuItem::fullscreen(app, None)?])?;
    Menu::with_items(app, &[&app_menu, &edit_menu, &view_menu])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![get_server, set_server])
        .setup(|app| {
            let handle = app.handle().clone();
            *app.state::<AppState>().server.lock().unwrap() = load_server(&handle);

            let nav_handle = handle.clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Mascote")
                .inner_size(1280.0, 820.0)
                .min_inner_size(900.0, 600.0)
                .on_navigation(move |url| {
                    if is_setup_page(url) || url.scheme() == "about" {
                        return true;
                    }
                    let server = nav_handle.state::<AppState>().server.lock().unwrap().clone();
                    if server.as_ref().is_some_and(|s| same_origin(s, url)) {
                        return true;
                    }
                    // Anything else (external links) opens in the system browser, never in the app.
                    if matches!(url.scheme(), "http" | "https" | "mailto") {
                        let _ = nav_handle.opener().open_url(url.as_str(), None::<&str>);
                    }
                    false
                })
                .build()?;
            *app.state::<AppState>().setup_url.lock().unwrap() = window.url().ok();

            app.set_menu(build_menu(&handle)?)?;
            app.on_menu_event(|app, event| match event.id().as_ref() {
                "trocar" => open_setup(app),
                "recarregar" => {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.eval("location.reload()");
                    }
                }
                _ => {}
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o Mascote");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_https_and_normalizes_to_origin() {
        let u = validate_server("https://mascote.exemplo.test/painel?x=1#y").unwrap();
        assert_eq!(u.as_str(), "https://mascote.exemplo.test/");
    }

    #[test]
    fn http_only_for_localhost() {
        assert!(validate_server("http://localhost:3000").is_ok());
        assert!(validate_server("http://127.0.0.1:3000").is_ok());
        assert!(validate_server("http://mascote.exemplo.test").is_err());
    }

    #[test]
    fn rejects_other_schemes_and_credentials() {
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "ftp://x.test", "https://u:p@x.test", "", "mascote"] {
            assert!(validate_server(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn origin_comparison() {
        let s = Url::parse("https://a.test/").unwrap();
        assert!(same_origin(&s, &Url::parse("https://a.test/painel").unwrap()));
        assert!(same_origin(&s, &Url::parse("https://a.test:443/x").unwrap()));
        assert!(!same_origin(&s, &Url::parse("https://a.test.evil.test/").unwrap()));
        assert!(!same_origin(&s, &Url::parse("http://a.test/").unwrap()));
        assert!(!same_origin(&s, &Url::parse("https://a.test:8443/").unwrap()));
    }

    #[test]
    fn setup_page_detection() {
        assert!(is_setup_page(&Url::parse("tauri://localhost/index.html").unwrap()));
        assert!(is_setup_page(&Url::parse("http://tauri.localhost/index.html").unwrap()));
        assert!(!is_setup_page(&Url::parse("https://tauri.localhost.evil.test/").unwrap()));
    }
}
