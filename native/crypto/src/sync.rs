//! The calls of a sync loop: outgoing requests and their answers, sync input, tracked users,
//! session claims, and room event encryption and decryption.
//!
//! Ported from matrix-sdk-crypto-wasm v18.9.0 `src/machine.rs` (Apache-2.0, see
//! `LICENSE-APACHE`); argument names are the WASM ones.

use std::collections::BTreeMap;

use matrix_sdk_common::ruma::{
    OneTimeKeyAlgorithm, OwnedRoomId, OwnedTransactionId, OwnedUserId, UInt,
    api::client::sync::sync_events::DeviceLists, serde::Raw,
};
use matrix_sdk_crypto::{
    DecryptionSettings, EncryptionSettings, EncryptionSyncChanges, OlmMachine, TrustRequirement,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::error::{CallError, CallResult};
use crate::requests::{self, RequestType};
use crate::responses;
use crate::settings::{DecryptionSettingsParams, EncryptionSettingsParams};

pub(crate) async fn outgoing_requests(machine: &OlmMachine) -> CallResult {
    let requests = machine.outgoing_requests().await?;
    Ok(Value::Array(
        requests
            .iter()
            .map(requests::outgoing)
            .collect::<CallResult<_>>()?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MarkRequestAsSentParams {
    request_id: OwnedTransactionId,
    request_type: u8,
    response: String,
}

pub(crate) async fn mark_request_as_sent(
    machine: &OlmMachine,
    params: MarkRequestAsSentParams,
) -> CallResult {
    let request_type = RequestType::try_from(params.request_type)
        .map_err(|()| CallError::invalid("unknown requestType"))?;
    responses::mark_request_as_sent(machine, &params.request_id, request_type, &params.response)
        .await?;
    Ok(json!(true))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReceiveSyncChangesParams {
    to_device_events: String,
    #[serde(default)]
    changed_devices: DeviceLists,
    one_time_keys_counts: BTreeMap<OneTimeKeyAlgorithm, UInt>,
    unused_fallback_keys: Option<Vec<OneTimeKeyAlgorithm>>,
    decryption_settings: Option<DecryptionSettingsParams>,
}

/// Sync v2 semantics: a missing one-time key count means zero keys on the server.
pub(crate) async fn receive_sync_changes(
    machine: &OlmMachine,
    params: ReceiveSyncChangesParams,
) -> CallResult {
    receive_sync_changes_impl(machine, params, false).await
}

/// `use_msc4186`: a missing one-time key count means unchanged (simplified sliding sync).
pub(crate) async fn receive_sync_changes_impl(
    machine: &OlmMachine,
    params: ReceiveSyncChangesParams,
    use_msc4186: bool,
) -> CallResult {
    let decryption_settings = match params.decryption_settings {
        Some(settings) => DecryptionSettings::try_from(settings)?,
        None => DecryptionSettings {
            sender_device_trust_requirement: TrustRequirement::Untrusted,
        },
    };
    let changes = EncryptionSyncChanges {
        to_device_events: serde_json::from_str(&params.to_device_events)?,
        changed_devices: &params.changed_devices,
        one_time_keys_counts: &params.one_time_keys_counts,
        unused_fallback_keys: params.unused_fallback_keys.as_deref(),
        next_batch_token: None,
    };
    // Room key updates are dropped as in WASM; callers learn about them through callbacks.
    let (events, _) = if use_msc4186 {
        machine
            .receive_sync_changes_msc4186(changes, &decryption_settings)
            .await?
    } else {
        machine
            .receive_sync_changes(changes, &decryption_settings)
            .await?
    };
    Ok(Value::Array(
        events
            .into_iter()
            .filter_map(responses::processed_to_device_event)
            .collect(),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct UsersParams {
    pub(crate) users: Vec<OwnedUserId>,
}

pub(crate) async fn update_tracked_users(machine: &OlmMachine, params: UsersParams) -> CallResult {
    machine
        .update_tracked_users(params.users.iter().map(AsRef::as_ref))
        .await?;
    Ok(Value::Null)
}

pub(crate) async fn get_missing_sessions(machine: &OlmMachine, params: UsersParams) -> CallResult {
    match machine
        .get_missing_sessions(params.users.iter().map(AsRef::as_ref))
        .await?
    {
        Some((id, request)) => requests::keys_claim(id.to_string(), &request),
        None => Ok(Value::Null),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ShareRoomKeyParams {
    room_id: OwnedRoomId,
    users: Vec<OwnedUserId>,
    #[serde(default)]
    encryption_settings: EncryptionSettingsParams,
}

pub(crate) async fn share_room_key(machine: &OlmMachine, params: ShareRoomKeyParams) -> CallResult {
    let settings = EncryptionSettings::try_from(params.encryption_settings)?;
    let shares = machine
        .share_room_key(
            &params.room_id,
            params.users.iter().map(AsRef::as_ref),
            settings,
        )
        .await?;
    let shares = shares
        .iter()
        .map(|request| requests::to_device(request.txn_id.to_string(), request));
    Ok(Value::Array(shares.collect::<CallResult<_>>()?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EncryptRoomEventParams {
    room_id: OwnedRoomId,
    event_type: String,
    content: String,
}

/// Returns the encrypted content as a JSON string, dropping the encryption info as WASM does.
pub(crate) async fn encrypt_room_event(
    machine: &OlmMachine,
    params: EncryptRoomEventParams,
) -> CallResult {
    let content = serde_json::from_str(&params.content)?;
    let encrypted = machine
        .encrypt_room_event_raw(&params.room_id, &params.event_type, &content)
        .await?;
    Ok(Value::String(encrypted.content.json().get().to_owned()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DecryptRoomEventParams {
    event: String,
    room_id: OwnedRoomId,
    decryption_settings: DecryptionSettingsParams,
}

pub(crate) async fn decrypt_room_event(
    machine: &OlmMachine,
    params: DecryptRoomEventParams,
) -> CallResult {
    let event: Raw<_> = serde_json::from_str(&params.event)?;
    let settings = DecryptionSettings::try_from(params.decryption_settings)?;
    let decrypted = machine
        .decrypt_room_event(&event, &params.room_id, &settings)
        .await
        .map_err(responses::decryption_error)?;
    responses::decrypted_room_event(&decrypted)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EventParams {
    event: String,
    room_id: OwnedRoomId,
}

pub(crate) async fn get_room_event_encryption_info(
    machine: &OlmMachine,
    params: EventParams,
) -> CallResult {
    let event: Raw<_> = serde_json::from_str(&params.event)?;
    let info = machine
        .get_room_event_encryption_info(&event, &params.room_id)
        .await?;
    responses::room_encryption_info_value(info)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EncryptStateEventParams {
    room_id: OwnedRoomId,
    event_type: String,
    state_key: String,
    content: String,
}

/// The encrypted content as a JSON string, as WASM's `encryptStateEvent`.
pub(crate) async fn encrypt_state_event(
    machine: &OlmMachine,
    params: EncryptStateEventParams,
) -> CallResult {
    let content = serde_json::from_str(&params.content)?;
    let encrypted = machine
        .encrypt_state_event_raw(
            &params.room_id,
            &params.event_type,
            &params.state_key,
            &content,
        )
        .await?;
    Ok(Value::String(encrypted.json().get().to_owned()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RoomIdParams {
    pub(crate) room_id: OwnedRoomId,
}

pub(crate) async fn invalidate_group_session(
    machine: &OlmMachine,
    params: RoomIdParams,
) -> CallResult {
    Ok(json!(machine.discard_room_key(&params.room_id).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RoomKeyRequestsParams {
    enabled: Option<bool>,
}

/// WASM's `roomKeyRequestsEnabled` getter, and its setter when `enabled` is given. Held in
/// memory only, as upstream: after an `init` it is the default again; a rebuild keeps it.
pub(crate) fn room_key_requests_enabled(
    machine: &OlmMachine,
    params: RoomKeyRequestsParams,
) -> Value {
    if let Some(enabled) = params.enabled {
        machine.set_room_key_requests_enabled(enabled);
    }
    json!(machine.are_room_key_requests_enabled())
}
