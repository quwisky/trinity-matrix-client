import { render, screen } from '@trinity/testing';
import { provideTrnIcons } from '@trinity/components/foundations';
import { SidePanelEmptyComponent } from './side-panel-empty.component';

describe('SidePanelEmptyComponent', () => {
  it('shows its heading and line', async () => {
    await render(SidePanelEmptyComponent, {
      inputs: { icon: 'pin', heading: 'No pins', body: 'Pin a message.' },
      providers: [provideTrnIcons()],
    });
    expect(screen.getByRole('heading', { name: 'No pins' })).toBeTruthy();
    expect(screen.getByText('Pin a message.')).toBeTruthy();
  });

  it('leaves out the line when it has none', async () => {
    const { container } = await render(SidePanelEmptyComponent, {
      inputs: { icon: 'pin', heading: 'No pins' },
      providers: [provideTrnIcons()],
    });
    expect(container.querySelector('p')).toBeNull();
  });
});
