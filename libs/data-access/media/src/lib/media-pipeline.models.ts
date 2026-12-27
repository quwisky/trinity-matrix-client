import type { MediaKind, Mention } from '@trinity/util/matrix';
import type { MatrixEvent } from 'matrix-js-sdk';

declare const presentedMediaBrand: unique symbol;
declare const stagedMediaBrand: unique symbol;

/** Safe media metadata exposed by Message Presentation; source and crypto material stay opaque. */
export interface PresentedMediaReference {
  readonly [presentedMediaBrand]: true;
  readonly id: string;
  readonly kind: MediaKind;
  readonly filename: string;
  readonly mimeType: string;
  readonly size?: number;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  /** Whether the event bundles its own thumbnail, which `'thumbnail'` then resolves. */
  readonly hasThumbnail?: boolean;
  /** An unverified BlurHash of the media; `decodeBlurhash` yields nothing for an invalid one. */
  readonly blurhash?: string;
  readonly isVoice?: boolean;
  readonly waveform?: readonly number[];
}

/** One host-acquired file retained by Media Pipeline for validation, transfer, and retry. */
export interface StagedMediaReference {
  readonly [stagedMediaBrand]: true;
  readonly id: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  readonly previewUrl: string | null;
  /** Host measurements carried from capture to upload; absent for picked or pasted files. */
  readonly hints?: MediaHints;
}

export type MediaStageFailure = 'empty-file';

export type MediaStageOutcome =
  | { readonly kind: 'staged'; readonly media: StagedMediaReference }
  | {
      readonly kind: 'rejected';
      readonly failure: MediaStageFailure;
      readonly retryable: false;
    };

export interface MediaConversationKey {
  readonly accountId: string;
  readonly roomId: string;
}

/**
 * What an upload does with a photo's or video's identifying metadata: `'strip'` removes its
 * location, camera or device and (for photos) capture time (the default); `'keep'` sends the
 * file byte for byte.
 */
export type ImageMetadataPolicy = 'strip' | 'keep';

export interface MediaTransferRequest {
  readonly key: MediaConversationKey;
  readonly threadRootId?: string;
  readonly media: StagedMediaReference;
  readonly caption: string;
  /** Who the caption mentions. */
  readonly mentions?: readonly Mention[];
  /** Absent means `'strip'`. */
  readonly imageMetadata?: ImageMetadataPolicy;
  /** Told the event's local echo once the SDK has it: it goes out even if the transfer is left. */
  readonly onEcho?: (echo: MatrixEvent) => void;
}

export type MediaTransferFailure =
  | 'conversation-unavailable'
  | 'staged-media-unavailable'
  | 'upload-rejected'
  | 'send-rejected';

export type MediaTransferEvent =
  | {
      readonly kind: 'progress';
      readonly phase: 'validating' | 'encrypting' | 'uploading' | 'sending';
      readonly fraction: number;
    }
  | { readonly kind: 'sent'; readonly eventId: string }
  | {
      readonly kind: 'rejected';
      readonly failure: MediaTransferFailure;
      readonly retryable: boolean;
    }
  | {
      readonly kind: 'indeterminate';
      readonly failure: 'local-echo-missing' | 'send-in-flight';
      readonly retryable: true;
    };

/** A rendered thumbnail and its pixel size — what `thumbnail_info.w/h` records. */
export interface MediaThumbnail {
  readonly blob: Blob;
  readonly w: number;
  readonly h: number;
}

/**
 * What the host that produced a file already measured (the camera plugin). Upload uses these
 * first and analyses the file in the WebView only for what they leave out.
 */
export interface MediaHints {
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  readonly thumbnail?: MediaThumbnail;
  /** Set for a recorded clip, which goes out as a voice message (MSC3245). */
  readonly voice?: VoiceHints;
}

export interface VoiceHints {
  readonly durationMs: number;
  readonly waveform: readonly number[];
}
