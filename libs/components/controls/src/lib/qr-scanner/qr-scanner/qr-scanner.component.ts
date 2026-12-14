import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  OnDestroy,
  AfterViewInit,
  inject,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { QrCodeService } from '@trinity/platform-native';
import { commonTranslator } from '@trinity/runtime/i18n';
import { KeyedError } from '@trinity/util/matrix';
import { latestGuard } from '@trinity/util/ui';
import { TrnButton } from '../../button/trn-button';
import { QR_SCANNER_SUSPENDED } from './qr-scanner-suspended';

type ScannerStatus = 'starting' | 'scanning' | 'error';
/** A translation key, or the browser's own message, which is shown as it is. */
type CameraError =
  { key: string; text?: never } | { key?: never; text: string };

/** Reusable live-camera QR scanner which emits the decoded raw payload bytes. */
@Component({
  selector: 'trn-qr-scanner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './qr-scanner.component.html',
  styleUrl: './qr-scanner.component.scss',
  imports: [TrnButton],
})
export class QrScannerComponent implements AfterViewInit, OnDestroy {
  private readonly qrCode = inject(QrCodeService);
  private readonly document = inject(DOCUMENT);
  private readonly preview =
    viewChild.required<ElementRef<HTMLVideoElement>>('preview');
  private readonly canvas =
    viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private stream: MediaStream | null = null;
  private animationFrame: number | null = null;
  private destroyed = false;
  private scanSessionActive = false;
  private readonly cameraOpen = latestGuard();
  private lastScanAt = 0;
  private readonly suspended = inject(QR_SCANNER_SUSPENDED, { optional: true });

  readonly scanned = output<Uint8ClampedArray>();
  readonly cancelled = output<void>();
  readonly status = signal<ScannerStatus>('starting');
  readonly error = signal<CameraError | null>(null);
  protected readonly t = commonTranslator();

  constructor() {
    effect(() => {
      if (this.suspended?.()) {
        untracked(() => this.cancelForLifecycle());
      }
    });
  }

  ngAfterViewInit(): void {
    this.document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('pagehide', this.onPageHide);
    void this.start();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.document.removeEventListener(
      'visibilitychange',
      this.onVisibilityChange,
    );
    window.removeEventListener('pagehide', this.onPageHide);
    this.stop();
  }

  retry(): void {
    void this.start();
  }

  cancel(): void {
    this.stop();
    this.cancelled.emit();
  }

  private async start(): Promise<void> {
    this.stop();
    if (this.suspended?.()) {
      this.cancelled.emit();
      return;
    }
    const token = this.cameraOpen.next();
    this.scanSessionActive = true;
    this.status.set('starting');
    this.error.set(null);
    try {
      const libraryLoaded = this.loadLibrary();
      const stream = await this.qrCode.openCamera();
      if (this.destroyed || !this.cameraOpen.isCurrent(token)) {
        this.qrCode.closeCamera(stream);
        return;
      }
      const loaded = await libraryLoaded;
      if (this.destroyed || !this.cameraOpen.isCurrent(token)) {
        this.qrCode.closeCamera(stream);
        return;
      }
      if (!loaded) {
        this.qrCode.closeCamera(stream);
        throw new KeyedError(
          'The QR scanner couldn’t be loaded. Check your connection and try again.',
          'components.qrScanner.loadFailed',
        );
      }
      this.stream = stream;
      const preview = this.preview().nativeElement;
      preview.srcObject = stream;
      await preview.play();
      this.status.set('scanning');
      this.animationFrame = requestAnimationFrame(this.scanFrame);
    } catch (error) {
      this.stop();
      this.status.set('error');
      this.error.set(cameraErrorMessage(error));
    }
  }

  /** Loads the decoder alongside the camera; resolves `false` instead of rejecting. */
  private async loadLibrary(): Promise<boolean> {
    try {
      await this.qrCode.load();
      return true;
    } catch {
      return false;
    }
  }

  private readonly scanFrame = (timestamp: number): void => {
    if (timestamp - this.lastScanAt >= 100) {
      this.lastScanAt = timestamp;
      const payload = this.readPayload();
      if (payload) {
        this.stop();
        this.scanned.emit(payload);
        return;
      }
    }
    this.animationFrame = requestAnimationFrame(this.scanFrame);
  };

  private readPayload(): Uint8ClampedArray | null {
    const preview = this.preview().nativeElement;
    if (preview.readyState < 2 || !preview.videoWidth || !preview.videoHeight) {
      return null;
    }
    const canvas = this.canvas().nativeElement;
    const scale = Math.min(1, 720 / preview.videoWidth);
    canvas.width = Math.round(preview.videoWidth * scale);
    canvas.height = Math.round(preview.videoHeight * scale);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      return null;
    }
    context.drawImage(preview, 0, 0, canvas.width, canvas.height);
    return this.qrCode.decodeFrame(
      context.getImageData(0, 0, canvas.width, canvas.height),
    );
  }

  private stop(): void {
    this.scanSessionActive = false;
    this.cameraOpen.invalidate();
    if (this.animationFrame !== null) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = null;
    }
    this.qrCode.closeCamera(this.stream);
    this.stream = null;
    const element = this.preview();
    if (element) {
      element.nativeElement.srcObject = null;
    }
  }

  private readonly onVisibilityChange = (): void => {
    if (this.document.hidden) {
      this.cancelForLifecycle();
    }
  };

  private readonly onPageHide = (): void => {
    this.cancelForLifecycle();
  };

  private cancelForLifecycle(): void {
    if (!this.scanSessionActive) {
      return;
    }
    this.stop();
    this.cancelled.emit();
  }
}

function cameraErrorMessage(error: unknown): CameraError {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') {
      return { key: 'components.qrScanner.denied' };
    }
    if (error.name === 'NotFoundError') {
      return { key: 'components.qrScanner.notFound' };
    }
  }
  if (error instanceof KeyedError) {
    return { key: error.messageKey };
  }
  return error instanceof Error
    ? { text: error.message }
    : { key: 'components.qrScanner.failed' };
}
