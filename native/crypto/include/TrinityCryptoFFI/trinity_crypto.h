// The C interface of native/crypto for a host without a JVM (the iOS plugin). Written by hand:
// keep it in step with `trinity_crypto_call_for_machine` (src/host.rs) and `trinity_crypto_free`
// (src/lib.rs).
#ifndef TRINITY_CRYPTO_H
#define TRINITY_CRYPTO_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Runs `request` (one request object, or a JSON array of them) for the machine `user_id` and
// `device_id`, and returns the answer as a NUL-terminated UTF-8 JSON string that the caller
// frees with `trinity_crypto_free`: one answer object for one request, an array in the same
// order for an array. Never returns null.
//
// `store_path` and `store_key` (`store_key_len` raw bytes; a store key is 32) are the store
// `init` opens, in place of any the request names. When either is null, the path is not UTF-8
// or the key is not 32 bytes, `init` is answered with the error `StoreUnavailable`.
// `shared_as` is this process's holder name when another process opens the same store (`init`'s
// `sharedAs`, in place of any the request names); null opens the store unshared.
// A request that names another machine is answered with `InvalidRequest` and the others
// still run. Null or non-UTF-8 `user_id`, `device_id` or
// `request`, or a request that is not JSON, is answered with one `InvalidRequest` error object,
// also when an array was sent.
//
// Every string is null or NUL-terminated; nothing passed in is kept after the call, so the
// caller wipes its key buffer. The call blocks its thread: never call it on the main thread.
char *_Nonnull trinity_crypto_call_for_machine(const char *_Nullable user_id,
                                               const char *_Nullable device_id,
                                               const char *_Nullable request,
                                               const char *_Nullable store_path,
                                               const uint8_t *_Nullable store_key,
                                               size_t store_key_len,
                                               const char *_Nullable shared_as);

// Frees an answer of `trinity_crypto_call_for_machine`, once. Null is allowed.
void trinity_crypto_free(char *_Nullable response);

#ifdef __cplusplus
}
#endif

#endif
