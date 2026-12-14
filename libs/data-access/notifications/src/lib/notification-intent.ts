import type { CommonTranslate } from '@trinity/runtime/i18n';
import type { NotificationTextMode } from './notification-text.port';

/** A bounded, SDK-free event considered by notification delivery policy. */
interface NotificationEventContext {
  readonly accountId: string;
  readonly roomId: string;
  readonly eventId: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly roomName: string | null;
  /** A direct chat, usually named after the other person. */
  readonly direct?: boolean;
  readonly body: string | null;
}

export interface ReactionNotificationEvent extends NotificationEventContext {
  readonly kind: 'reaction';
  readonly senderCount: number;
  readonly reactionKeys: readonly string[];
}

export type NotificationEvent =
  | (NotificationEventContext & { readonly kind: 'message' | 'unsupported' })
  | ReactionNotificationEvent;

/** The exact semantic destination carried through presentation and activation. */
export interface NotificationDestination {
  readonly accountId: string;
  readonly roomId: string;
  readonly eventId: string;
}

/** A complete, platform-neutral request produced by Notifications policy. */
export interface NotificationIntent {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly tag: string;
  readonly silent: boolean;
  /**
   * `generic`: Always hide — title and body carry nothing about the message. `lock-screen`:
   * full text, redacted by the OS on the lock screen where the host supports it.
   */
  readonly privacy?: 'generic' | 'lock-screen';
  readonly destination: NotificationDestination;
}

/** Long-lived application-facing events emitted by one notification session. */
export type NotificationRuntimeEvent =
  | {
      readonly kind: 'activated';
      readonly destination: NotificationDestination;
    }
  | {
      readonly kind: 'health';
      readonly fact: import('./notification-health.models').NotificationPresentationHealth;
    }
  | {
      readonly kind: 'incident';
      readonly incident: import('./notification-health.models').NotificationIncident;
    };

export interface NotificationPolicyInput {
  readonly event: NotificationEvent;
  readonly viewerId: string;
  readonly rules: {
    readonly notify: boolean;
    readonly silent: boolean;
  };
  readonly visibility: {
    readonly foreground: boolean;
    /** The page is not visible at all (`document.visibilityState === 'hidden'`). */
    readonly hidden: boolean;
    readonly conversation: {
      readonly accountId: string;
      readonly roomId: string;
    } | null;
  };
  readonly duplicate: boolean;
  /**
   * Who presents message notifications while the page is hidden: this policy (`app`), or
   * the native push renderer (`push`, Android once push is registered; see PushService).
   */
  readonly backgroundDelivery: 'app' | 'push';
  /** App lock's Notification text; Show when absent. */
  readonly textMode?: NotificationTextMode;
  /** The running app's name, the title of a generic notification; "Trinity" when absent. */
  readonly appName?: string;
  readonly translate: CommonTranslate;
}

export type NotificationPolicyDecision =
  | { readonly kind: 'present'; readonly intent: NotificationIntent }
  | {
      readonly kind: 'suppress';
      readonly reason:
        | 'own-event'
        | 'visible-conversation'
        | 'rules'
        | 'duplicate'
        | 'push-owns-background'
        | 'missing-destination';
    };
