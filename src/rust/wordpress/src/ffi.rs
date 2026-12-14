//! C ABI for Writer's x86 process, built on the shared `olw-bridge` invoke/release buffers.
//! Writer x86 行程使用的 C ABI，沿用共用的 `olw-bridge` invoke/release 緩衝區。
//!
//! Every function takes UTF-8 JSON and returns 0 with a JSON buffer, or a nonzero status with no
//! buffer: negative for invalid arguments or a panic, positive for an [`Error`] code.
//! Release each returned buffer with `olw_wordpress_release`, never with another module's function.
//!
//! | export | input | output |
//! |---|---|---|
//! | `olw_wordpress_abi` | ignored | `{"abi":1,"read_only":true,...}` |
//! | `olw_wordpress_fetch_page` | `{"root","username","password","page","ticket"}` | [`PostPage`] |
//! | `olw_wordpress_cancel` | `{"ticket"}` | `{"cancelled":true}` |

use crate::{Account, Cancel, Error, PostPage, Reader, Secret};
use olw_bridge::Buffer;
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
};

/// Bump when an export or a JSON shape changes incompatibly.
pub const ABI_VERSION: u32 = 1;
const MAX_PARKED_TICKETS: usize = 256;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FetchInput {
    root: String,
    username: String,
    password: Secret,
    page: u32,
    /// Nonzero tickets can be cancelled with `olw_wordpress_cancel`.
    #[serde(default)]
    ticket: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CancelInput {
    ticket: u64,
}

struct Slot {
    cancel: Cancel,
    running: bool,
}

fn tickets() -> &'static Mutex<HashMap<u64, Slot>> {
    static TICKETS: OnceLock<Mutex<HashMap<u64, Slot>>> = OnceLock::new();
    TICKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock() -> std::sync::MutexGuard<'static, HashMap<u64, Slot>> {
    tickets().lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Registers a running ticket. A cancel that arrived first is honoured.
fn begin(ticket: u64) -> Cancel {
    if ticket == 0 {
        return Cancel::new();
    }
    let mut map = lock();
    let slot = map.entry(ticket).or_insert_with(|| Slot { cancel: Cancel::new(), running: false });
    slot.running = true;
    slot.cancel.clone()
}

fn end(ticket: u64) {
    if ticket != 0 {
        lock().remove(&ticket);
    }
}

/// Cancels a running fetch, or parks the request for a fetch that has not started yet.
pub fn cancel_ticket(ticket: u64) {
    if ticket == 0 {
        return;
    }
    let mut map = lock();
    if !map.contains_key(&ticket) && map.len() >= MAX_PARKED_TICKETS {
        // Drop parked cancels whose fetch never started; running ones are kept.
        map.retain(|_, slot| slot.running);
    }
    map.entry(ticket).or_insert_with(|| Slot { cancel: Cancel::new(), running: false }).cancel.cancel();
}

/// Pure Rust entry used by the export; also usable by an x64 host that prefers JSON.
pub fn fetch_page_json(input: &[u8]) -> Result<Vec<u8>, Error> {
    let request: FetchInput = serde_json::from_slice(input).map_err(|_| Error::Request)?;
    let FetchInput { root, username, password, page, ticket } = request;
    let cancel = begin(ticket);
    let result = (|| -> Result<PostPage, Error> {
        cancel_check(&cancel)?;
        let reader = Reader::new(Account { root, username, password }, cancel.clone())?;
        reader.fetch_posts_page(page)
    })();
    end(ticket);
    let page = result?;
    serde_json::to_vec(&page).map_err(|_| Error::Response)
}

fn cancel_check(cancel: &Cancel) -> Result<(), Error> {
    if cancel.is_cancelled() {
        Err(Error::Cancelled)
    } else {
        Ok(())
    }
}

/// # Safety
/// See [`olw_bridge::invoke`].
#[no_mangle]
pub unsafe extern "C" fn olw_wordpress_abi(input: *const u8, len: usize, out: *mut Buffer) -> i32 {
    unsafe {
        olw_bridge::invoke(input, len, out, |_| {
            serde_json::to_vec(&json!({
                "abi": ABI_VERSION,
                "name": "olw_wordpress",
                "version": env!("CARGO_PKG_VERSION"),
                "read_only": true,
                "per_page": crate::POSTS_PER_PAGE,
            }))
            .map_err(|_| Error::Response.code())
        })
    }
}

/// # Safety
/// See [`olw_bridge::invoke`]. Blocks until the page is read, fails, times out or is cancelled.
#[no_mangle]
pub unsafe extern "C" fn olw_wordpress_fetch_page(input: *const u8, len: usize, out: *mut Buffer) -> i32 {
    unsafe { olw_bridge::invoke(input, len, out, |bytes| fetch_page_json(bytes).map_err(Error::code)) }
}

/// # Safety
/// See [`olw_bridge::invoke`]. Safe to call from any thread while a fetch is running.
#[no_mangle]
pub unsafe extern "C" fn olw_wordpress_cancel(input: *const u8, len: usize, out: *mut Buffer) -> i32 {
    unsafe {
        olw_bridge::invoke(input, len, out, |bytes| {
            let request: CancelInput = serde_json::from_slice(bytes).map_err(|_| Error::Request.code())?;
            cancel_ticket(request.ticket);
            serde_json::to_vec(&json!({ "cancelled": true })).map_err(|_| Error::Response.code())
        })
    }
}

/// # Safety
/// See [`olw_bridge::release`]. Only for buffers returned by this DLL.
#[no_mangle]
pub unsafe extern "C" fn olw_wordpress_release(out: *mut Buffer) {
    unsafe { olw_bridge::release(out) }
}

#[cfg(test)]
pub(crate) fn parked_tickets() -> usize {
    lock().len()
}
