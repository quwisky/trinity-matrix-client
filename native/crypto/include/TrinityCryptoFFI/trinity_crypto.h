// The C interface of native/crypto for a host without a JVM (the iOS plugin). Written by hand:
// keep it in step with `trinity_crypto_call_for_machine` (src/host.rs) and `trinity_crypto_free`
// (src/lib.rs).
#ifndef TRINITY_CRYPTO_H
#define TRINITY_CRYPTO_H

#include <stddef.h>
#include <stdint.h>

// Runs `request` (one request object, or a JSON array of them) for the machine `user_id` and
// `device_id`, and returns the answer in the same shape as a NUL-terminated UTF-8 JSON string
// that the caller frees with `trinity_crypto_free`. Never returns null.
//
// `store_path` and `store_key` (`store_key_len` raw bytes; a store key is 32) are the store
// `init` opens, in place of any the request names. When either is null, `init` is answered
// with the error `StoreUnavailable`. A request that names another machine is answered with
// `InvalidRequest` and the others still run. Null or non-UTF-8 `user_id`, `device_id` or
// `request` is answered with `InvalidRequest`.
//
// Every string is null or NUL-terminated; nothing passed in is kept after the call, so the
// caller wipes its key buffer. The call blocks its thread: never call it on the main thread.
char *_Nonnull trinity_crypto_call_for_machine(const char *_Nullable user_id,
                                               const char *_Nullable device_id,
                                               const char *_Nullable request,
                                               const char *_Nullable store_path,
                                               const uint8_t *_Nullable store_key,
                                               size_t store_key_len);

// Frees an answer of `trinity_crypto_call_for_machine`, once. Null is allowed.
void trinity_crypto_free(char *_Nullable response);

#endif
