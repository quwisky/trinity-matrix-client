import type { TrnIconName } from '@trinity/components/foundations';
import type { TrnSettingsLayoutSection } from '@trinity/components/overlay';
import type { MatrixRequestFailureTranslate } from '@trinity/util/matrix';
import type { ServerAdminSection } from './server-admin-navigation';

/** In the order shown. */
const SECTIONS: readonly {
  readonly id: ServerAdminSection;
  readonly icon: TrnIconName;
}[] = [
  { id: 'reports', icon: 'flag' },
  { id: 'users', icon: 'users' },
  { id: 'rooms', icon: 'hash' },
  { id: 'codes', icon: 'ticket' },
];

/** The ID of the row that ends a separate admin access. */
export const END_ACCESS = 'end-access';

export function isServerAdminSection(id: string): id is ServerAdminSection {
  return SECTIONS.some((section) => section.id === id);
}

export function serverAdminDirectory(
  translate: MatrixRequestFailureTranslate,
  hasSeparateAccess: boolean,
): readonly TrnSettingsLayoutSection[] {
  const sections = SECTIONS.map(({ id, icon }) => ({
    id,
    icon,
    label: translate(`serverAdmin.sections.${id}`),
  }));
  if (!hasSeparateAccess) return sections;
  return [
    ...sections,
    {
      id: END_ACCESS,
      icon: 'log-out',
      label: translate('serverAdmin.endAccess'),
      isAction: true,
    },
  ];
}
