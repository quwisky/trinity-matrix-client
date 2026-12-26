//! One machine per (user, device), and the calls it answers.
//!
//! The calls are ported from matrix-sdk-crypto-wasm v18.9.0 `src/machine.rs` and
//! `src/store.rs` (Apache-2.0, see `LICENSE-APACHE`); argument names are the WASM ones.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use base64::Engine as _;
use matrix_sdk_common::cross_process_lock::{CrossProcessLockGuard, CrossProcessLockState};
use matrix_sdk_common::ruma::{OwnedDeviceId, OwnedUserId};
use matrix_sdk_crypto::{OlmMachine, OlmMachineBuilder};
use matrix_sdk_sqlite::SqliteCryptoStore;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex, MutexGuard};
use zeroize::Zeroizing;

use crate::backup;
use crate::bundles;
use crate::dehydrated::{self, Rehydration};
use crate::devices;
use crate::error::{CallError, CallResult};
use crate::events;
use crate::lease::{PATIENT_METHODS, Shared};
use crate::secrets;
use crate::settings;
use crate::sync;
use crate::verification;

pub(crate) type MachineKey = (OwnedUserId, OwnedDeviceId);

/// Which store a machine was opened on; the key only as a hash.
#[derive(PartialEq, Eq)]
struct StoreIdentity {
    path: Option<PathBuf>,
    key_hash: Option<[u8; 32]>,
    shared_as: Option<String>,
}

/// The backup the caller last set, `None` for a disabled one. Upstream keeps it in memory only
/// and a rebuild would restore whatever the store says (nothing for a public key alone).
type Backup = Option<Value>;

struct OpenMachine {
    machine: OlmMachine,
    store: StoreIdentity,
    /// Goes with the machine; `init` drops it too.
    rehydration: Rehydration,
    /// Goes with the machine. `init` on the open machine keeps it: a push sends one while the
    /// person still approves the upload of the keys.
    cross_signing_reset: devices::CrossSigningReset,
    shared: Option<Shared>,
    /// Carried over a rebuild; unset until the caller enables or disables a backup.
    backup: Option<Backup>,
}

impl OpenMachine {
    /// The lease for one call, none for a store of this process alone.
    async fn enter(
        &mut self,
        key: &MachineKey,
        slot: &Slot,
        patient: bool,
    ) -> CallResult<Option<CrossProcessLockGuard>> {
        let Some(shared) = &self.shared else {
            return Ok(None);
        };
        let state = shared.lease(patient).await?;
        if matches!(state, CrossProcessLockState::Dirty(_)) {
            let machine = build(key, Some(shared.store.clone())).await?;
            // The state the caller set that upstream keeps in memory only. Lost: verifications
            // in flight, a rehydration, an uncommitted cross-signing reset, and the ids of
            // outgoing requests not marked as sent.
            machine.set_room_key_requests_enabled(self.machine.are_room_key_requests_enabled());
            match &self.backup {
                Some(Some(enabled)) => {
                    backup::enable_backup_v1(&machine, params(enabled.clone())?).await?;
                }
                // Disabling resets every room key's backup flag: not again for nothing.
                Some(None) if machine.backup_machine().enabled().await => {
                    machine.backup_machine().disable_backup().await?;
                }
                Some(None) => {}
                None => {}
            }
            // Only now: a failure above leaves the store dirty, so the next call rebuilds.
            shared.lock.clear_dirty();
            {
                let mut queue = events(slot);
                // Subscribing drops the watches too: they hold the old machine's objects.
                queue.subscribe(&machine);
                // The other holder's writes raised no event here: the host checks again.
                queue.push(json!({ "type": "machineRebuilt" }));
            }
            self.machine = machine;
            self.rehydration = None;
            // shortcut: the held reset writes through the machine that made it, so its commit
            // fails here after the keys were uploaded (a push for a shared store during the
            // upload's approval), and the person resets again; commit through the held handle
            // and rebuild once more before the iOS app ships.
            self.cross_signing_reset = None;
        }
        Ok(Some(state.into_guard()))
    }
}

