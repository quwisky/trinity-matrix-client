import { NgComponentOutlet } from '@angular/common';
import { Component, input, signal, type Type } from '@angular/core';
import type { RoomAdmins, RoomPerson } from '@trinity/data-access/server-admin';

export const ME = '@me:one.example';
export const PROJECT = '!project:one.example';
export const LOUNGE = '!lounge:one.example';

export const person = (
  userId: string,
  displayName: string | null = null,
  isInRoom = true,
): RoomPerson => ({
  userId,
  displayName,
  avatarMxc: null,
  isInRoom,
  isLocal: userId.endsWith(':one.example'),
});
export const people = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) =>
    person(`@${prefix}${i}:one.example`, `Person ${i}`),
  );
export const idsOf = (items: readonly RoomPerson[]) =>
  items.map(({ userId }) => userId);

export const TOM = person('@tom:one.example', 'Tom');
export const ANNA = person('@anna:one.example', 'Anna');
export const VIK = person('@vik:other.example', 'Vik');

export const reading = (changes: Partial<RoomAdmins> = {}): RoomAdmins => ({
  roomId: PROJECT,
  name: 'Project X',
  alias: null,
  admins: [TOM],
  candidates: [ANNA],
  handover: { kind: 'possible', by: TOM },
  ...changes,
});

/** Shows a page that can be left. The store outlives it, as in the area. */
@Component({
  template: `@if (isOpen()) {
    <ng-container [ngComponentOutlet]="page()" />
  }`,
  imports: [NgComponentOutlet],
})
export class PageHostComponent {
  readonly page = input.required<Type<unknown>>();
  readonly isOpen = signal(true);
}
