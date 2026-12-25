// Inkstone backend: file IO, folder listing, windows, menu, and "open with" handling.
// The editor itself lives in the web frontend (src/). Everything here is deliberately small.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, RunEvent, TitleBarStyle, WebviewUrl, WebviewWindowBuilder};

#[derive(Default)]
struct AppState {
    ready: Mutex<HashSet<String>>,
    pending: Mutex<HashMap<String, Vec<String>>>,
    counter: Mutex<u32>,
}

#[derive(Serialize)]
pub struct TextFile {
    text: String,
    mtime: f64,
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    is_dir: bool,
}

fn mtime_of(p: &Path) -> f64 {
    fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

/// Read a file as UTF-8 text, byte for byte (a BOM, if any, stays in the string).
pub fn read_text_impl(path: &str) -> Result<TextFile, String> {
    let p = Path::new(path);
    let bytes = fs::read(p).map_err(|e| format!("Could not read {}: {}", path, e))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| format!("{} is not UTF-8 text, so Inkstone will not open it.", path))?;
    Ok(TextFile { text, mtime: mtime_of(p) })
}

/// Write text exactly as given. Atomic (temp file + rename) unless the target is a symlink,
/// in which case the link target is written in place so the link survives.
pub fn write_text_impl(path: &str, text: &str) -> Result<f64, String> {
    let p = Path::new(path);
    let is_link = fs::symlink_metadata(p).map(|m| m.file_type().is_symlink()).unwrap_or(false);
    if is_link {
        fs::write(p, text.as_bytes()).map_err(|e| e.to_string())?;
        return Ok(mtime_of(p));
    }
    let dir = p.parent().ok_or("No parent folder")?;
    let name = p.file_name().ok_or("No file name")?.to_string_lossy().to_string();
    let tmp = dir.join(format!(".{}.inkstone-tmp", name));
    {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("Could not save: {}", e))?;
        f.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        f.sync_all().ok();
    }
    if let Ok(meta) = fs::metadata(p) {
        fs::set_permissions(&tmp, meta.permissions()).ok();
    }
    fs::rename(&tmp, p).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not save: {}", e)
    })?;
    Ok(mtime_of(p))
}

const SKIP_DIRS: &[&str] = &["node_modules", "target", "__pycache__", "dist", "build", ".git"];

fn hidden(name: &str) -> bool {
    name.starts_with('.') || SKIP_DIRS.contains(&name)
}

pub fn list_dir_impl(path: &str) -> Result<Vec<Entry>, String> {
    let mut out: Vec<Entry> = fs::read_dir(path)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if hidden(&name) {
                return None;
            }
            let p = e.path();
            let is_dir = p.is_dir();
            Some(Entry { name, path: p.to_string_lossy().to_string(), is_dir })
        })
        .collect();
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

const TEXT_EXT: &[&str] = &["md", "markdown", "mdown", "mkd", "mkdn", "txt", "json"];

fn walk(dir: &Path, out: &mut Vec<String>, max: usize, depth: usize) {
    if out.len() >= max || depth > 12 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.filter_map(|e| e.ok()).collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().to_string();
        if hidden(&name) || name == "_trash" {
            continue;
        }
        let p = e.path();
        if p.is_dir() {
            walk(&p, out, max, depth + 1);
        } else if let Some(ext) = p.extension().and_then(|x| x.to_str()) {
            if TEXT_EXT.contains(&ext.to_lowercase().as_str()) {
                out.push(p.to_string_lossy().to_string());
            }
        }
        if out.len() >= max {
            return;
        }
    }
}

#[tauri::command]
fn read_text(path: String) -> Result<TextFile, String> {
    read_text_impl(&path)
}

#[tauri::command]
fn write_text(path: String, text: String) -> Result<f64, String> {
    write_text_impl(&path, &text)
}

#[tauri::command]
fn stat_mtime(path: String) -> f64 {
    mtime_of(Path::new(&path))
}

#[tauri::command]
fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    list_dir_impl(&path)
}

#[tauri::command]
fn walk_files(root: String, max: Option<usize>) -> Vec<String> {
    let mut out = Vec::new();
    walk(Path::new(&root), &mut out, max.unwrap_or(20000), 0);
    out
}

