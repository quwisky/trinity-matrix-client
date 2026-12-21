use serde_json::{Value, json};

use super::{Homeserver, KEYS_QUERY, body, invoke, ok, reset_cross_signing, unique_user};

fn error_code(response: &Value) -> &str {
    response["error"]["code"].as_str().unwrap()
}

#[test]
fn own_cross_signing_keys_leave_only_through_the_export() {
    let user = unique_user("cs");
    ok(&user, "CS", "init", json!({}));
    assert_eq!(
        ok(&user, "CS", "exportCrossSigningKeys", json!({})),
        Value::Null
    );
    ok(&user, "CS", "pollEvents", json!({}));

    let requests = reset_cross_signing(&user, "CS");
    assert_eq!(requests["uploadSignaturesRequest"]["type"], json!(4));
    assert!(requests["uploadSignaturesRequest"].get("id").is_none());
    let signing: Value = serde_json::from_str(
        requests["uploadSigningKeysRequest"]["body"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(signing["master_key"]["user_id"], json!(user));

    let exported = ok(&user, "CS", "exportCrossSigningKeys", json!({}));
    let keys: Vec<&str> = ["masterKey", "self_signing_key", "userSigningKey"]
        .iter()
        .map(|name| exported[name].as_str().unwrap())
        .collect();
    assert_eq!(
        ok(&user, "CS", "crossSigningStatus", json!({})),
        json!({ "hasMaster": true, "hasSelfSigning": true, "hasUserSigning": true })
    );

    let events = ok(&user, "CS", "pollEvents", json!({}));
    assert!(
        events["events"]
            .as_array()
            .unwrap()
            .contains(&json!({ "type": "userIdentityUpdated", "userId": user })),
        "{events}"
    );
    let identity = ok(&user, "CS", "getIdentity", json!({ "userId": user }));
    assert_eq!(identity["kind"], json!("own"));
    assert_eq!(identity["isVerified"], json!(true));

    // No other answer carries a private key.
    let others = [
        requests.to_string(),
        events.to_string(),
        identity.to_string(),
        invoke(
            &user,
            "CS",
            "pinCurrentMasterKey",
            json!({ "userId": user }),
        )
        .to_string(),
    ];
    for key in keys {
        assert!(others.iter().all(|answer| !answer.contains(key)));
    }
}

#[test]
fn a_malformed_private_key_is_not_echoed_in_the_error() {
    let user = unique_user("bad");
    ok(&user, "BAD", "init", json!({}));
    reset_cross_signing(&user, "BAD");
    let secret = "s3cr3t-!!-not-base64";
    let response = invoke(
        &user,
        "BAD",
        "importCrossSigningKeys",
        json!({ "masterKey": secret }),
    );
    assert_eq!(
        response["error"],
        json!({
            "code": "CryptoError",
            "message": "Error while importing m.cross_signing.master: invalid key",
        })
    );
}

#[test]
fn object_methods_refuse_what_wasm_could_not_call() {
    let user = unique_user("obj");
    ok(&user, "OBJ", "init", json!({}));
    let unknown = json!({ "userId": user, "deviceId": "NOPE" });
    assert_eq!(ok(&user, "OBJ", "getDevice", unknown.clone()), Value::Null);
    let mut trust = unknown.clone();
    trust["localState"] = json!(0);
    assert_eq!(
        error_code(&invoke(&user, "OBJ", "setLocalTrust", trust)),
        "UnknownDevice"
    );
    assert_eq!(
        error_code(&invoke(&user, "OBJ", "verifyDevice", unknown)),
        "UnknownDevice"
    );
    let own = json!({ "userId": user, "deviceId": "OBJ", "localState": 9 });
    assert_eq!(
        error_code(&invoke(&user, "OBJ", "setLocalTrust", own)),
        "InvalidRequest"
    );
    let stranger = json!({ "userId": "@stranger:localhost" });
    assert_eq!(
        ok(&user, "OBJ", "getIdentity", stranger.clone()),
        Value::Null
    );
    assert_eq!(
        error_code(&invoke(&user, "OBJ", "withdrawVerification", stranger)),
        "UnknownIdentity"
    );

    reset_cross_signing(&user, "OBJ");
    // WASM's OwnUserIdentity has no pinCurrentMasterKey.
    assert_eq!(
        error_code(&invoke(
            &user,
            "OBJ",
            "pinCurrentMasterKey",
            json!({ "userId": user })
        )),
        "InvalidRequest"
    );
    let me = ok(
        &user,
        "OBJ",
        "getDevice",
        json!({ "userId": user, "deviceId": "OBJ" }),
    );
    // The own device is locally trusted (WASM `LocalTrust.Verified`).
    assert_eq!(me["localTrustState"], json!(0));
}

/// Asks `alice`'s machine to download `user`'s keys now.
fn query(server: &mut Homeserver, alice: &str, user: &str) {
    let request = ok(
        alice,
        "ALICE",
        "queryKeysForUsers",
        json!({ "users": [user] }),
    );
    server.send(alice, "ALICE", &request);
}

/// The public master key in an identity snapshot.
fn master_key(identity: &Value) -> String {
    let key: Value = serde_json::from_str(identity["masterKey"].as_str().unwrap()).unwrap();
    let (_, public) = key["keys"].as_object().unwrap().iter().next().unwrap();
    public.as_str().unwrap().to_owned()
}

#[test]
fn a_device_the_host_did_not_see_is_refused_and_left_unchanged() {
    let mut server = Homeserver::default();
    let (alice, bob) = (unique_user("stalea"), unique_user("staleb"));
    ok(&alice, "ALICE", "init", json!({}));
    ok(&bob, "BOB", "init", json!({}));
    server.send_outgoing(&alice, "ALICE");
    server.send_outgoing(&bob, "BOB");
    query(&mut server, &alice, &bob);
    let device = json!({ "userId": bob, "deviceId": "BOB" });
    let seen = ok(&alice, "ALICE", "getDevice", device.clone());
    let old_key = seen["keys"]["ed25519:BOB"].as_str().unwrap().to_owned();

    // Bob logs out, then logs in again under the same device ID with new keys.
    server.forget_devices(&bob);
    query(&mut server, &alice, &bob);
    assert_eq!(
        ok(&alice, "ALICE", "getDevice", device.clone()),
        Value::Null
    );
    ok(&bob, "BOB", "close", json!({}));
    ok(&bob, "BOB", "init", json!({}));
    server.send_outgoing(&bob, "BOB");
    query(&mut server, &alice, &bob);
    let current = ok(&alice, "ALICE", "getDevice", device.clone());
    let new_key = current["keys"]["ed25519:BOB"].as_str().unwrap().to_owned();
    assert_ne!(new_key, old_key);

    let mut stale = device.clone();
    stale["ed25519Key"] = json!(old_key);
    let mut trust = stale.clone();
    trust["localState"] = json!(0);
    let message = json!({ "eventType": "m.test", "content": { "hello": "bob" } });
    let mut encrypt = stale.clone();
    encrypt
        .as_object_mut()
        .unwrap()
        .extend(message.as_object().unwrap().clone());
    for (method, params) in [
        ("setLocalTrust", trust),
        ("verifyDevice", stale),
        ("encryptToDeviceEvent", encrypt.clone()),
    ] {
        assert_eq!(
            error_code(&invoke(&alice, "ALICE", method, params)),
            "StaleObject",
            "{method}"
        );
    }
    assert_eq!(
        ok(&alice, "ALICE", "getDevice", device.clone())["localTrustState"],
        json!(3),
        "a refused call changes nothing"
    );

    // With the key the host saw, the message reaches Bob's new device.
    let claim = ok(
        &alice,
        "ALICE",
        "getMissingSessions",
        json!({ "users": [bob] }),
    );
    server.send(&alice, "ALICE", &claim);
    encrypt["ed25519Key"] = json!(new_key);
    let encrypted = ok(&alice, "ALICE", "encryptToDeviceEvent", encrypt);
    server
        .inbox
        .entry(format!("{bob}|BOB"))
        .or_default()
        .push_back(json!({
            "type": "m.room.encrypted",
            "sender": alice,
            "content": serde_json::from_str::<Value>(encrypted.as_str().unwrap()).unwrap(),
        }));
    let received = server.sync(&bob, "BOB");
    assert_eq!(received[0]["type"], json!(0), "decrypted: {received}");

    let mut fresh = device.clone();
    fresh["ed25519Key"] = json!(new_key);
    fresh["localState"] = json!(0);
    assert_eq!(ok(&alice, "ALICE", "setLocalTrust", fresh), Value::Null);
    assert_eq!(
        ok(&alice, "ALICE", "getDevice", device)["isLocallyTrusted"],
        json!(true)
    );
}

#[test]
fn an_identity_the_host_did_not_see_is_refused_and_left_unchanged() {
    let mut server = Homeserver::default();
    let (alice, bob) = (unique_user("stalei"), unique_user("staleo"));
    ok(&alice, "ALICE", "init", json!({}));
    ok(&bob, "BOB", "init", json!({}));
    server.send_outgoing(&alice, "ALICE");
    server.send_outgoing(&bob, "BOB");
    let reset = |server: &mut Homeserver| {
        let requests = reset_cross_signing(&bob, "BOB");
        server.upload_signing_keys(&bob, &requests["uploadSigningKeysRequest"]);
    };
    reset(&mut server);
    query(&mut server, &alice, &bob);
    let user = json!({ "userId": bob });
    let old_key = master_key(&ok(&alice, "ALICE", "getIdentity", user.clone()));

    reset(&mut server);
    query(&mut server, &alice, &bob);
    let changed = ok(&alice, "ALICE", "getIdentity", user.clone());
    assert_eq!(changed["identityNeedsUserApproval"], json!(true));
    let new_key = master_key(&changed);
    assert_ne!(new_key, old_key);

    let mut stale = user.clone();
    stale["masterKey"] = json!(old_key);
    for method in [
        "pinCurrentMasterKey",
        "verifyIdentity",
        "withdrawVerification",
    ] {
        assert_eq!(
            error_code(&invoke(&alice, "ALICE", method, stale.clone())),
            "StaleObject",
            "{method}"
        );
    }
    assert_eq!(
        ok(&alice, "ALICE", "getIdentity", user.clone())["identityNeedsUserApproval"],
        json!(true),
        "a refused call changes nothing"
    );

    let mut fresh = user.clone();
    fresh["masterKey"] = json!(new_key);
    assert_eq!(
        ok(&alice, "ALICE", "pinCurrentMasterKey", fresh),
        Value::Null
    );
    assert_eq!(
        ok(&alice, "ALICE", "getIdentity", user)["identityNeedsUserApproval"],
        json!(false)
    );
}

#[test]
fn a_lookup_does_not_wait_for_a_key_query_in_flight() {
    let user = unique_user("wait");
    ok(&user, "WAIT", "init", json!({}));
    // Tracked and never queried: the user's key query is pending.
    ok(
        &user,
        "WAIT",
        "updateTrackedUsers",
        json!({ "users": [user] }),
    );

    let started = std::time::Instant::now();
    ok(&user, "WAIT", "getIdentity", json!({ "userId": user }));
    ok(
        &user,
        "WAIT",
        "getDevice",
        json!({ "userId": user, "deviceId": "OTHER", "timeoutSecs": 5 }),
    );
    ok(
        &user,
        "WAIT",
        "getUserDevices",
        json!({ "userId": user, "timeoutSecs": 5 }),
    );
    assert!(
        started.elapsed() < std::time::Duration::from_millis(900),
        "{:?}",
        started.elapsed()
    );

    // Asked last: the query was still to be sent while the lookups ran.
    let pending = ok(&user, "WAIT", "outgoingRequests", json!({}));
    assert!(
        pending
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["type"] == json!(KEYS_QUERY) && body(r)["device_keys"][&user].is_array()),
        "{pending}"
    );
}

#[test]
fn users_without_devices_are_those_a_session_claim_would_wait_for() {
    let mut server = Homeserver::default();
    let (alice, bob, carol) = (
        unique_user("nodeva"),
        unique_user("nodevb"),
        unique_user("nodevc"),
    );
    ok(&alice, "ALICE", "init", json!({}));
    ok(&bob, "BOB", "init", json!({}));
    server.send_outgoing(&alice, "ALICE");
    server.send_outgoing(&bob, "BOB");
    query(&mut server, &alice, &bob);

    // Bob's device is known; Carol was never queried; Alice has no device but this one.
    assert_eq!(
        ok(
            &alice,
            "ALICE",
            "usersWithoutDevices",
            json!({ "users": [bob, carol, alice] }),
        ),
        json!([carol, alice])
    );
}

#[test]
fn a_cross_signing_reset_is_stored_only_by_its_own_commit() {
    let user = unique_user("reset");
    ok(&user, "RESET", "init", json!({}));
    let commit = |reset: &Value| {
        invoke(
            &user,
            "RESET",
            "commitCrossSigningReset",
            json!({ "resetId": reset["resetId"] }),
        )
    };
    let master = |reset: &Value| body(&reset["uploadSigningKeysRequest"])["master_key"].clone();

    let replaced = ok(&user, "RESET", "resetCrossSigning", json!({}));
    assert_eq!(
        ok(&user, "RESET", "crossSigningStatus", json!({}))["hasMaster"],
        json!(false)
    );
    let current = ok(&user, "RESET", "resetCrossSigning", json!({}));
    assert_ne!(master(&replaced), master(&current));
    assert_eq!(error_code(&commit(&replaced)), "UnknownCrossSigningReset");

    let signatures = commit(&current)["result"].clone();
    assert_eq!(signatures["type"], json!(4));
    assert!(signatures.get("id").is_none());
    assert_eq!(
        ok(&user, "RESET", "crossSigningStatus", json!({}))["hasMaster"],
        json!(true)
    );
    let stored = ok(&user, "RESET", "getIdentity", json!({ "userId": user }));
    assert_eq!(
        master(&current)["keys"]
            .as_object()
            .unwrap()
            .values()
            .next(),
        Some(&json!(master_key(&stored)))
    );
    assert_eq!(error_code(&commit(&current)), "UnknownCrossSigningReset");

    // `init` on the open machine keeps a held reset: a push sends one during the upload.
    let kept = ok(&user, "RESET", "resetCrossSigning", json!({}));
    ok(&user, "RESET", "init", json!({}));
    assert!(commit(&kept).get("error").is_none());
    let stored = ok(&user, "RESET", "getIdentity", json!({ "userId": user }));
    assert_eq!(
        master(&kept)["keys"].as_object().unwrap().values().next(),
        Some(&json!(master_key(&stored)))
    );
}
