import type { SystemLineCategory } from '@trinity/data-access/timeline';
import type { MessageRow } from '../message-row/message-row.component';
import type { RoomsTranslate } from '../shared/rooms-translator';

type CountedCategory = Exclude<SystemLineCategory, 'call'> | 'other';

const COUNT_KEY: Readonly<Record<CountedCategory, string>> = {
  membership: 'timeline.list.runs.membership',
  profile: 'timeline.list.runs.profile',
  room: 'timeline.list.runs.room',
  other: 'timeline.list.runs.other',
};
const ORDER: readonly CountedCategory[] = [
  'membership',
  'profile',
  'room',
  'other',
];

/** "Alice and 2 others · 3 membership changes, 1 room change". */
export function summarizeSystemRun(
  events: readonly MessageRow[],
  translate: RoomsTranslate,
): string {
  const names = [...new Set(events.map((event) => event.senderName))];
  const actors =
    names.length === 1
      ? names[0]
      : names.length === 2
        ? translate('timeline.list.runs.actorsTwo', {
            first: names[0],
            second: names[1],
          })
        : translate('timeline.list.runs.actorsMany', {
            first: names[0],
            count: names.length - 1,
          });
  const counts = new Map<CountedCategory, number>();
  for (const event of events) {
    // A call line is never in a run (see groupSystemRuns).
    const category = (event.systemCategory ?? 'other') as CountedCategory;
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const parts = ORDER.filter((category) => counts.has(category)).map(
    (category) =>
      translate(COUNT_KEY[category], { count: counts.get(category) ?? 0 }),
  );
  return translate('timeline.list.runs.summary', {
    actors,
    changes: parts.join(', '),
  });
}

function sameEvents(
  a: readonly MessageRow[],
  b: readonly MessageRow[],
): boolean {
  return a.length === b.length && a.every((event, index) => event === b[index]);
}

/**
 * Fold each run of 2+ adjacent system lines into one row. A day separator or the first unread
 * event starts a new run, so a group never hides either. Its id, `group:<last event>`, survives
 * back-pagination with the run's height and expanded state; its `key` is the FIRST event's, so
 * a run growing at the bottom keeps its DOM row (the list moves that state to the new id) and one growing at the start is recreated.
 */
export function groupSystemRuns(
  rows: readonly MessageRow[],
  firstUnreadId: string | null,
  previous: ReadonlyMap<string, MessageRow>,
  translate: RoomsTranslate,
): { rows: MessageRow[]; runOf: ReadonlyMap<string, string> } {
  const result: MessageRow[] = [];
  const runOf = new Map<string, string>();
  let run: MessageRow[] = [];

  const flush = () => {
    if (run.length === 1) {
      result.push(run[0]);
    } else if (run.length > 1) {
      const id = `group:${run[run.length - 1].id}`;
      const cached = previous.get(id);
      const grouped =
        cached?.systemRun && sameEvents(cached.systemRun.events, run)
          ? cached
          : groupRow(id, run, translate);
      for (const event of run) runOf.set(event.id, id);
      result.push(grouped);
    }
    run = [];
  };

  for (const row of rows) {
    const startsRun = row.daySeparator != null || row.id === firstUnreadId;
    // A call line stays a row of its own, so the ongoing call is never summarized away.
    const alone = row.kind !== 'event' || row.systemCategory === 'call';
    if (alone || startsRun) flush();
    if (alone) result.push(row);
    else run.push(row);
  }
  flush();
  return { rows: result, runOf };
}

function groupRow(
  id: string,
  events: readonly MessageRow[],
  translate: RoomsTranslate,
): MessageRow {
  const summary = summarizeSystemRun(events, translate);
  return {
    ...events[0],
    id,
    body: summary,
    summary,
    showHeader: true,
    systemRun: { events, summary },
  };
}
