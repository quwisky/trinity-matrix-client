import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom } from 'rxjs';
import {
  ClientEvent,
  EventType,
  PushRuleActionName,
  RuleId,
  type MatrixEvent,
  type PushRuleAction,
} from 'matrix-js-sdk';
import { describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { PushRulesService, type PushRuleToggle } from './push-rules.service';

interface FakeRule {
  rule_id: string;
  enabled: boolean;
  /** Defaults to a rule that notifies. */
  actions?: PushRuleAction[];
}

const withActions = (rules: FakeRule[] = []) =>
  rules.map((rule) => ({ actions: [PushRuleActionName.Notify], ...rule }));

function setup(
  rules: {
    override?: FakeRule[];
    content?: FakeRule[];
    underride?: FakeRule[];
  } = {},
) {
  const setPushRuleEnabled = vi.fn().mockResolvedValue({});
  const setPushRuleActions = vi.fn().mockResolvedValue({});
  const instance = {
    pushRules: {
      global: {
        override: withActions(rules.override),
        content: withActions(rules.content),
        room: [],
        sender: [],
        underride: withActions(rules.underride),
      },
    },
    setPushRuleEnabled,
    setPushRuleActions,
    on: vi.fn(),
    off: vi.fn(),
  };
  TestBed.configureTestingModule({
    providers: [
      PushRulesService,
      MockProvider(MatrixClientService, {
        isInitialized: true,
        instance: instance as never,
      }),
    ],
  });
  return {
    svc: TestBed.inject(PushRulesService),
    setPushRuleEnabled,
    setPushRuleActions,
    instance,
  };
}

function toggleFor(svc: PushRulesService, id: RuleId): PushRuleToggle {
  const found = svc.toggles.find((t) => t.id === id);
  if (!found) {
    throw new Error(`no toggle for ${id}`);
  }
  return found;
}

function byLabel(svc: PushRulesService, label: string): PushRuleToggle {
  const found = svc.toggles.find((t) => t.labelKey === label);
  if (!found) {
    throw new Error(`no toggle labelled "${label}"`);
  }
  return found;
}

const MENTIONS_LABEL = 'settings.notifications.rule.userMention';

describe('PushRulesService', () => {
  it('moves its revision when the account’s push rules sync, and only then', () => {
    const { svc, instance } = setup();
    svc.connect();
    const handler = instance.on.mock.calls.find(
      (call) => call[0] === ClientEvent.AccountData,
    )?.[1] as (event: MatrixEvent) => void;
    const event = (type: string) => ({ getType: () => type }) as MatrixEvent;

    const before = svc.revision();
    handler(event('m.direct'));
    expect(svc.revision()).toBe(before);
    handler(event(EventType.PushRules));
    expect(svc.revision()).toBeGreaterThan(before);
    svc.disconnect();
  });

  it('isOn reads a plain rule’s enabled state', () => {
    const { svc } = setup({
      override: [{ rule_id: RuleId.InviteToSelf, enabled: true }],
    });
    expect(svc.isOn(toggleFor(svc, RuleId.InviteToSelf))).toBe(true);
  });

  it('isOn is true for the master toggle when the master rule is disabled', () => {
    const { svc } = setup({
      override: [{ rule_id: RuleId.Master, enabled: false }],
    });
    // master disabled → notifications are ON
    expect(svc.isOn(toggleFor(svc, RuleId.Master))).toBe(true);
  });

  it('isOn is false for the master toggle when the master rule is enabled', () => {
    const { svc } = setup({
      override: [{ rule_id: RuleId.Master, enabled: true }],
    });
    expect(svc.isOn(toggleFor(svc, RuleId.Master))).toBe(false);
  });

  it('isOn defaults to false for a rule the server does not define', () => {
    const { svc } = setup();
    expect(svc.isOn(toggleFor(svc, RuleId.Message))).toBe(false);
  });

  it('setOn is cold and enables a plain rule on subscribe', async () => {
    const { svc, setPushRuleEnabled } = setup();
    const toggle = toggleFor(svc, RuleId.InviteToSelf);

    const action = svc.setOn(toggle, true);
    expect(setPushRuleEnabled).not.toHaveBeenCalled(); // cold

    await firstValueFrom(action);
    expect(setPushRuleEnabled).toHaveBeenCalledWith(
      'global',
      'override',
      RuleId.InviteToSelf,
      true,
    );
  });

  it('setOn inverts the master rule when writing', async () => {
    const { svc, setPushRuleEnabled } = setup();

    // Turning notifications OFF must ENABLE the master kill-switch.
    await firstValueFrom(svc.setOn(toggleFor(svc, RuleId.Master), false));
    expect(setPushRuleEnabled).toHaveBeenCalledWith(
      'global',
      'override',
      RuleId.Master,
      true,
    );
  });

  describe.each([
    ['no actions', []],
    ['the retired dont_notify action', [PushRuleActionName.DontNotify]],
  ])('an enabled rule another client silenced with %s', (_name, actions) => {
    const silenced = () =>
      setup({
        underride: [{ rule_id: RuleId.Message, enabled: true, actions }],
      });

    it('reads as off', () => {
      const { svc } = silenced();
      expect(svc.isOn(toggleFor(svc, RuleId.Message))).toBe(false);
    });

    it('notifies again once switched on', async () => {
      const { svc, setPushRuleActions, setPushRuleEnabled } = silenced();

      await firstValueFrom(svc.setOn(toggleFor(svc, RuleId.Message), true));

      expect(setPushRuleActions).toHaveBeenCalledExactlyOnceWith(
        'global',
        'underride',
        RuleId.Message,
        [PushRuleActionName.Notify],
      );
      expect(setPushRuleEnabled).toHaveBeenCalledWith(
        'global',
        'underride',
        RuleId.Message,
        true,
      );
    });

    it('fails when its actions could not be written', async () => {
      const { svc, setPushRuleActions, setPushRuleEnabled } = silenced();
      setPushRuleActions.mockRejectedValue(new Error('offline'));

      await expect(
        firstValueFrom(svc.setOn(toggleFor(svc, RuleId.Message), true)),
      ).rejects.toThrow('offline');
      expect(setPushRuleEnabled).not.toHaveBeenCalled();
    });
  });

  it('leaves the actions of a rule that notifies as they are', async () => {
    const { svc, setPushRuleActions } = setup({
      underride: [{ rule_id: RuleId.Message, enabled: false }],
    });

    await firstValueFrom(svc.setOn(toggleFor(svc, RuleId.Message), true));

    expect(setPushRuleActions).not.toHaveBeenCalled();
  });

  // A rule like "mentions my name" exists under different ids across homeservers:
  // modern servers (intentional mentions) expose .m.rule.is_user_mention, older ones
  // .m.rule.contains_display_name, and current Synapse ships BOTH. Binding to a single
  // hardcoded legacy id makes the checkbox unsettable where that id is absent.
  describe('mention toggle across homeserver rule sets', () => {
    it('reads and writes the modern rule when only is_user_mention exists', async () => {
      const { svc, setPushRuleEnabled } = setup({
        override: [{ rule_id: RuleId.IsUserMention, enabled: true }],
      });
      const toggle = byLabel(svc, MENTIONS_LABEL);

      expect(svc.isOn(toggle)).toBe(true);

      await firstValueFrom(svc.setOn(toggle, false));
      expect(setPushRuleEnabled).toHaveBeenCalledWith(
        'global',
        'override',
        RuleId.IsUserMention,
        false,
      );
      expect(setPushRuleEnabled).not.toHaveBeenCalledWith(
        'global',
        'override',
        RuleId.ContainsDisplayName,
        expect.anything(),
      );
    });

    it('falls back to the legacy rule when only contains_display_name exists', async () => {
      const { svc, setPushRuleEnabled } = setup({
        override: [{ rule_id: RuleId.ContainsDisplayName, enabled: false }],
      });
      const toggle = byLabel(svc, MENTIONS_LABEL);

      expect(svc.isOn(toggle)).toBe(false);

      await firstValueFrom(svc.setOn(toggle, true));
      expect(setPushRuleEnabled).toHaveBeenCalledWith(
        'global',
        'override',
        RuleId.ContainsDisplayName,
        true,
      );
    });

    it('writes every present duplicate so the checkbox stays authoritative', async () => {
      const { svc, setPushRuleEnabled } = setup({
        override: [
          { rule_id: RuleId.IsUserMention, enabled: true },
          { rule_id: RuleId.ContainsDisplayName, enabled: true },
        ],
      });

      await firstValueFrom(svc.setOn(byLabel(svc, MENTIONS_LABEL), false));

      expect(setPushRuleEnabled).toHaveBeenCalledWith(
        'global',
        'override',
        RuleId.IsUserMention,
        false,
      );
      expect(setPushRuleEnabled).toHaveBeenCalledWith(
        'global',
        'override',
        RuleId.ContainsDisplayName,
        false,
      );
    });

    it('turns off the older rule for the username too', async () => {
      const { svc, setPushRuleEnabled } = setup({
        override: [{ rule_id: RuleId.IsUserMention, enabled: false }],
        content: [{ rule_id: RuleId.ContainsUserName, enabled: true }],
      });
      const toggle = byLabel(svc, MENTIONS_LABEL);

      expect(svc.isOn(toggle)).toBe(true);

      await firstValueFrom(svc.setOn(toggle, false));
      expect(setPushRuleEnabled).toHaveBeenCalledWith(
        'global',
        'content',
        RuleId.ContainsUserName,
        false,
      );
    });

    it('isOn is true when any present duplicate is enabled', () => {
      const { svc } = setup({
        override: [
          { rule_id: RuleId.IsUserMention, enabled: false },
          { rule_id: RuleId.ContainsDisplayName, enabled: true },
        ],
      });

      expect(svc.isOn(byLabel(svc, MENTIONS_LABEL))).toBe(true);
    });
  });
});
