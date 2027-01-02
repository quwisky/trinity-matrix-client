import { placeMenu } from './place-menu';

const menu = { width: 200, height: 40 };
const at = (left: number, top: number) => ({
  left,
  top,
  width: 36,
  height: 36,
});

describe('placeMenu', () => {
  it('centres the menu above its anchor and points at it', () => {
    expect(placeMenu(at(150, 100), menu, 352)).toEqual({
      left: 68,
      top: 52,
      pointer: 100,
      isBelow: false,
    });
  });

  it('stays within the sides and still points at the anchor', () => {
    expect(placeMenu(at(8, 100), menu, 352)).toMatchObject({
      left: 8,
      pointer: 18,
    });
    expect(placeMenu(at(308, 100), menu, 352)).toMatchObject({
      left: 144,
      pointer: 182,
    });
  });

  it('goes below an anchor without room above it', () => {
    expect(placeMenu(at(300, 8), menu, 352)).toMatchObject({
      top: 52,
      isBelow: true,
    });
  });
});
