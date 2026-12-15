import type { ConfigIssue } from '@trinity/platform-native';
import type { SettingsTranslate } from '../shared/settings-translator';

/**
 * What is wrong, in the user's language and without the path, or null when the issue has
 * no message there: a validator that gives only English, or a scope that has not loaded.
 */
export function configIssueText(
  issue: ConfigIssue,
  translate: SettingsTranslate,
): string | null {
  if (!issue.messageKey) {
    return null;
  }
  const text = translate(issue.messageKey, issue.messageParams);
  // Transloco answers with the key when no language has the message.
  return text && text !== issue.messageKey ? text : null;
}

/** One line of the review: the setting, then what is wrong with it. */
export function configIssueLine(
  issue: ConfigIssue,
  translate: SettingsTranslate,
): string {
  const text = configIssueText(issue, translate);
  if (text === null) {
    return issue.message;
  }
  return issue.path ? `${issue.path}: ${text}` : text;
}
