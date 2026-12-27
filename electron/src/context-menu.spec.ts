import { beforeEach, describe, expect, it, vi } from 'vitest';

const { buildFromTemplate, popup, writeText } = vi.hoisted(() => ({
  buildFromTemplate: vi.fn(),
  popup: vi.fn(),
  writeText: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getLocale: () => 'en-US' },
  clipboard: { writeText },
  Menu: { buildFromTemplate },
}));
vi.mock('./window', () => ({
  EXTERNAL_LINK: /^(?:https?:\/\/|mailto:)/i,
}));

import { installContextMenu } from './context-menu';

type Item = {
  label?: string;
  role?: string;
  enabled?: boolean;
  click?: () => void;
};

const nothing = {
  x: 4,
  y: 8,
  linkURL: '',
  mediaType: 'none',
  hasImageContents: false,
  isEditable: false,
  selectionText: '',
  editFlags: {
    canCut: false,
    canCopy: false,
    canPaste: false,
    canSelectAll: false,
  },
};

describe('installContextMenu', () => {
  const copyImageAt = vi.fn();
  let rightClick: (params: object) => Item[];

  beforeEach(() => {
    buildFromTemplate.mockReset().mockReturnValue({ popup });
    popup.mockReset();
    writeText.mockReset();
    copyImageAt.mockReset();
    let listener: (event: unknown, params: unknown) => void = () => undefined;
    const on = vi.fn((_event: string, cb: typeof listener) => (listener = cb));
    const window = { webContents: { on, copyImageAt } };
    installContextMenu(window as never);
    expect(on.mock.calls[0][0]).toBe('context-menu');
    rightClick = (params) => {
      listener({}, { ...nothing, ...params });
      return (buildFromTemplate.mock.calls.at(-1)?.[0] ?? []) as Item[];
    };
  });

  it("copies a link's address", () => {
    const [item, ...rest] = rightClick({ linkURL: 'https://example.org/a' });
    expect(item.label).toBe('Copy Link Address');
    expect(rest).toEqual([]);
    expect(popup).toHaveBeenCalledOnce();

    item.click?.();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('https://example.org/a');
  });

  it('copies a picture', () => {
    const [item] = rightClick({ mediaType: 'image', hasImageContents: true });
    expect(item.label).toBe('Copy Image');

    item.click?.();
    expect(copyImageAt).toHaveBeenCalledExactlyOnceWith(4, 8);
  });

  it('copies selected text', () => {
    expect(rightClick({ selectionText: 'hello' })).toEqual([{ role: 'copy' }]);
  });

  it('offers in a text field what the field allows', () => {
    const editFlags = { ...nothing.editFlags, canPaste: true };
    expect(rightClick({ isEditable: true, editFlags })).toEqual([
      { role: 'cut', enabled: false },
      { role: 'copy', enabled: false },
      { role: 'paste', enabled: true },
      { type: 'separator' },
      { role: 'selectAll', enabled: false },
    ]);
  });

  it.each([
    {},
    { linkURL: 'trinity://app/rooms' },
    { mediaType: 'image', hasImageContents: false },
    { selectionText: ' ' },
  ])('opens no menu where it has nothing to offer: %j', (params) => {
    rightClick(params);
    expect(popup).not.toHaveBeenCalled();
  });
});