/// Save pasted image bytes next to the document, in an assets/ folder. Returns the relative path.
#[tauri::command]
fn save_image(doc_path: String, bytes: Vec<u8>, ext: String) -> Result<String, String> {
    let doc = Path::new(&doc_path);
    let dir = doc.parent().ok_or("No folder")?;
    let stem = doc.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or("image".into());
    let assets = dir.join("assets");
    fs::create_dir_all(&assets).map_err(|e| e.to_string())?;
    let ts = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let safe_ext = if ["png", "jpg", "jpeg", "gif", "webp"].contains(&ext.as_str()) { ext } else { "png".into() };
    let file = format!("{}-{}.{}", stem.replace(' ', "-"), ts, safe_ext);
    fs::write(assets.join(&file), bytes).map_err(|e| e.to_string())?;
    Ok(format!("assets/{}", file))
}

/// Append a line to ~/Library/Logs/Inkstone/inkstone.log (errors and load notes, for diagnosis).
#[tauri::command]
fn log_line(line: String) {
    if let Some(home) = std::env::var_os("HOME") {
        let dir = PathBuf::from(home).join("Library/Logs/Inkstone");
        let _ = fs::create_dir_all(&dir);
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join("inkstone.log")) {
            let ts = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let _ = writeln!(f, "{} {}", ts, line.replace('\n', " "));
        }
    }
}

