//! The call surface as a phone host reaches it: every request is for one machine, and the
//! host, not its caller, names that machine's store. `init` gets the host's store path and
//! raw key in place of whatever the caller put there; without a store from the host it is
//! refused, so a host machine never runs on a memory store. Whether the store is shared with
//! another process (`sharedAs`) is the host's to say too.

use std::ffi::{CStr, CString, c_char};
use std::panic::{AssertUnwindSafe, catch_unwind};

use base64::Engine as _;
use serde_json::{Map, Value};
use zeroize::Zeroizing;

use crate::error::CallError;
use crate::{call_value, error_response, panic_message, respond};

/// A machine's store as the host opens it: a directory, a raw 32-byte key and, when another
/// process opens the same store, this process's holder name (`init`'s `sharedAs`).
pub(crate) struct HostStore<'a> {
    pub(crate) path: &'a str,
    pub(crate) key: &'a [u8],
    pub(crate) shared_as: Option<&'a str>,
}

/// Runs `request` (one request, or a JSON array of them) for the machine `user_id` and
/// `device_id`, answering in the same shape. A request for another machine fails alone.
pub(crate) fn call_for_machine(
    user_id: &str,
    device_id: &str,
    request: &str,
    store: Option<&HostStore<'_>>,
) -> String {
    let run = |item: Value| run_one(user_id, device_id, item, store);
    let response = match serde_json::from_str::<Value>(request) {
        Ok(Value::Array(items)) => {
            crate::lease::in_batch(|| Value::Array(items.into_iter().map(run).collect()))
        }
        Ok(item @ Value::Object(_)) => run(item),
        Ok(_) => respond(Err(CallError::invalid(
            "a request is an object or an array of objects",
        ))),
        Err(error) => respond(Err(error.into())),
    };
    response.to_string()
}

fn run_one(
    user_id: &str,
    device_id: &str,
    mut item: Value,
    store: Option<&HostStore<'_>>,
) -> Value {
    let Some(fields) = item.as_object_mut() else {
        return respond(Err(CallError::invalid("a request is an object")));
    };
    if fields.get("userId").and_then(Value::as_str) != Some(user_id)
        || fields.get("deviceId").and_then(Value::as_str) != Some(device_id)
    {
        return respond(Err(CallError::invalid(
            "the request is for another machine than the host's call",
        )));
    }
    if fields.get("method").and_then(Value::as_str) == Some("init") {
        let params = fields
            .entry("params")
            .or_insert_with(|| Value::Object(Map::new()));
        if params.is_null() {
            *params = Value::Object(Map::new());
        }
        let Some(params) = params.as_object_mut() else {
            return respond(Err(CallError::invalid("init params must be an object")));
        };
        // Whatever the caller sent is dropped (a key wiped): the host's store is the only one.
        params.remove("storePath");
        params.remove("sharedAs");
        if let Some(Value::String(key)) = params.remove("storeKey") {
            drop(Zeroizing::new(key));
        }
        // Parsed before the host's key goes in: a request that failed to parse after that
        // would drop the key's base64 copy unwiped.
        if let Err(error) = serde_json::from_value::<crate::machine::Request>(item.clone()) {
            return respond(Err(error.into()));
        }
        let Some(store) = store else {
            return respond(Err(CallError::new(
                "StoreUnavailable",
                "the host opened no store for this device",
            )));
        };
        let params = item
            .get_mut("params")
            .and_then(Value::as_object_mut)
            .expect("init params were made an object above");
        params.insert("storePath".into(), Value::String(store.path.to_owned()));
        if let Some(holder) = store.shared_as {
            params.insert("sharedAs".into(), Value::String(holder.to_owned()));
        }
        // Moved into the request: `init` takes it out and wipes it (`take_store_key`).
        params.insert(
            "storeKey".into(),
            Value::String(base64::engine::general_purpose::STANDARD.encode(store.key)),
        );
    }
    call_value(item)
}

/// Reads a C string argument; null and text that is not UTF-8 are `None`.
///
/// # Safety
///
/// `text` is null or a valid NUL-terminated string that lives for `'a`.
unsafe fn c_text<'a>(text: *const c_char) -> Option<&'a str> {
    if text.is_null() {
        return None;
    }
    // SAFETY: not null, so the caller's contract makes it a valid NUL-terminated string.
    unsafe { CStr::from_ptr(text) }.to_str().ok()
}