/// A device's slot. The machine mutex is held for a whole call, so calls for one device
/// never interleave; `None` means not open (never opened, closed, or dropped after a panic or a
/// sync input the store could not save).
/// The event queue outlives a panic (its events are still delivered) but not a `close`.
#[derive(Default)]
struct Device {
    machine: Mutex<Option<OpenMachine>>,
    events: std::sync::Mutex<events::Queue>,
}

type Slot = Arc<Device>;

/// Held only while events move: never across an await, and nothing waits for another lock
/// while holding it (a call takes it while holding the machine lock, never the other way).
fn events(slot: &Slot) -> std::sync::MutexGuard<'_, events::Queue> {
    slot.events
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Lock order: a slot, then the registry. The registry lock is never held while waiting
/// for a slot.
static MACHINES: LazyLock<Mutex<HashMap<MachineKey, Slot>>> = LazyLock::new(Default::default);

const MACHINE_METHODS: &[&str] = &[
    "identityKeys",
    "outgoingRequests",
    "markRequestAsSent",
    "receiveSyncChanges",
    "updateTrackedUsers",
    "getMissingSessions",
    "shareRoomKey",
    "encryptRoomEvent",
    "decryptRoomEvent",
    "getRoomEventEncryptionInfo",
    "exportRoomKeys",
    "importExportedRoomKeys",
    "importBackedUpRoomKeys",
    "roomKeyCounts",
    "backupRoomKeys",
    "getBackupKeys",
    "saveBackupDecryptionKey",
    "enableBackupV1",
    "disableBackup",
    "isBackupEnabled",
    "verifyBackup",
    "sign",
    "getDevice",
    "getUserDevices",
    "usersWithoutDevices",
    "getIdentity",
    "setLocalTrust",
    "verifyDevice",
    "encryptToDeviceEvent",
    "verifyIdentity",
    "withdrawVerification",
    "pinCurrentMasterKey",
    "queryKeysForUsers",
    "trackedUsers",
    "markAllTrackedUsersAsDirty",
    "crossSigningStatus",
    "resetCrossSigning",
    "commitCrossSigningReset",
    "exportCrossSigningKeys",
    "importCrossSigningKeys",
    "getVerificationRequest",
    "getVerificationRequests",
    "getVerification",
    "receiveVerificationEvent",
    "requestDeviceVerification",
    "requestIdentityVerification",
    "verificationRequestContent",
    "acceptVerificationRequest",
    "cancelVerificationRequest",
    "startSas",
    "generateQrCode",
    "scanQrCode",
    "acceptSas",
    "confirmSas",
    "cancelSas",
    "cancelQr",
    "confirmQrScanning",
    "reciprocateQr",
    "qrCodeBytes",
    "receiveSyncChangesMsc4186",
    "encryptStateEvent",
    "invalidateGroupSession",
    "getRoomSettings",
    "setRoomSettings",
    "roomKeyRequestsEnabled",
    "getSecretsFromInbox",
    "deleteSecretsFromInbox",
    "pushSecretToVerifiedDevices",
    "exportSecretsBundle",
    "importSecretsBundle",
    "buildRoomKeyBundle",
    "shareRoomKeyBundleData",
    "getReceivedRoomKeyBundleData",
    "receiveRoomKeyBundle",
    "getPendingKeyBundleDetailsForRoom",
    "getAllRoomsPendingKeyBundles",
    "storeRoomPendingKeyBundle",
    "clearRoomPendingKeyBundle",
    "hasDownloadedAllRoomKeys",
    "setHasDownloadedAllRoomKeys",
    "createDehydratedDevice",
    "getDehydratedDeviceKey",
    "saveDehydratedDeviceKey",
    "rehydrateDevice",
    "receiveRehydratedEvents",
    "dropRehydratedDevice",
    #[cfg(test)]
    "debugRehydration",
    #[cfg(test)]
    "debugPanic",
    #[cfg(test)]
    "debugWatches",
    #[cfg(test)]
    "debugHold",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    method: String,
    user_id: OwnedUserId,
    device_id: OwnedDeviceId,
    #[serde(default)]
    params: Value,
}

