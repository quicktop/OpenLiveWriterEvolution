#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod storage;
mod legacy;
mod accounts;
mod attachments;
mod capture;
mod backup;
mod diagnostics;
mod maintenance;
mod image_paths;
mod image_inventory;
mod organizer;
mod network;
mod pictures;
mod store;
use std::path::PathBuf;
use tauri::Manager;

struct Directory(PathBuf);

#[tauri::command]
async fn library(dir: tauri::State<'_, Directory>) -> Result<store::Library, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || store::list(&root))
        .await
        .map_err(|_| "disk")?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn history(
    dir: tauri::State<'_, Directory>,
    id: String,
) -> Result<Vec<store::Draft>, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || store::history(&root, &id))
        .await
        .map_err(|_| "disk")?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn save(
    dir: tauri::State<'_, Directory>,
    draft: store::Draft,
) -> Result<store::Draft, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || store::save(&root, draft))
        .await
        .map_err(|_| "disk")?
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                "conflict".to_owned()
            } else {
                e.to_string()
            }
        })
}

#[tauri::command]
fn remote(dir: tauri::State<Directory>, id: String) -> Result<serde_json::Value, &'static str> {
    network::status(&dir.0, &id)
}

#[tauri::command]
async fn publish(
    dir: tauri::State<'_, Directory>,
    window: tauri::WebviewWindow,
    job: network::Job,
) -> Result<serde_json::Value, &'static str> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || network::receipt::run(&root, job, &|v| {let _=tauri::Emitter::emit(&window, network::PROGRESS,v);}))
        .await
        .map_err(|_| "pending")?
}

#[tauri::command]
async fn detach_draft(app: tauri::AppHandle, id: String) -> Result<(), &'static str> {
    if !uuid::Uuid::parse_str(&id).is_ok_and(|u| u.to_string() == id) {
        return Err("invalid");
    }
    let root = app.state::<Directory>().0.clone();
    let check = root.clone();
    let key = id.clone();
    tauri::async_runtime::spawn_blocking(move || store::load(&check, &key).map(|_| ()))
        .await.map_err(|_| "disk")?.map_err(|_| "missing")?;
    let label = format!("editor-{}", uuid::Uuid::new_v4());
    tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::App(format!("index.html#draft-{id}").into()))
        .title("Writer")
        .data_directory(app.state::<storage::Storage>().profile())
        .inner_size(1100., 750.).min_inner_size(860., 400.).prevent_overflow().center()
        .on_web_resource_request(move |req, res| attachments::serve(&root, req.uri().path(), res))
        .build().map_err(|_| "window")?;
    Ok(())
}

#[tauri::command]
async fn open_preferences(app:tauri::AppHandle,window:tauri::WebviewWindow,english:bool)->Result<(),String>{
    if let Some(win)=app.get_webview_window("preferences"){
        let _=win.unminimize();
        return win.set_focus().map_err(|e|e.to_string())
    }
    #[cfg(windows)]
    let main=window;
    let builder=tauri::WebviewWindowBuilder::new(&app,"preferences",tauri::WebviewUrl::App("index.html#preferences".into()))
        .title(if english {"Writer — Settings"} else {"Writer — 設定"})
        .data_directory(app.state::<storage::Storage>().profile())
        .inner_size(930.,670.).min_inner_size(730.,400.).prevent_overflow().center();
    #[cfg(windows)]
    let builder=builder.owner(&main).map_err(|e|e.to_string())?;
    builder.build().map_err(|e|e.to_string())?;
    Ok(())
}

/// Without WebView2 no window can show anything, so explain it before the first one is created.
#[cfg(windows)]
fn webview_missing() -> bool {
    use windows::{core::w, Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::*}};
    if tauri::webview_version().is_ok() {
        return false;
    }
    unsafe {
        let answer = MessageBoxW(None, w!("這台電腦找不到 Microsoft Edge WebView2 Runtime，Writer 無法顯示畫面。您的文章與設定不受影響。\n\n請安裝「Evergreen Bootstrapper」後再開啟 Writer。按「確定」開啟 Microsoft 下載頁：\nhttps://developer.microsoft.com/microsoft-edge/webview2/\n\nMicrosoft Edge WebView2 Runtime was not found, so Writer cannot show its window. Your posts and settings are not affected.\n\nInstall the \"Evergreen Bootstrapper\", then start Writer again. Choose OK to open the Microsoft download page."), w!("Writer"), MB_OKCANCEL | MB_ICONERROR | MB_SETFOREGROUND);
        if answer == IDOK {
            ShellExecuteW(None, w!("open"), w!("https://developer.microsoft.com/microsoft-edge/webview2/"), None, None, SW_SHOWNORMAL);
        }
    }
    true
}