/// A store key's length in bytes.
const STORE_KEY_LEN: usize = 32;

/// C entry point for a host without a JVM (the iOS plugin): [`call_for_machine`] with the
/// machine's store as a path and a raw key. `store_path` and `store_key` are the store `init`
/// opens in place of any the request names; when either is null, the path is not UTF-8 or
/// the key is not 32 bytes, `init` is refused. The key is read during the call and not kept: the caller wipes its
/// buffer. `shared_as` is this process's holder name when another process opens the same store
/// (`init`'s `sharedAs`, in place of any the request names); null, or not UTF-8, opens the
/// store unshared. Blocks the calling thread. Free the result with [`crate::trinity_crypto_free`].
///
/// # Safety
///
/// - `user_id`, `device_id`, `request`, `store_path` and `shared_as` are each null or a valid
///   NUL-terminated string that is not changed during the call.
/// - `store_key` is null or points to `store_key_len` readable bytes that are not changed
///   during the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn trinity_crypto_call_for_machine(
    user_id: *const c_char,
    device_id: *const c_char,
    request: *const c_char,
    store_path: *const c_char,
    store_key: *const u8,
    store_key_len: usize,
    shared_as: *const c_char,
) -> *mut c_char {
    // Everything unwinds into this: a panic that left an `extern "C"` function would abort.
    let response = catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: the caller's contract, passed on unchanged for each string.
        let (Some(user_id), Some(device_id), Some(request)) =
            (unsafe { (c_text(user_id), c_text(device_id), c_text(request)) })
        else {
            return error_response("user ID, device ID and request must be UTF-8 strings");
        };
        // SAFETY: as above for the path and the holder name; the key is not null here, so it
        // is `store_key_len` readable bytes. Only a store key's length is read: no other can
        // open a store.
        let store = unsafe {
            match (c_text(store_path), store_key.is_null()) {
                (Some(path), false) if store_key_len == STORE_KEY_LEN => Some(HostStore {
                    path,
                    key: std::slice::from_raw_parts(store_key, store_key_len),
                    shared_as: c_text(shared_as),
                }),
                _ => None,
            }
        };
        call_for_machine(user_id, device_id, request, store.as_ref())
    }))
    .unwrap_or_else(|payload| {
        respond(Err(CallError::new("Panic", panic_message(&*payload)))).to_string()
    });
    // serde_json escapes NUL, so the response never contains one.
    CString::new(response)
        .expect("JSON has no NUL byte")
        .into_raw()
}

#[cfg(test)]
mod tests {
    use std::ffi::{CStr, CString};
    use std::ptr;

    use serde_json::{Value, json};

    use super::{HostStore, call_for_machine, trinity_crypto_call_for_machine};
    use crate::tests::unique_user;

    fn answer(user: &str, request: Value, store: Option<&HostStore<'_>>) -> Value {
        serde_json::from_str(&call_for_machine(user, "HOST", &request.to_string(), store)).unwrap()
    }

    fn request(user: &str, method: &str, params: Value) -> Value {
        json!({ "method": method, "userId": user, "deviceId": "HOST", "params": params })
    }

    #[test]
    fn init_without_a_host_store_is_refused_and_never_opens_memory() {
        let user = unique_user("hostnostore");
        let response = answer(&user, request(&user, "init", json!({})), None);
        assert_eq!(response["error"]["code"], "StoreUnavailable", "{response}");
        let after = answer(&user, request(&user, "identityKeys", Value::Null), None);
        assert_eq!(after["error"]["code"], "UnknownMachine", "{after}");
    }