fn params<T: DeserializeOwned>(params: Value) -> CallResult<T> {
    Ok(serde_json::from_value(if params.is_null() {
        json!({})
    } else {
        params
    })?)
}

fn unknown_machine() -> CallError {
    CallError::new("UnknownMachine", "call init for this user and device first")
}

/// Drops the machine if the call holding it panics: the store keeps what was written, and
/// the next `init` reloads from it instead of reusing half-updated memory.
/// The verification watches go too: they hold the dead machine's objects, store and account.
struct DropOnPanic<'a>(MutexGuard<'a, Option<OpenMachine>>, &'a Slot);

impl Drop for DropOnPanic<'_> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            *self.0 = None;
            events(self.1).watches.clear();
        }
    }
}

pub async fn dispatch(request: Request) -> CallResult {
    let key = (request.user_id, request.device_id);
    let method = request.method.as_str();
    match method {
        "init" => return init(key, request.params).await,
        "close" => return close(&key).await,
        "pollEvents" => return poll_events(&key).await,
        _ if !MACHINE_METHODS.contains(&method) => {
            return Err(CallError::new(
                "UnknownMethod",
                format!("unknown method {method}"),
            ));
        }
        _ => {}
    }
    let slot = MACHINES
        .lock()
        .await
        .get(&key)
        .cloned()
        .ok_or_else(unknown_machine)?;
    #[cfg(test)]
    if method == "debugWatches" {
        return Ok(json!(events(&slot).watches.len()));
    }
    let mut guard = DropOnPanic(lock_slot(&key, &slot).await, &slot);
    let open = guard.0.as_mut().ok_or_else(unknown_machine)?;
    let lease = open
        .enter(&key, &slot, PATIENT_METHODS.contains(&method))
        .await?;
    let mut found = verification::Found::default();
    let enabled = (method == "enableBackupV1").then(|| request.params.clone());
    let result = run(
        &open.machine,
        &mut open.rehydration,
        &mut open.cross_signing_reset,
        method,
        request.params,
        &mut found,
    )
    .await;
    if result.is_ok() && matches!(method, "enableBackupV1" | "disableBackup") {
        open.backup = Some(enabled);
    }
    // Coop budgeting could make a ready event look pending; the drain must see everything.
    tokio::task::unconstrained(async {
        let mut queue = events(&slot);
        queue.drain();
        queue.watches.add(found);
    })
    .await;
    if unsaved_sync_input(method, &result) {
        drop(lease);
        *guard.0 = None;
        let mut queue = events(&slot);
        queue.watches.clear();
        // On Android a push can fail here and the next one reload the machine: this tells the app,
        // whose own calls would then see nothing wrong.
        queue.push(json!({ "type": "machineDropped" }));
    }
    result
}

/// Decrypting to-device messages moves their Olm sessions in memory before anything is saved.
/// A machine whose store then failed can never read those messages again, so it goes, and the
/// next `init` reloads one that can.
fn unsaved_sync_input(method: &str, result: &CallResult) -> bool {
    matches!(method, "receiveSyncChanges" | "receiveSyncChangesMsc4186")
        && matches!(result, Err(error) if error.code == "StoreError")
}

