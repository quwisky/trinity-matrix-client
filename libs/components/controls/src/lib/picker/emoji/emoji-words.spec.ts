import { wordsOf } from './emoji-words';

describe('wordsOf', () => {
  it('splits at punctuation and spaces', () => {
    expect(wordsOf('see-no-evil: 3 rákok!')).toEqual([
      'see',
      'no',
      'evil',
      '3',
      'rákok',
    ]);
  });

  it('keeps the marks of scripts that write vowels with them', () => {
    expect(wordsOf('नमस्ते दुनिया')).toEqual(['नमस्ते', 'दुनिया']);
  });

  it('finds no word in a picture', () => {
    expect(wordsOf('❤️')).toEqual([]);
  });
});
