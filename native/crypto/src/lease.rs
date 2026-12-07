//! The lease on a store another process opens too, and how long a call waits for it.

use std::cell::Cell;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use matrix_sdk_common::cross_process_lock::{
    CrossProcessLock, CrossProcessLockConfig, CrossProcessLockGeneration, CrossProcessLockState,
    TryLock,
};
use matrix_sdk_common::sleep::sleep;
use matrix_sdk_crypto::CryptoStoreError;
use matrix_sdk_crypto::store::CryptoStore as _;
use matrix_sdk_sqlite::SqliteCryptoStore;

use crate::error::{CallError, CallResult};

/// The store's own lease, as the lock of a store another process opens too.
#[derive(Clone)]
pub(crate) struct StoreLocker(SqliteCryptoStore);

impl TryLock for StoreLocker {
    type LockError = CryptoStoreError;

    async fn try_lock(
        &self,
        lease_duration_ms: u32,
        key: &str,
        holder: &str,
    ) -> Result<Option<CrossProcessLockGeneration>, CryptoStoreError> {
        Ok(self
            .0
            .try_take_leased_lock(lease_duration_ms, key, holder)
            .await?)
    }
}

/// A store another process opens too (iOS: the app and its notification extension). Every call
/// holds the lease; one that finds another holder had it since rebuilds the machine first,
/// because that holder's writes made this machine's memory stale.
pub(crate) struct Shared {
    pub(crate) store: SqliteCryptoStore,
    pub(crate) lock: CrossProcessLock<StoreLocker>,
}

const STORE_LOCK_KEY: &str = "trinity-crypto";
/// How long a call waits for another holder, which keeps the lease for one call and loses it
/// half a second after it stops renewing (suspended or killed).
const LEASE_WAIT: Duration = Duration::from_secs(3);
const LEASE_RETRY: Duration = Duration::from_millis(20);
static OPENED: AtomicU64 = AtomicU64::new(0);

impl Shared {
    pub(crate) fn new(store: SqliteCryptoStore, holder: &str) -> Self {
        // A name of its own for every open: the renewal task of a machine closed a moment ago
        // gives up the lease of its name, which must not be the one this lock holds.
        let holder = format!(
            "{holder}-{}-{}",
            std::process::id(),
            OPENED.fetch_add(1, Ordering::Relaxed)
        );
        let lock = CrossProcessLock::new(
            StoreLocker(store.clone()),
            STORE_LOCK_KEY.to_owned(),
            CrossProcessLockConfig::multi_process(holder),
        );
        Self { store, lock }
    }

    // Not upstream's `spin_lock`: after one timeout in a batch, the batch's later calls stop
    // waiting until one of them finds the lease free, except `patient` ones: a sync input or
    // `init` that fails busy stops the account's client, so each waits its own `LEASE_WAIT`.
    pub(crate) async fn lease(&self, patient: bool) -> CallResult<CrossProcessLockState> {
        let waited = Instant::now();
        let gave_up = !patient && BATCH_GAVE_UP.get() == Some(true);
        loop {
            match self.lock.try_lock_once().await? {
                Ok(state) => {
                    BATCH_GAVE_UP.set(BATCH_GAVE_UP.get().map(|_| false));
                    return Ok(state);
                }
                Err(_) if !gave_up && waited.elapsed() < LEASE_WAIT => sleep(LEASE_RETRY).await,
                Err(_) => {
                    BATCH_GAVE_UP.set(BATCH_GAVE_UP.get().map(|_| true));
                    return Err(CallError::new(
                        "StoreBusy",
                        "another process holds the store",
                    ));
                }
            }
        }
    }
}

thread_local! {
    /// Inside a batch (`Some`): whether a call of it timed out on the lease. Calls run on the
    /// thread that blocks on them, one after another.
    static BATCH_GAVE_UP: Cell<Option<bool>> = const { Cell::new(None) };
}

/// Runs a batch's calls: after one of them waited `LEASE_WAIT` in vain, the others do not wait
/// again, so a held lease costs a batch 3 seconds and not 3 per call.
pub(crate) fn in_batch<T>(run: impl FnOnce() -> T) -> T {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            BATCH_GAVE_UP.set(None);
        }
    }
    BATCH_GAVE_UP.set(Some(false));
    let _reset = Reset;
    run()
}

/// The calls that wait for the lease even after another call of their batch gave up.
pub(crate) const PATIENT_METHODS: &[&str] = &["receiveSyncChanges", "receiveSyncChangesMsc4186"];