#[tauri::command]
fn open_external(target: String) -> Result<(), String> {
    std::process::Command::new("open").arg(&target).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    std::process::Command::new("open").arg("-R").arg(&path).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Called by a window's frontend once it can receive files. Returns paths queued for it.
#[tauri::command]
fn frontend_ready(window: tauri::Window, state: tauri::State<AppState>) -> Vec<String> {
    let label = window.label().to_string();
    state.ready.lock().unwrap().insert(label.clone());
    state.pending.lock().unwrap().remove(&label).unwrap_or_default()
}

#[tauri::command]
fn new_window(app: AppHandle, paths: Vec<String>) -> Result<(), String> {
    create_window(&app, paths).map(|_| ())
}

#[tauri::command]
fn window_closed(window: tauri::Window, state: tauri::State<AppState>) {
    state.ready.lock().unwrap().remove(window.label());
}

fn create_window(app: &AppHandle, paths: Vec<String>) -> Result<String, String> {
    let state = app.state::<AppState>();
    // The first window is "main" again whenever no main window is open: it restores the saved tabs.
    let label = {
        let mut c = state.counter.lock().unwrap();
        *c += 1;
        if app.get_webview_window("main").is_none() { "main".to_string() } else { format!("w{}", *c) }
    };
    if !paths.is_empty() {
        state.pending.lock().unwrap().insert(label.clone(), paths);
    }
    let offset = (app.webview_windows().len() as f64) * 28.0;
    let mut b = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("Inkstone")
        .inner_size(1120.0, 780.0)
        .min_inner_size(480.0, 360.0)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .visible(true);
    if offset > 0.0 {
        b = b.position(120.0 + offset, 90.0 + offset);
    } else {
        b = b.center();
    }
    b.build().map_err(|e| e.to_string())?;
    Ok(label)
}

/// Route files opened from Finder / `open -a` to a window that is ready, or queue them.
fn route_open(app: &AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    let ready: Vec<String> = state.ready.lock().unwrap().iter().cloned().collect();
    let windows = app.webview_windows();
    if windows.is_empty() {
        let _ = create_window(app, paths);
        return;
    }
    // Prefer the focused ready window, then any ready window.
    let target = windows
        .iter()
        .filter(|(l, _)| ready.contains(l))
        .find(|(_, w)| w.is_focused().unwrap_or(false))
        .or_else(|| windows.iter().find(|(l, _)| ready.contains(l)))
        .map(|(l, _)| l.clone());
    match target {
        Some(label) => {
            let _ = app.emit_to(&label, "open-paths", paths);
        }
        None => {
            // A window exists but its page has not loaded yet: queue for it.
            let label = windows.keys().next().cloned().unwrap_or_else(|| "main".into());
            state.pending.lock().unwrap().entry(label).or_default().extend(paths);
        }
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, text: &str, acc: Option<&str>| MenuItem::with_id(app, id, text, true, acc);
    let sep = || PredefinedMenuItem::separator(app);

    let app_menu = Submenu::with_items(
        app,
        "Inkstone",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("About Inkstone"), None)?,
            &sep()?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &sep()?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item("new-tab", "New Tab", Some("CmdOrCtrl+T"))?,
            &item("new", "New", Some("CmdOrCtrl+N"))?,
            &item("new-window", "New Window", Some("CmdOrCtrl+Shift+N"))?,
            &item("open", "Open...", Some("CmdOrCtrl+O"))?,
            &item("open-folder", "Open Folder...", Some("CmdOrCtrl+Shift+O"))?,
            &item("quick-open", "Quick Open...", Some("CmdOrCtrl+P"))?,
            &sep()?,
            &item("save", "Save", Some("CmdOrCtrl+S"))?,
            &item("save-as", "Save As...", Some("CmdOrCtrl+Shift+S"))?,
            &item("reveal", "Reveal in Finder", None)?,
            &sep()?,
            &item("close-tab", "Close Tab", Some("CmdOrCtrl+W"))?,
            &item("close-window", "Close Window", Some("CmdOrCtrl+Shift+W"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &item("undo", "Undo", Some("CmdOrCtrl+Z"))?,
            &item("redo", "Redo", Some("CmdOrCtrl+Shift+Z"))?,
            &sep()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
            &sep()?,
            &item("find", "Find...", Some("CmdOrCtrl+F"))?,
            &item("replace", "Find and Replace...", Some("CmdOrCtrl+Alt+F"))?,
        ],
    )?;
    let format = Submenu::with_items(
        app,
        "Format",
        true,
        &[
            &item("bold", "Bold", Some("CmdOrCtrl+B"))?,
            &item("italic", "Italic", Some("CmdOrCtrl+I"))?,
            &item("strike", "Strikethrough", Some("CmdOrCtrl+Shift+X"))?,
            &item("code", "Inline Code", Some("CmdOrCtrl+Shift+`"))?,
            &item("link", "Link", Some("CmdOrCtrl+K"))?,
            &sep()?,
            &item("h1", "Heading 1", Some("CmdOrCtrl+1"))?,
            &item("h2", "Heading 2", Some("CmdOrCtrl+2"))?,
            &item("h3", "Heading 3", Some("CmdOrCtrl+3"))?,
            &item("h4", "Heading 4", Some("CmdOrCtrl+4"))?,
            &item("h0", "Paragraph", Some("CmdOrCtrl+0"))?,
            &sep()?,
            &item("ul", "Bulleted List", Some("CmdOrCtrl+Alt+U"))?,
            &item("ol", "Numbered List", Some("CmdOrCtrl+Alt+O"))?,
            &item("task", "Task List", Some("CmdOrCtrl+Alt+X"))?,
            &item("quote", "Quote", Some("CmdOrCtrl+Alt+Q"))?,
            &item("codeblock", "Code Block", Some("CmdOrCtrl+Alt+C"))?,
            &item("table", "Insert Table", Some("CmdOrCtrl+Alt+T"))?,
            &item("mathblock", "Math Block", Some("CmdOrCtrl+Alt+B"))?,
            &item("hr", "Horizontal Line", None)?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &item("source", "Source Mode", Some("CmdOrCtrl+/"))?,
            &item("focus", "Focus Mode", Some("F8"))?,
            &item("typewriter", "Typewriter Mode", Some("F9"))?,
            &sep()?,
            &item("sidebar", "Toggle Sidebar", Some("CmdOrCtrl+\\"))?,
            &item("outline", "Outline", Some("CmdOrCtrl+Ctrl+1"))?,
            &item("files", "Files", Some("CmdOrCtrl+Ctrl+3"))?,
            &sep()?,
            &item("theme-light", "Light Theme", None)?,
            &item("theme-dark", "Dark Theme", None)?,
            &item("theme-system", "Match System Theme", None)?,
            &sep()?,
            &item("zoom-in", "Bigger Text", Some("CmdOrCtrl+="))?,
            &item("zoom-out", "Smaller Text", Some("CmdOrCtrl+-"))?,
            &item("zoom-reset", "Actual Size", Some("CmdOrCtrl+Shift+0"))?,
            &item("inline-math", "Inline Math ($...$)", None)?,
            &sep()?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &item("prev-tab", "Show Previous Tab", Some("CmdOrCtrl+Shift+["))?,
            &item("next-tab", "Show Next Tab", Some("CmdOrCtrl+Shift+]"))?,
            &sep()?,
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &file, &edit, &format, &view, &window])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            read_text,
            write_text,
            stat_mtime,
            list_dir,
            walk_files,
            save_image,
            open_external,
            log_line,
            reveal_in_finder,
            frontend_ready,
            new_window,
            window_closed
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let menu = build_menu(&handle)?;
            app.set_menu(menu)?;
            app.on_menu_event(|app, event| {
                let id = event.id().0.clone();
                if id == "new-window" {
                    let _ = create_window(app, vec![]);
                    return;
                }
                let focused = app.webview_windows().into_iter().find(|(_, w)| w.is_focused().unwrap_or(false));
                if id == "close-window" {
                    // Goes through the page's close handler, which asks about unsaved tabs.
                    if let Some((_, w)) = focused {
                        let _ = w.close();
                    }
                    return;
                }
                let target = focused.map(|(l, _)| l);
                match target {
                    Some(l) => {
                        let _ = app.emit_to(&l, "menu", id);
                    }
                    None => {
                        if id == "open" || id == "new" || id == "new-tab" || id == "open-folder" {
                            let _ = create_window(app, vec![]);
                        }
                    }
                }
            });
            // Paths given on the command line (e.g. the binary run directly with a file).
            let args: Vec<String> = std::env::args()
                .skip(1)
                .filter(|a| !a.starts_with('-'))
                .filter_map(|a| PathBuf::from(&a).canonicalize().ok())
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            // "Open with" can arrive before setup and already have made a window.
            if handle.webview_windows().is_empty() {
                create_window(&handle, args)?;
            } else {
                route_open(&handle, args);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Inkstone");

    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let paths: Vec<String> = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            route_open(app, paths);
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows, .. } => {
            if !has_visible_windows && app.webview_windows().is_empty() {
                let _ = create_window(app, vec![]);
            }
        }
        RunEvent::ExitRequested { api, code, .. } => {
            // Keep running with no windows, like a normal Mac document app (Cmd+Q still quits).
            if code.is_none() {
                api.prevent_exit();
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_then_read_is_byte_identical() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.md");
        let samples = [
            "# Title\n\nBody with trailing newline\n",
            "no trailing newline",
            "\u{feff}# BOM file\r\nwith CRLF\r\n",
            "mixed\nline\r\nendings\rhere\n\n\n",
            "tabs\tand  spaces  \n- [ ] task\n| a | b |\n|---|---|\n",
            "",
        ];
        for s in samples {
            write_text_impl(p.to_str().unwrap(), s).unwrap();
            assert_eq!(fs::read(&p).unwrap(), s.as_bytes());
            let back = read_text_impl(p.to_str().unwrap()).unwrap();
            assert_eq!(back.text, s);
        }
    }

    #[test]
    fn real_files_round_trip_through_read_and_write() {
        // The Markdown in this repo, plus every .md under MD_DIR if it is set. Each is copied into a temp
        // folder and saved from there; the originals are only read.
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut files = vec![root.join("README.md")];
        for e in fs::read_dir(root.join("tests/fixtures")).unwrap().flatten() {
            files.push(e.path());
        }
        if let Ok(extra) = std::env::var("MD_DIR") {
            let mut found = Vec::new();
            walk(Path::new(&extra), &mut found, 2000, 0);
            files.extend(found.into_iter().filter(|f| f.ends_with(".md") && !f.contains("credential")).map(PathBuf::from));
        }
        assert!(files.len() >= 3, "expected files to test, found {}", files.len());
        let dir = tempfile::tempdir().unwrap();
        for f in &files {
            let orig = fs::read(f).unwrap();
            let Ok(t) = read_text_impl(f.to_str().unwrap()) else { continue };
            let out = dir.path().join("copy.md");
            write_text_impl(out.to_str().unwrap(), &t.text).unwrap();
            assert_eq!(fs::read(&out).unwrap(), orig, "round trip changed {}", f.display());
        }
    }

    #[test]
    fn listing_hides_dotfiles_and_sorts_folders_first() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("b.md"), "x").unwrap();
        fs::write(dir.path().join(".hidden"), "x").unwrap();
        fs::create_dir(dir.path().join("zfolder")).unwrap();
        fs::create_dir(dir.path().join("node_modules")).unwrap();
        let l = list_dir_impl(dir.path().to_str().unwrap()).unwrap();
        let names: Vec<_> = l.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["zfolder", "b.md"]);
    }
}
