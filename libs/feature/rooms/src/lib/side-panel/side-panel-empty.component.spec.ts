import { render } from '@trinity/testing';
import { provideTrnIcons } from '@trinity/components/foundations';
import { SidePanelEmptyComponent } from './side-panel-empty.component';

describe('SidePanelEmptyComponent', () => {
  it('leaves out the line when it has none', async () => {
    const { container } = await render(SidePanelEmptyComponent, {
      inputs: { icon: 'pin', heading: 'No pins' },
      providers: [provideTrnIcons()],
    });
    expect(container.querySelector('p')).toBeNull();
  });
});