async fn run(
    machine: &OlmMachine,
    rehydration: &mut Rehydration,
    cross_signing_reset: &mut devices::CrossSigningReset,
    method: &str,
    args: Value,
    found: &mut verification::Found,
) -> CallResult {
    match method {
        "identityKeys" => Ok(identity_keys(machine)),
        "outgoingRequests" => sync::outgoing_requests(machine).await,
        "markRequestAsSent" => sync::mark_request_as_sent(machine, params(args)?).await,
        "receiveSyncChanges" => sync::receive_sync_changes(machine, params(args)?).await,
        "updateTrackedUsers" => sync::update_tracked_users(machine, params(args)?).await,
        "getMissingSessions" => sync::get_missing_sessions(machine, params(args)?).await,
        "shareRoomKey" => sync::share_room_key(machine, params(args)?).await,
        "encryptRoomEvent" => sync::encrypt_room_event(machine, params(args)?).await,
        "decryptRoomEvent" => sync::decrypt_room_event(machine, params(args)?).await,
        "getRoomEventEncryptionInfo" => {
            sync::get_room_event_encryption_info(machine, params(args)?).await
        }
        "exportRoomKeys" => backup::export_room_keys(machine).await,
        "importExportedRoomKeys" => backup::import_exported_room_keys(machine, params(args)?).await,
        "importBackedUpRoomKeys" => {
            backup::import_backed_up_room_keys(machine, params(args)?).await
        }
        "roomKeyCounts" => backup::room_key_counts(machine).await,
        "backupRoomKeys" => backup::backup_room_keys(machine).await,
        "getBackupKeys" => backup::get_backup_keys(machine).await,
        "saveBackupDecryptionKey" => {
            backup::save_backup_decryption_key(machine, params(args)?).await
        }
        "enableBackupV1" => backup::enable_backup_v1(machine, params(args)?).await,
        "disableBackup" => backup::disable_backup(machine).await,
        "isBackupEnabled" => backup::is_backup_enabled(machine).await,
        "verifyBackup" => backup::verify_backup(machine, params(args)?).await,
        "sign" => backup::sign(machine, params(args)?).await,
        "getDevice" => devices::get_device(machine, params(args)?).await,
        "getUserDevices" => devices::get_user_devices(machine, params(args)?).await,
        "usersWithoutDevices" => devices::users_without_devices(machine, params(args)?).await,
        "getIdentity" => devices::get_identity(machine, params(args)?).await,
        "setLocalTrust" => devices::set_local_trust(machine, params(args)?).await,
        "verifyDevice" => devices::verify_device(machine, params(args)?).await,
        "encryptToDeviceEvent" => devices::encrypt_to_device_event(machine, params(args)?).await,
        "verifyIdentity" => devices::verify_identity(machine, params(args)?).await,
        "withdrawVerification" => devices::withdraw_verification(machine, params(args)?).await,
        "pinCurrentMasterKey" => devices::pin_current_master_key(machine, params(args)?).await,
        "queryKeysForUsers" => devices::query_keys_for_users(machine, params(args)?),
        "trackedUsers" => devices::tracked_users(machine).await,
        "markAllTrackedUsersAsDirty" => devices::mark_all_tracked_users_as_dirty(machine).await,
        "crossSigningStatus" => devices::get_cross_signing_status(machine).await,
        "resetCrossSigning" => devices::reset_cross_signing(machine, cross_signing_reset).await,
        "commitCrossSigningReset" => {
            devices::commit_cross_signing_reset(cross_signing_reset, params(args)?).await
        }
        "exportCrossSigningKeys" => devices::export_cross_signing_keys(machine).await,
        "importCrossSigningKeys" => {
            devices::import_cross_signing_keys(machine, params(args)?).await
        }
        "getVerificationRequest" => {
            verification::get_verification_request(machine, params(args)?, found)
        }
        "getVerificationRequests" => {
            verification::get_verification_requests(machine, params(args)?, found)
        }
        "getVerification" => verification::get_verification(machine, params(args)?, found),
        "receiveVerificationEvent" => {
            verification::receive_verification_event(machine, params(args)?).await
        }
        "requestDeviceVerification" => {
            verification::request_device_verification(machine, params(args)?, found).await
        }
        "requestIdentityVerification" => {
            verification::request_identity_verification(machine, params(args)?, found).await
        }
        "verificationRequestContent" => {
            verification::verification_request_content(machine, params(args)?).await
        }
        "acceptVerificationRequest" => {
            verification::accept_verification_request(machine, params(args)?)
        }
        "cancelVerificationRequest" => {
            verification::cancel_verification_request(machine, params(args)?)
        }
        "startSas" => verification::start_sas(machine, params(args)?, found).await,
        "generateQrCode" => verification::generate_qr_code(machine, params(args)?, found).await,
        "scanQrCode" => verification::scan_qr_code(machine, params(args)?, found).await,
        "acceptSas" => verification::accept_sas(machine, params(args)?),
        "confirmSas" => verification::confirm_sas(machine, params(args)?).await,
        "cancelSas" => verification::cancel_sas(machine, params(args)?),
        "cancelQr" => verification::cancel_qr(machine, params(args)?),
        "confirmQrScanning" => verification::confirm_qr_scanning(machine, params(args)?),
        "reciprocateQr" => verification::reciprocate_qr(machine, params(args)?),
        "qrCodeBytes" => verification::qr_code_bytes(machine, params(args)?),
        "receiveSyncChangesMsc4186" => {
            sync::receive_sync_changes_impl(machine, params(args)?, true).await
        }
        "encryptStateEvent" => sync::encrypt_state_event(machine, params(args)?).await,
        "invalidateGroupSession" => sync::invalidate_group_session(machine, params(args)?).await,
        "getRoomSettings" => settings::get_room_settings(machine, params(args)?).await,
        "setRoomSettings" => settings::set_room_settings(machine, params(args)?).await,
        "roomKeyRequestsEnabled" => Ok(sync::room_key_requests_enabled(machine, params(args)?)),
        "getSecretsFromInbox" => secrets::get_secrets_from_inbox(machine, params(args)?).await,
        "deleteSecretsFromInbox" => {
            secrets::delete_secrets_from_inbox(machine, params(args)?).await
        }
        "pushSecretToVerifiedDevices" => {
            secrets::push_secret_to_verified_devices(machine, params(args)?).await
        }
        "exportSecretsBundle" => secrets::export_secrets_bundle(machine).await,
        "importSecretsBundle" => secrets::import_secrets_bundle(machine, params(args)?).await,
        "buildRoomKeyBundle" => bundles::build_room_key_bundle(machine, params(args)?).await,
        "shareRoomKeyBundleData" => {
            bundles::share_room_key_bundle_data(machine, params(args)?).await
        }
        "getReceivedRoomKeyBundleData" => {
            bundles::get_received_room_key_bundle_data(machine, params(args)?).await
        }
        "receiveRoomKeyBundle" => bundles::receive_room_key_bundle(machine, params(args)?).await,
        "getPendingKeyBundleDetailsForRoom" => {
            bundles::get_pending_key_bundle_details_for_room(machine, params(args)?).await
        }
        "getAllRoomsPendingKeyBundles" => bundles::get_all_rooms_pending_key_bundles(machine).await,
        "storeRoomPendingKeyBundle" => {
            bundles::store_room_pending_key_bundle(machine, params(args)?).await
        }
        "clearRoomPendingKeyBundle" => {
            bundles::clear_room_pending_key_bundle(machine, params(args)?).await
        }
        "hasDownloadedAllRoomKeys" => {
            bundles::has_downloaded_all_room_keys(machine, params(args)?).await
        }
        "setHasDownloadedAllRoomKeys" => {
            bundles::set_has_downloaded_all_room_keys(machine, params(args)?).await
        }
        "createDehydratedDevice" => {
            dehydrated::create_dehydrated_device(machine, params(args)?).await
        }
        "getDehydratedDeviceKey" => dehydrated::get_dehydrated_device_key(machine).await,
        "saveDehydratedDeviceKey" => {
            dehydrated::save_dehydrated_device_key(machine, params(args)?).await
        }
        "rehydrateDevice" => {
            dehydrated::rehydrate_device(machine, rehydration, params(args)?).await
        }
        "receiveRehydratedEvents" => {
            dehydrated::receive_rehydrated_events(rehydration, params(args)?).await
        }
        "dropRehydratedDevice" => dehydrated::drop_rehydrated_device(rehydration, params(args)?),
        #[cfg(test)]
        "debugRehydration" => Ok(json!(rehydration.as_ref().map(|(id, _)| id))),
        #[cfg(test)]
        "debugPanic" => panic!("debugPanic called"),
        #[cfg(test)]
        "debugHold" => {
            crate::tests::hooks::hold();
            Ok(Value::Null)
        }
        _ => unreachable!("MACHINE_METHODS lists {method}"),
    }
}

