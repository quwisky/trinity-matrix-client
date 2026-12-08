import { describe, expect, it } from 'vitest';
import {
  ownPresenceChoiceContent,
  parseOwnPresenceChoice,
} from './own-presence-choice';

const IDLE = 'org.continuwuity.presence_v2.msc4532.idle';

describe('own presence choice', () => {
  it('reads the three states', () => {
    expect(parseOwnPresenceChoice({ status: { msg: 'Back at 3' } })).toEqual({
      presence: 'online',
      statusMessage: 'Back at 3',
    });
    expect(parseOwnPresenceChoice({ state_override: IDLE })).toEqual({
      presence: 'unavailable',
      statusMessage: '',
    });
    expect(
      parseOwnPresenceChoice({ state_override: 'offline', status: {} }),
    ).toEqual({ presence: 'offline', statusMessage: '' });
  });

  it.each([
    undefined,
    null,
    'x',
    7,
    [],
    { state_override: 42 },
    { state_override: 'busy' },
    { state_override: 'active' },
    { status: null },
    { status: { msg: 7 } },
    { status: 'x' },
  ])('reads %j as online with no message', (content) => {
    expect(parseOwnPresenceChoice(content)).toEqual({
      presence: 'online',
      statusMessage: '',
    });
  });

  it('trims the message when reading and writing', () => {
    expect(
      parseOwnPresenceChoice({ status: { msg: '  hi ' } }).statusMessage,
    ).toBe('hi');
    expect(
      ownPresenceChoiceContent({ presence: 'online', statusMessage: ' hi ' }),
    ).toEqual({ status: { msg: 'hi' } });
  });

  it('writes each state, omitting the override for online', () => {
    expect(
      ownPresenceChoiceContent({ presence: 'unavailable', statusMessage: '' }),
    ).toEqual({ state_override: IDLE, status: { msg: '' } });
    expect(
      ownPresenceChoiceContent({ presence: 'offline', statusMessage: '' }),
    ).toEqual({ state_override: 'offline', status: { msg: '' } });
  });

  it('round-trips', () => {
    for (const presence of ['online', 'unavailable', 'offline'] as const) {
      const choice = { presence, statusMessage: 'x' };
      expect(parseOwnPresenceChoice(ownPresenceChoiceContent(choice))).toEqual(
        choice,
      );
    }
  });
});