    #[test]
    fn init_uses_the_host_store_and_ignores_the_callers() {
        let user = unique_user("hoststore");
        let dir = std::env::temp_dir().join(format!(
            "trinity-host-{}-{}",
            std::process::id(),
            user.trim_start_matches('@').replace(':', "_")
        ));
        let path = dir.to_str().unwrap().to_owned();
        let key = [7u8; 32];
        let store = HostStore {
            path: &path,
            key: &key,
            shared_as: None,
        };
        // A caller's memory request and a caller's key are both replaced by the host's store.
        let caller = json!({ "storeKey": "AAAA", "storePath": "/elsewhere" });
        let opened = answer(&user, request(&user, "init", caller), Some(&store));
        assert!(opened.get("error").is_none(), "{opened}");
        let first = opened["result"]["identityKeys"].clone();
        answer(&user, request(&user, "close", Value::Null), None);
        // The account came from the host's store: reopening it gives the same identity.
        let reopened = answer(&user, request(&user, "init", Value::Null), Some(&store));
        assert_eq!(reopened["result"]["identityKeys"], first, "{reopened}");
        assert!(dir.join("matrix-sdk-crypto.sqlite3").exists());
        answer(&user, request(&user, "close", Value::Null), None);
        // Another key does not open it.
        let wrong = HostStore {
            path: &path,
            key: &[8u8; 32],
            shared_as: None,
        };
        let refused = answer(&user, request(&user, "init", Value::Null), Some(&wrong));
        assert!(refused.get("error").is_some(), "{refused}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_host_alone_says_whether_the_store_is_shared_and_as_whom() {
        let user = unique_user("hostshared");
        let dir = std::env::temp_dir().join(format!(
            "trinity-host-shared-{}-{}",
            std::process::id(),
            user.trim_start_matches('@').replace(':', "_")
        ));
        let path = dir.to_str().unwrap().to_owned();
        let key = [7u8; 32];
        let holder = |shared_as: Option<&'static str>| HostStore {
            path: &path,
            key: &key,
            shared_as,
        };
        let caller = json!({ "sharedAs": "caller" });
        let opened = answer(
            &user,
            request(&user, "init", caller),
            Some(&holder(Some("app"))),
        );
        assert!(opened.get("error").is_none(), "{opened}");
        // The open machine is the host's holder, not the caller's: only that name finds it.
        let same = answer(
            &user,
            request(&user, "init", Value::Null),
            Some(&holder(Some("app"))),
        );
        assert!(same.get("error").is_none(), "{same}");
        for other in [Some("caller"), None] {
            let refused = answer(
                &user,
                request(&user, "init", Value::Null),
                Some(&holder(other)),
            );
            assert_eq!(refused["error"]["code"], "AlreadyOpen", "{refused}");
        }
        answer(&user, request(&user, "close", Value::Null), None);
        // Without a holder from the host the caller's name opens nothing shared.
        let caller = json!({ "sharedAs": "caller" });
        let unshared = answer(&user, request(&user, "init", caller), Some(&holder(None)));
        assert!(unshared.get("error").is_none(), "{unshared}");
        let refused = answer(
            &user,
            request(&user, "init", Value::Null),
            Some(&holder(Some("caller"))),
        );
        assert_eq!(refused["error"]["code"], "AlreadyOpen", "{refused}");
        answer(&user, request(&user, "close", Value::Null), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_request_for_another_machine_fails_alone() {
        let user = unique_user("hostother");
        let batch = json!([
            request(&user, "init", Value::Null),
            { "method": "identityKeys", "userId": "@someone:else", "deviceId": "HOST" },
            { "method": "identityKeys", "userId": user, "deviceId": "OTHER" },
        ]);
        let answers = answer(&user, batch, None);
        assert_eq!(answers[0]["error"]["code"], "StoreUnavailable");
        assert_eq!(answers[1]["error"]["code"], "InvalidRequest");
        assert_eq!(answers[2]["error"]["code"], "InvalidRequest");
    }

    #[test]
    fn a_malformed_init_is_refused_before_the_store_key_goes_in() {
        // Not a Matrix user ID: the request cannot parse, and that is found before the host's
        // store is consulted (without one, a well-formed init gets StoreUnavailable).
        let key = [7u8; 32];
        let store = HostStore {
            path: "/nonexistent",
            key: &key,
            shared_as: None,
        };
        for store in [None, Some(&store)] {
            let response = answer(
                "not-a-user",
                request("not-a-user", "init", json!({})),
                store,
            );
            assert_eq!(response["error"]["code"], "InvalidRequest", "{response}");
        }
    }

    /// Calls the C entry and frees its answer with the library's free function.
    fn c_answer(
        user: Option<&str>,
        request: Option<&[u8]>,
        path: Option<&str>,
        key: Option<&[u8]>,
    ) -> Value {
        let text = |text: &[u8]| CString::new(text).unwrap();
        let (user, device) = (user.map(|user| text(user.as_bytes())), text(b"HOST"));
        let (request, path) = (request.map(text), path.map(|path| text(path.as_bytes())));
        let pointer =
            |text: &Option<CString>| text.as_ref().map_or(ptr::null(), |text| text.as_ptr());
        // SAFETY: every pointer is null or a live NUL-terminated string, and the key pointer
        // is null or `len` readable bytes.
        let response = unsafe {
            trinity_crypto_call_for_machine(
                pointer(&user),
                device.as_ptr(),
                pointer(&request),
                pointer(&path),
                key.map_or(ptr::null(), <[u8]>::as_ptr),
                key.map_or(0, <[u8]>::len),
                ptr::null(),
            )
        };
        assert!(!response.is_null());
        // SAFETY: the entry returned a NUL-terminated string that is freed once, below.
        let answer = serde_json::from_slice(unsafe { CStr::from_ptr(response) }.to_bytes());
        // SAFETY: the pointer came from the entry and nothing reads it after this.
        unsafe { crate::trinity_crypto_free(response) };
        answer.unwrap()
    }

    fn c_request(user: &str, method: &str) -> Vec<u8> {
        request(user, method, Value::Null).to_string().into_bytes()
    }

    #[test]
    fn the_c_entry_opens_the_callers_store() {
        let user = unique_user("chost");
        let dir = std::env::temp_dir().join(format!(
            "trinity-c-host-{}-{}",
            std::process::id(),
            user.trim_start_matches('@').replace(':', "_")
        ));
        let init = request(&user, "init", json!({ "storePath": "/elsewhere" })).to_string();
        let opened = c_answer(
            Some(&user),
            Some(init.as_bytes()),
            dir.to_str(),
            Some(&[7; 32]),
        );
        assert!(opened.get("error").is_none(), "{opened}");
        assert!(dir.join("matrix-sdk-crypto.sqlite3").exists());
        c_answer(Some(&user), Some(&c_request(&user, "close")), None, None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_c_entry_refuses_init_without_both_a_path_and_a_key() {
        let user = unique_user("chostnostore");
        let init = c_request(&user, "init");
        for (path, key) in [
            (None, None),
            (Some("/nonexistent"), None),
            (None, Some(&[7u8; 32][..])),
            (Some("/nonexistent"), Some(&[7u8; 31][..])),
            (Some("/nonexistent"), Some(&[][..])),
        ] {
            let response = c_answer(Some(&user), Some(&init), path, key);
            assert_eq!(response["error"]["code"], "StoreUnavailable", "{response}");
        }
    }

    #[test]
    fn the_c_entry_fails_a_request_for_another_machine_alone() {
        let user = unique_user("chostother");
        let batch = json!([
            { "method": "identityKeys", "userId": "@someone:else", "deviceId": "HOST" },
            request(&user, "pollEvents", Value::Null),
        ])
        .to_string();
        let answers = c_answer(Some(&user), Some(batch.as_bytes()), None, None);
        assert_eq!(answers[0]["error"]["code"], "InvalidRequest", "{answers}");
        // The host's own machine got through to the crate, which has no such machine open.
        assert_eq!(answers[1]["error"]["code"], "UnknownMachine", "{answers}");
    }

    #[test]
    fn the_c_entry_answers_null_and_non_utf8_input_with_an_error() {
        let user = unique_user("chostnull");
        let poll = c_request(&user, "pollEvents");
        for (user, request) in [
            (None, Some(&poll[..])),
            (Some(user.as_str()), None),
            (Some(user.as_str()), Some(&[b'{', 0xff, b'}'][..])),
        ] {
            let response = c_answer(user, request, None, None);
            assert_eq!(response["error"]["code"], "InvalidRequest", "{response}");
        }
        // SAFETY: freeing null is allowed and does nothing.
        unsafe { crate::trinity_crypto_free(ptr::null_mut()) };
    }

    #[test]
    fn single_and_batch_answer_in_their_shape() {
        let user = unique_user("hostshape");
        let single = answer(&user, request(&user, "pollEvents", Value::Null), None);
        assert!(single.is_object(), "{single}");
        let batch = answer(
            &user,
            json!([request(&user, "pollEvents", Value::Null)]),
            None,
        );
        assert_eq!(batch.as_array().map(Vec::len), Some(1), "{batch}");
        let invalid = answer(&user, json!(3), None);
        assert_eq!(invalid["error"]["code"], "InvalidRequest");
    }
}
