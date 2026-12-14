import { Injectable } from '@angular/core';
import type {
  NotificationIntent,
  NotificationPolicyDecision,
  NotificationPolicyInput,
} from './notification-intent';
import { PREVIEW_LIMIT } from './preview-limit';

/** Pure notification policy: no Router, SDK, DOM, or host dependency. */
@Injectable({ providedIn: 'root' })
export class NotificationPolicy {
  decide(input: NotificationPolicyInput): NotificationPolicyDecision {
    const { event, rules, visibility } = input;
    if (!event.accountId || !event.roomId || !event.eventId) {
      return { kind: 'suppress', reason: 'missing-destination' };
    }
    if (event.senderId === input.viewerId) {
      return { kind: 'suppress', reason: 'own-event' };
    }
    if (
      visibility.foreground &&
      visibility.conversation?.accountId === event.accountId &&
      visibility.conversation.roomId === event.roomId
    ) {
      return { kind: 'suppress', reason: 'visible-conversation' };
    }
    // Push delivers messages only; reactions have no push source and always present.
    if (
      visibility.hidden &&
      input.backgroundDelivery === 'push' &&
      event.kind !== 'reaction'
    ) {
      return { kind: 'suppress', reason: 'push-owns-background' };
    }
    if (!rules.notify) {
      return { kind: 'suppress', reason: 'rules' };
    }
    if (input.duplicate) {
      return { kind: 'suppress', reason: 'duplicate' };
    }

    const reaction = event.kind === 'reaction';
    const id = `${event.accountId} ${reaction ? 'reaction ' : ''}${event.eventId}`;
    const tag = `${event.accountId} ${event.roomId}${reaction ? ` reaction ${event.eventId}` : ''}`;
    const destination = Object.freeze({
      accountId: event.accountId,
      roomId: event.roomId,
      eventId: event.eventId,
    });
    const { translate } = input;
    const genericBody = translate('notification.newMessage');
    const textMode = input.textMode ?? 'show';
    if (textMode === 'always-hide') {
      // Built before anything reads the event's text, sender or room; the tag and destination
      // are identifiers that are never shown.
      return {
        kind: 'present',
        intent: Object.freeze({
          id,
          // Twin of DEFAULT_APP_NAME (runtime/host); the policy stays free of the host.
          title: input.appName || 'Trinity',
          body: genericBody,
          tag,
          silent: rules.silent,
          privacy: 'generic',
          destination,
        }),
      };
    }

    const body = event.body?.trim();
    let heading = event.senderName;
    if (reaction) {
      const keys = event.reactionKeys
        .slice(0, 3)
        .map((key) => key.slice(0, 32))
        .join(' ');
      heading = translate('notification.reacted', {
        name: heading,
        others: Math.max(event.senderCount - 1, 0),
        keys: `${keys}${event.reactionKeys.length > 3 ? ' …' : ''}`,
      });
    }
    const intent: NotificationIntent = Object.freeze({
      id,
      title:
        event.roomName && !(event.direct && event.roomName === heading)
          ? `${heading} · ${event.roomName}`
          : heading,
      body: reaction
        ? translate('notification.yourMessage', {
            hasBody: !!body,
            body: body?.slice(0, PREVIEW_LIMIT),
          })
        : body
          ? body.slice(0, PREVIEW_LIMIT)
          : genericBody,
      tag,
      silent: rules.silent,
      ...(textMode === 'hide-on-lock-screen'
        ? { privacy: 'lock-screen' as const }
        : {}),
      destination,
    });
    return { kind: 'present', intent };
  }
}