#[derive(Deserialize)]
/// `storeKey` is taken out first (see [`take_store_key`]): kept raw, never parsed by serde.
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InitParams {
    store_path: Option<PathBuf>,
    /// This process's name as a holder of a store another process opens too.
    shared_as: Option<String>,
}

const STORE_KEY_ERROR: &str = "storeKey must be 32 bytes, base64-encoded";

/// Takes the raw key out of the `init` parameters before anything else parses them, so it
/// is wiped even when another parameter is invalid.
pub(crate) fn take_store_key(params: &mut Value) -> Option<Value> {
    params.as_object_mut()?.remove("storeKey")
}

/// Takes the key out of the parameters, wiped on every path once it is no longer needed.
fn store_key(value: Option<Value>) -> CallResult<Option<Zeroizing<Vec<u8>>>> {
    let encoded = match value {
        None => return Ok(None),
        Some(Value::String(encoded)) => Zeroizing::new(encoded),
        Some(_) => return Err(CallError::invalid(STORE_KEY_ERROR)),
    };
    let key = base64::engine::general_purpose::STANDARD
        .decode(encoded.as_bytes())
        .map(Zeroizing::new)
        .map_err(|_| CallError::invalid(STORE_KEY_ERROR))?;
    if key.len() != 32 {
        return Err(CallError::invalid(STORE_KEY_ERROR));
    }
    Ok(Some(key))
}

