// @vitest-environment jsdom
// ToggleGroup accepts `orientation` (default horizontal), styles vertical layout from
// data-orientation, and exposes it through context; Base UI's ToggleGroup primitive must
// receive it too so CompositeRoot keyboard navigation matches the declared orientation.
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { ToggleGroup, ToggleGroupItem } from '../../components/ui/toggle-group';

afterEach(() => {
  cleanup();
});

describe('ToggleGroup orientation reaches Base UI keyboard navigation', () => {
  it('vertical orientation navigates with ArrowDown/ArrowUp, not ArrowLeft/ArrowRight', async () => {
    render(
      createElement(
        ToggleGroup,
        { orientation: 'vertical', 'aria-label': 'layout' },
        createElement(ToggleGroupItem, { value: 'a' }, 'A'),
        createElement(ToggleGroupItem, { value: 'b' }, 'B'),
      ),
    );
    const group = await screen.findByRole('group', { name: 'layout' });
    expect(group.getAttribute('data-orientation')).toBe('vertical');
    const [first, second] = screen.getAllByRole('button');
    first.focus();
    expect(document.activeElement).toBe(first);

    // Vertical composite: ArrowDown moves to the next item.
    await act(async () => {
      fireEvent.keyDown(first, { key: 'ArrowDown' });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement).toBe(second);

    // Vertical composite: ArrowLeft does not move.
    await act(async () => {
      fireEvent.keyDown(second, { key: 'ArrowLeft' });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement).toBe(second);

    // ArrowUp moves back.
    await act(async () => {
      fireEvent.keyDown(second, { key: 'ArrowUp' });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement).toBe(first);
  });
});
