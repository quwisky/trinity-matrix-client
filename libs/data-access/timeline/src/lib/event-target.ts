import { RelationType, type MatrixEvent } from 'matrix-js-sdk';

/** The id of the message `event` edits; for an undecryptable one, read from the wire. */
export function editTarget(event: MatrixEvent): string | undefined {
  const relation = event.getWireContent()['m.relates_to'] as
    { rel_type?: unknown; event_id?: unknown } | undefined;
  return relation?.rel_type === RelationType.Replace &&
    typeof relation.event_id === 'string' &&
    !event.isRedacted()
    ? relation.event_id
    : undefined;
}

/**
 * The id of the event `event` redacts. Not `getAssociatedId()`: that prefers a relation, which
 * the sender of a redaction can add.
 */
export function redactionTarget(event: MatrixEvent): string | undefined {
  if (!event.isRedaction()) return undefined;
  const target = event.event.redacts ?? event.getContent()['redacts'];
  return typeof target === 'string' && target ? target : undefined;
}