#[cfg(not(test))]
async fn lock_slot<'a>(_key: &MachineKey, slot: &'a Slot) -> MutexGuard<'a, Option<OpenMachine>> {
    slot.machine.lock().await
}

/// Tells the close-race test when a call has to queue behind another one.
#[cfg(test)]
async fn lock_slot<'a>(key: &MachineKey, slot: &'a Slot) -> MutexGuard<'a, Option<OpenMachine>> {
    use std::future::Future as _;
    let mut lock = std::pin::pin!(slot.machine.lock());
    let mut first = true;
    std::future::poll_fn(|cx| {
        let polled = lock.as_mut().poll(cx);
        if std::mem::take(&mut first) && polled.is_pending() {
            crate::tests::hooks::queued(key);
        }
        polled
    })
    .await
}

/// The registered slot for `key`, a new empty one if there is none.
async fn slot(key: &MachineKey) -> Slot {
    MACHINES
        .lock()
        .await
        .entry(key.clone())
        .or_default()
        .clone()
}

/// Removes `slot` from the registry unless another slot has replaced it.
async fn unregister(key: &MachineKey, slot: &Slot) {
    let mut machines = MACHINES.lock().await;
    if machines
        .get(key)
        .is_some_and(|current| Arc::ptr_eq(current, slot))
    {
        machines.remove(key);
    }
}

