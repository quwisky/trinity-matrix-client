/** pull_request_target runs with secrets on fork PRs, so these workflows must never run PR code. */
import { read, workflow, workflows } from './workspace-sources.mjs';

// The same two paths the repository Actions policy allows; a new one needs the policy updated.
const ALLOWED = ['backport.yml', 'cache-cleanup.yml'];

describe('pull_request_target workflows', () => {
  it('are only the ones the Actions policy allows', () => {
    // `on` may be a string, a list or a map.
    const events = ({ on }) =>
      typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on);
    expect(
      workflows().filter((name) =>
        events(workflow(name)).includes('pull_request_target'),
      ),
    ).toEqual(ALLOWED);
  });

  it.each(ALLOWED)('%s never checks out the pull request', (name) => {
    expect(read(`.github/workflows/${name}`)).not.toContain(
      'pull_request.head',
    );
    const checkouts = Object.values(workflow(name).jobs)
      .flatMap((job) => job.steps)
      .filter((step) => step.uses?.startsWith('actions/checkout@'));
    for (const step of checkouts) expect(step.with?.ref).toBe('main');
  });

  it.each(ALLOWED)('%s keeps expressions out of shell scripts', (name) => {
    const scripts = Object.values(workflow(name).jobs).flatMap((job) =>
      job.steps.flatMap((step) => [step.run ?? '', step.with?.script ?? '']),
    );
    expect(scripts.join('\n')).not.toContain('${{');
  });

  it('cache cleanup has no checkout and only the actions permission', () => {
    const { permissions, jobs } = workflow('cache-cleanup.yml');
    expect(permissions).toEqual({});
    expect(jobs.delete.permissions).toEqual({ actions: 'write' });
    expect(jobs.delete.steps.some((step) => step.uses)).toBe(false);
  });
});
