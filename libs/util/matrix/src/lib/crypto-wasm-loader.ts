import { Observable, defer, from, map, shareReplay } from 'rxjs';

/**
 * Preloads the Rust crypto WASM from a served asset path.
 *
 * matrix-js-sdk's default loader resolves the `.wasm` relative to its bundled JS, which
 * Angular's esbuild does not emit as an asset, so it 404s. The build ships the file to
 * `assets/crypto/...` and we call `initAsync(url)` ourselves; the loader memoizes its module
 * promise, so `initRustCrypto()` later reuses this instance.
 *
 * Must run before `MatrixClient.initRustCrypto()`. Safe to call repeatedly: `shareReplay(1)`
 * runs `initAsync` once, and again only after it failed (which needs the package's patch).
 *
 * The bindings are imported on demand: a static import would put them in the initial bundle.
 */
let preloaded$: Observable<void> | null = null;

export function preloadCryptoWasm(): Observable<void> {
  return (preloaded$ ??= defer(() => {
    const url = new URL(
      'assets/crypto/matrix_sdk_crypto_wasm_bg.wasm',
      document.baseURI,
    );
    return from(
      import('@matrix-org/matrix-sdk-crypto-wasm').then(({ initAsync }) =>
        initAsync(url),
      ),
    );
  }).pipe(
    map(() => void 0),
    shareReplay(1),
  ));
}
