use std::time::Duration;

use matrix_sdk_common::ruma::user_id;
use matrix_sdk_crypto::store::CryptoStore as _;
use matrix_sdk_crypto::store::types::BackupDecryptionKey;
use matrix_sdk_sqlite::SqliteCryptoStore;
use serde_json::{Value, json};

use super::{invoke, ok, temp_store, unique_user};

/// The store as a second process holds it: its own connection, and the lease under `holder`
/// for `lease_ms`, taken once the machine's last lease has run out.
fn other_holder(dir: &std::path::Path, key_byte: u8, lease_ms: u32) -> SqliteCryptoStore {
    crate::RUNTIME.block_on(async {
        let store = SqliteCryptoStore::open_with_key(dir, Some(&[key_byte; 32]))
            .await
            .unwrap();
        for _ in 0..200 {
            let taken = store
                .try_take_leased_lock(lease_ms, "trinity-crypto", "nse")
                .await
                .unwrap();
            if taken.is_some() {
                return store;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the machine never let its lease go");
    })
}

#[test]
fn a_shared_machine_reloads_what_another_holder_wrote() {
    // The other holder's store needs the runtime when it is dropped too.
    let _runtime = crate::RUNTIME.enter();
    let user = unique_user("shared");
    let (dir, key) = temp_store("shared", 7);
    let params = json!({ "storePath": dir, "storeKey": key, "sharedAs": "app" });
    ok(&user, "S", "init", params);
    // Loads the machine's own copy of the list.
    assert_eq!(ok(&user, "S", "trackedUsers", json!({})), json!([]));

    let other = other_holder(&dir, 7, 1);
    crate::RUNTIME.block_on(async {
        other
            .save_tracked_users(&[(user_id!("@elsewhere:localhost"), false)])
            .await
            .unwrap();
    });

    assert_eq!(
        ok(&user, "S", "trackedUsers", json!({})),
        json!(["@elsewhere:localhost"])
    );
}

#[test]
fn a_rebuilt_machine_keeps_its_settings_and_reports_the_rebuild() {
    let _runtime = crate::RUNTIME.enter();
    let user = unique_user("rebuilt");
    let (dir, key) = temp_store("rebuilt", 10);
    let params = json!({ "storePath": dir, "storeKey": key, "sharedAs": "app" });
    ok(&user, "R", "init", params);
    let disabled = json!({ "enabled": false });
    assert_eq!(
        ok(&user, "R", "roomKeyRequestsEnabled", disabled),
        json!(false)
    );
    let rebuilt = json!({ "type": "machineRebuilt" });
    let polled = ok(&user, "R", "pollEvents", json!({}));
    assert!(!polled["events"].as_array().unwrap().contains(&rebuilt));

    let _other = other_holder(&dir, 10, 1);

    assert_eq!(
        ok(&user, "R", "roomKeyRequestsEnabled", json!({})),
        json!(false)
    );
    let polled = ok(&user, "R", "pollEvents", json!({}));
    assert_eq!(polled["events"], json!([rebuilt]), "{polled}");
}

/// A shared machine holding one room key that is not backed up yet.
fn shared_with_a_room_key(name: &str, key_byte: u8) -> (String, std::path::PathBuf) {
    let (_, bob) = super::backup::bob_with_a_room_key();
    let exported = ok(&bob, "BOB", "exportRoomKeys", json!({}));
    let user = unique_user(name);
    let (dir, key) = temp_store(name, key_byte);
    let params = json!({ "storePath": dir, "storeKey": key, "sharedAs": "app" });
    ok(&user, "K", "init", params);
    let imported = json!({ "exportedRoomKeys": exported });
    ok(&user, "K", "importExportedRoomKeys", imported);
    (user, dir)
}

#[test]
fn a_rebuilt_machine_keeps_uploading_to_a_backup_enabled_with_its_public_key() {
    let _runtime = crate::RUNTIME.enter();
    let (user, dir) = shared_with_a_room_key("backupon", 11);
    let public = BackupDecryptionKey::new()
        .megolm_v1_public_key()
        .to_base64();
    let enable = json!({ "publicKeyBase64": public, "version": "1" });
    ok(&user, "K", "enableBackupV1", enable);

    let _other = other_holder(&dir, 11, 1);

    assert_eq!(ok(&user, "K", "isBackupEnabled", json!({})), json!(true));
    let request = ok(&user, "K", "backupRoomKeys", json!({}));
    assert_eq!(request["version"], json!("1"), "{request}");
}

#[test]
fn a_rebuilt_machine_keeps_a_disabled_backup_disabled() {
    let _runtime = crate::RUNTIME.enter();
    let (user, dir) = shared_with_a_room_key("backupoff", 12);
    let key = BackupDecryptionKey::new();
    let enable = json!({
        "publicKeyBase64": key.megolm_v1_public_key().to_base64(),
        "version": "1",
    });
    ok(&user, "K", "enableBackupV1", enable);
    let saved = json!({ "decryptionKeyBase64": key.to_base64(), "version": "1" });
    ok(&user, "K", "saveBackupDecryptionKey", saved);
    ok(&user, "K", "disableBackup", json!({}));

    let _other = other_holder(&dir, 12, 1);

    assert_eq!(ok(&user, "K", "isBackupEnabled", json!({})), json!(false));
    assert_eq!(ok(&user, "K", "backupRoomKeys", json!({})), json!(null));
}

#[test]
fn a_batch_stops_waiting_for_the_lease_after_one_call_timed_out() {
    let _runtime = crate::RUNTIME.enter();
    let user = unique_user("busybatch");
    let (dir, key) = temp_store("busybatch", 13);
    let params = json!({ "storePath": dir, "storeKey": key, "sharedAs": "app" });
    ok(&user, "Q", "init", params);

    let _other = other_holder(&dir, 13, 60_000);

    let item = json!({ "method": "trackedUsers", "userId": user, "deviceId": "Q", "params": {} });
    let started = std::time::Instant::now();
    let answers: Value =
        serde_json::from_str(&crate::call_batch(&json!([item, item, item]).to_string())).unwrap();
    for answer in answers.as_array().unwrap() {
        assert_eq!(answer["error"]["code"], json!("StoreBusy"), "{answers}");
    }
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "{:?}",
        started.elapsed()
    );
    // A single call waits again: the timeout of a batch ends with it.
    let started = std::time::Instant::now();
    let response = invoke(&user, "Q", "trackedUsers", json!({}));
    assert_eq!(response["error"]["code"], json!("StoreBusy"), "{response}");
    assert!(started.elapsed() >= Duration::from_secs(3));
}

#[test]
fn a_sync_input_and_init_in_a_batch_still_wait_for_the_lease() {
    let _runtime = crate::RUNTIME.enter();
    let user = unique_user("patient");
    let (dir, key) = temp_store("patient", 15);
    let params = json!({ "storePath": dir, "storeKey": key, "sharedAs": "app" });
    ok(&user, "P", "init", params);
    let starting = unique_user("patientinit");
    let (start_dir, start_key) = temp_store("patientinit", 16);
    let busy = json!({ "method": "trackedUsers", "userId": user, "deviceId": "P", "params": {} });
    let batch = |second: Value| -> Value {
        let items = json!([busy, second]).to_string();
        serde_json::from_str(&crate::call_batch(&items)).unwrap()
    };

    // Both leases outlast the first call's wait and end within the second's.
    let _held = other_holder(&dir, 15, 4_500);
    let _held_start = other_holder(&start_dir, 16, 4_500);
    let init = json!({
        "method": "init", "userId": starting, "deviceId": "P",
        "params": { "storePath": start_dir, "storeKey": start_key, "sharedAs": "app" },
    });
    let answers = batch(init);
    assert_eq!(answers[0]["error"]["code"], json!("StoreBusy"), "{answers}");
    assert!(answers[1].get("error").is_none(), "{answers}");

    let _held = other_holder(&dir, 15, 4_500);
    let sync = json!({
        "method": "receiveSyncChanges", "userId": user, "deviceId": "P",
        "params": {
            "toDeviceEvents": "[]",
            "changedDevices": { "changed": [], "left": [] },
            "oneTimeKeysCounts": { "signed_curve25519": 50 },
        },
    });
    let answers = batch(sync);
    assert_eq!(answers[0]["error"]["code"], json!("StoreBusy"), "{answers}");
    assert!(answers[1].get("error").is_none(), "{answers}");
}

#[test]
fn a_host_batch_stops_waiting_for_the_lease_after_one_call_timed_out() {
    let _runtime = crate::RUNTIME.enter();
    let user = unique_user("hostbusybatch");
    let (dir, _) = temp_store("hostbusybatch", 17);
    let path = dir.to_str().unwrap().to_owned();
    let store = crate::host::HostStore {
        path: &path,
        key: &[17; 32],
        shared_as: Some("app"),
    };
    let run = |request: Value| -> Value {
        let answer = crate::host::call_for_machine(&user, "H", &request.to_string(), Some(&store));
        serde_json::from_str(&answer).unwrap()
    };
    let init = run(json!({ "method": "init", "userId": user, "deviceId": "H", "params": {} }));
    assert!(init.get("error").is_none(), "{init}");

    let _other = other_holder(&dir, 17, 60_000);

    let item = json!({ "method": "trackedUsers", "userId": user, "deviceId": "H", "params": {} });
    let started = std::time::Instant::now();
    let answers = run(json!([item, item, item]));
    for answer in answers.as_array().unwrap() {
        assert_eq!(answer["error"]["code"], json!("StoreBusy"), "{answers}");
    }
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn a_rebuilt_machine_keeps_the_backup_upstream_restores_when_the_caller_set_none() {
    let _runtime = crate::RUNTIME.enter();
    let (user, dir) = shared_with_a_room_key("backupunset", 18);
    let key = BackupDecryptionKey::new();
    let saved = json!({ "decryptionKeyBase64": key.to_base64(), "version": "1" });
    ok(&user, "K", "saveBackupDecryptionKey", saved);

    let _other = other_holder(&dir, 18, 1);

    assert_eq!(ok(&user, "K", "isBackupEnabled", json!({})), json!(true));
}

#[test]
fn the_rebuild_comes_before_the_events_of_the_call_that_rebuilt() {
    let _runtime = crate::RUNTIME.enter();
    let (_, bob) = super::backup::bob_with_a_room_key();
    let exported = ok(&bob, "BOB", "exportRoomKeys", json!({}));
    let user = unique_user("rebuildorder");
    let (dir, key) = temp_store("rebuildorder", 14);
    let params = json!({ "storePath": dir, "storeKey": key, "sharedAs": "app" });
    ok(&user, "O", "init", params);
    ok(&user, "O", "pollEvents", json!({}));

    let _other = other_holder(&dir, 14, 1);

    let imported = json!({ "exportedRoomKeys": exported });
    ok(&user, "O", "importExportedRoomKeys", imported);
    let polled = ok(&user, "O", "pollEvents", json!({}));
    let types: Vec<&str> = polled["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|event| event["type"].as_str())
        .collect();
    assert_eq!(types.first(), Some(&"machineRebuilt"), "{polled}");
    assert!(types.contains(&"roomKeysReceived"), "{polled}");
}

#[test]
fn a_call_answers_store_busy_while_another_holder_keeps_the_lease() {
    // The other holder's store needs the runtime when it is dropped too.
    let _runtime = crate::RUNTIME.enter();
    let user = unique_user("busy");
    let (dir, key) = temp_store("busy", 8);
    let params = json!({ "storePath": dir, "storeKey": key, "sharedAs": "app" });
    ok(&user, "B", "init", params.clone());

    let other = other_holder(&dir, 8, 60_000);

    let response = invoke(&user, "B", "trackedUsers", json!({}));
    assert_eq!(response["error"]["code"], json!("StoreBusy"), "{response}");
    // A call after that one waits again: the other holder is gone in a moment.
    crate::RUNTIME.block_on(async {
        other
            .try_take_leased_lock(300, "trinity-crypto", "nse")
            .await
            .unwrap();
    });
    assert_eq!(ok(&user, "B", "trackedUsers", json!({})), json!([]));
    // The open machine is still the one `init` answers with, under the same holder only.
    ok(&user, "B", "init", params);
    let renamed = json!({ "storePath": dir, "storeKey": key, "sharedAs": "nse" });
    let response = invoke(&user, "B", "init", renamed);
    assert_eq!(
        response["error"]["code"],
        json!("AlreadyOpen"),
        "{response}"
    );
}

#[test]
fn shared_as_needs_a_sqlite_store() {
    let user = unique_user("sharedmemory");
    let response = invoke(&user, "M", "init", json!({ "sharedAs": "app" }));
    assert_eq!(
        response["error"]["code"],
        json!("InvalidRequest"),
        "{response}"
    );
    let (dir, key) = temp_store("sharedunnamed", 9);
    let unnamed = json!({ "storePath": dir, "storeKey": key, "sharedAs": "" });
    let response = invoke(&user, "M", "init", unnamed);
    assert_eq!(
        response["error"]["code"],
        json!("InvalidRequest"),
        "{response}"
    );
}