fn main() {
    #[cfg(windows)]
    if webview_missing() {
        std::process::exit(1);
    }
    tauri::Builder::default()
        .setup(|app| {
            // A smoke run must never migrate the signed-in user's drafts.
            let base = match std::env::var_os("WRITER_RUST_TEST_ID") {
                Some(value) => {
                    let id = uuid::Uuid::parse_str(&value.to_string_lossy())?;
                    let path = std::env::temp_dir().join(format!("writer-test-{id}"));
                    std::fs::create_dir_all(&path)?;
                    path
                }
                None => app.path().app_local_data_dir()?,
            };
            let layout = match storage::boot(base, std::env::var_os("WRITER_RUST_TEST_ID").is_some()){
                Ok(v)=>v,
                Err(code)=>{
                    #[cfg(windows)]
                    unsafe {
                        use windows::{core::w,Win32::UI::WindowsAndMessaging::*};
                        MessageBoxW(None,w!("無法開啟資料位置。請關閉其他 Writer 視窗，確認磁碟已連接且可寫入。\nStorage unavailable. Close other Writer windows and check the data drive and permissions."),w!("Writer"),MB_ICONERROR);
                    }
                    return Err(code.into())
                }
            };
            let root = layout.drafts();
            let profile = layout.profile();
            app.manage(layout);
            app.manage(Directory(root.clone()));
            tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .data_directory(profile)
                .on_web_resource_request(move |req, res| {
                    attachments::serve(&root, req.uri().path(), res)
                })
                .build()?;
            Ok(())
        })
        .invoke_handler({
            let dispatch: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
            open_preferences, detach_draft, attachments::reveal_attachment,
            storage::storage_info, storage::storage_trust, storage::storage_plan, storage::storage_open, storage::settings_file, storage::storage_pick,
            image_inventory::image_inventory,
            organizer::organizer_load,
            organizer::organizer_draft,
            organizer::organizer_update,
            network::merge_remote,
            network::match_pending,
            attachments::save_attachment,
            attachments::read_attachment,
            attachments::attachment_folder,
            pictures::trim_picture,
            store::health::drafts_optimize,
            network::advanced::library_thumbnail,
            network::advanced::article_image,
            network::image_cache::article_image_cached,
            network::image_cache::article_image_cache_info,
            network::image_cache::article_image_cache_list,
            network::image_cache::article_image_cache_entry,
            network::image_cache::article_image_cache_remove,
            network::image_cache::article_image_cache_clear,
            network::image_cache::article_image_cache_prune,
            network::manager::article_sources,
            network::manager::article_original,
            network::manager::article_originals,
            network::manager::article_original_policy,
            network::manager::article_original_policy_set,
            store::draft_index,
            network::sync::cached_posts,
            network::sync::cached_terms,
            network::sync::bulk::bulk_update,
            accounts::account_transfer,
            diagnostics::diagnostics_info,
            diagnostics::diagnostics_export,
            diagnostics::diagnostics_release_check,
            store::search_drafts,
            store::load_draft,
            store::keep_original,
            store::get_original,
            backup::backup_inspect,
            backup::backup_capacity,
            backup::backup_restored,
            backup::backup_rotate,
            backup::backup_unretire,
            backup::backup_purge_retired,
            backup::migrate::migration_list,
            backup::migrate::migration_create,
            backup::migrate::migration_inspect,
            backup::migrate::migration_verify,
            backup::migrate::migration_restore,
            backup::recover::recovery_status,
            backup::recover::recovery_snapshot_restore,
            backup::recover::recovery_stage,
            backup::recover::recovery_cancel,
            backup::backup_list,
            backup::backup_create,
            backup::backup_export,
            backup::backup_verify,
            backup::backup_restore,
            backup::backup_integrity,
            backup::backup_schedule_set,
            backup::backup_run_scheduled,
            maintenance::maintenance_overview,
            maintenance::maintenance_save_policy,
            maintenance::maintenance_archive_history,
            maintenance::maintenance_restore_history,
            maintenance::maintenance_quarantine,
            maintenance::maintenance_restore_attachments,
            maintenance::maintenance_integrity,
            capture::capture_targets,
            capture::capture_take,
            capture::capture_crop,
            capture::capture_clear,
            network::manager::transfer_profiles,
            network::manager::transfer_key,
            network::manager::transfer_list,
            network::manager::transfer_mkdir,
            network::site::site_types,
            network::site::site_status,
            network::site::site_acf,
            network::site::site_items,
            network::site::site_item,
            network::site::site_revisions,
            network::site::site_import,
            network::site::site_terms,
            network::site::site_term_save,
            network::site::site_term_delete,
            library,
            save,
            store::draft_history_index,
            store::draft_history_version,
            history,
            remote,
            publish, network::estimate::publish_estimate,
            network::receipt::publication_log,
            network::receipt::open_publication,
            network::receipt::open_hyperlink,
            network::staging::stage_image,
            image_paths::export_named_attachment,
            image_paths::export_post_images,
            network::theme::theme_resource,
            network::theme::theme_cache,
            network::theme::theme_cache_save,
            network::theme::theme_cache_clear,
            network::test_connection,
            network::center::center_list, network::center::center_search, network::center::center_trash,
            network::center::center_update,
            network::sync::sync_posts,
            network::sync::import_post,
            network::sync::open_site_post,
            network::sync::browse_site_post,
            network::sync::reconcile_post,
            network::transfer::sftp_host_key,
            network::advanced::publish_options,
            network::advanced::media_library,
            network::seo::seo_schema,
            network::seo::seo_check_links,
            legacy::legacy_inspect,
            legacy::legacy_import,
            accounts::accounts,
            accounts::account_save,
            accounts::account_delete,
            pictures::process_picture,
            pictures::process_pictures
            ];
            move |request: tauri::ipc::Invoke<tauri::Wry>| {
                // Block access to credentials, cached files and remote writes if the
                // configured volume disappeared or a different drive took its place.
                let cmd = request.message.command();
                if !matches!(cmd, "storage_info" | "storage_plan" | "storage_pick" | "open_preferences")
                    && storage::guard(&request.message.webview().state::<Directory>().0).is_err()
                {
                    request.resolver.reject("volume-missing");
                    return true;
                }
                dispatch(request)
            }
        })
        .run(tauri::generate_context!())
        .expect("Writer Rust startup failed");
}