/// Opens the store (SQLite with a raw key, or memory when `storePath` is absent) and
/// creates or loads the account. Again with the same store it returns the open machine;
/// with another store it fails with `AlreadyOpen`.
async fn init(key: MachineKey, mut raw: Value) -> CallResult {
    let store_key = store_key(take_store_key(&mut raw))?;
    let params: InitParams = params(raw)?;
    if params.store_path.is_some() != store_key.is_some() {
        return Err(CallError::invalid(
            "storePath and storeKey go together: both for SQLite, neither for memory",
        ));
    }
    if params
        .shared_as
        .as_ref()
        .is_some_and(|holder| holder.is_empty() || params.store_path.is_none())
    {
        return Err(CallError::invalid(
            "sharedAs is a name, and needs a SQLite store",
        ));
    }
    let identity = StoreIdentity {
        key_hash: store_key
            .as_ref()
            .map(|key| Sha256::digest(key.as_slice()).into()),
        path: params.store_path,
        shared_as: params.shared_as,
    };
    loop {
        let slot = slot(&key).await;
        let mut guard = lock_slot(&key, &slot).await;
        if let Some(open) = guard.as_mut() {
            if open.store != identity {
                return Err(CallError::new(
                    "AlreadyOpen",
                    "this device is open on another store; close it first",
                ));
            }
            open.rehydration = None;
            return Ok(describe(&open.machine));
        }
        // A close or a failed init removed this slot while we waited for it.
        if !MACHINES
            .lock()
            .await
            .get(&key)
            .is_some_and(|current| Arc::ptr_eq(current, &slot))
        {
            continue;
        }
        let opened = open(&key, &identity, store_key.as_deref()).await;
        return match opened {
            Ok((machine, shared)) => {
                events(&slot).subscribe(&machine);
                let description = describe(&machine);
                *guard = Some(OpenMachine {
                    machine,
                    store: identity,
                    rehydration: None,
                    cross_signing_reset: None,
                    shared,
                    backup: None,
                });
                Ok(description)
            }
            Err(error) => {
                unregister(&key, &slot).await;
                Err(error)
            }
        };
    }
}

async fn open(
    key: &MachineKey,
    identity: &StoreIdentity,
    store_key: Option<&Vec<u8>>,
) -> CallResult<(OlmMachine, Option<Shared>)> {
    let (Some(path), Some(store_key)) = (&identity.path, store_key) else {
        return Ok((build(key, None).await?, None));
    };
    let store = SqliteCryptoStore::open_with_key(path, Some(store_key))
        .await
        .map_err(|error| CallError::new("StoreError", error))?;
    let Some(holder) = &identity.shared_as else {
        return Ok((build(key, Some(store)).await?, None));
    };
    let shared = Shared::new(store.clone(), holder);
    // Under the lease from the first read on: nothing the machine loads is older than it.
    let _lease = shared.lease(true).await?.into_guard();
    let machine = build(key, Some(store)).await?;
    Ok((machine, Some(shared)))
}

async fn build(key: &MachineKey, store: Option<SqliteCryptoStore>) -> CallResult<OlmMachine> {
    let builder = OlmMachineBuilder::new(&key.0, &key.1);
    let builder = match store {
        Some(store) => builder.with_crypto_store(store),
        None => builder,
    };
    Ok(builder.build().await?)
}

/// Waits for a call in flight, then drops the machine and with it the store connection.
/// Calls queued behind it find no machine.
async fn close(key: &MachineKey) -> CallResult {
    let slot = MACHINES.lock().await.get(key).cloned();
    if let Some(slot) = slot {
        let mut guard = lock_slot(key, &slot).await;
        *guard = None;
        unregister(key, &slot).await;
    }
    Ok(Value::Null)
}

/// The events queued since the last poll, without waiting for a call in flight. Works after a
/// panic dropped the machine, so its last events still arrive; a `close` discards them.
async fn poll_events(key: &MachineKey) -> CallResult {
    let slot = MACHINES
        .lock()
        .await
        .get(key)
        .cloned()
        .ok_or_else(unknown_machine)?;
    Ok(tokio::task::unconstrained(async { events(&slot).take() }).await)
}

fn describe(machine: &OlmMachine) -> Value {
    json!({
        "userId": machine.user_id(),
        "deviceId": machine.device_id(),
        "identityKeys": identity_keys(machine),
        "deviceCreationTimeMs": machine.device_creation_time().get(),
    })
}

fn identity_keys(machine: &OlmMachine) -> Value {
    let keys = machine.identity_keys();
    json!({ "ed25519": keys.ed25519.to_base64(), "curve25519": keys.curve25519.to_base64() })
}
