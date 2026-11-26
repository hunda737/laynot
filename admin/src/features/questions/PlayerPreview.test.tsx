import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeQuestion } from '@/test/fixtures';
import { PlayerPreview } from './PlayerPreview';

afterEach(() => vi.restoreAllMocks());

const q = makeQuestion();
const choiceButtons = () => within(screen.getByRole('region', { name: 'Player preview' })).getAllByRole('listitem').map((li) => within(li).getByRole('button'));

describe('<PlayerPreview>', () => {
  it('shows the question in English with all four choices, and hides the answer and the fact', () => {
    render(<PlayerPreview question={q} />);
    expect(screen.getByText(q.text.en)).toBeInTheDocument();
    expect(choiceButtons()).toHaveLength(4);
    for (const c of q.choices) expect(screen.getByText(c.en)).toBeInTheDocument();
    expect(screen.queryByText('✓ Correct')).not.toBeInTheDocument();
    expect(screen.queryByText(q.fact.en)).not.toBeInTheDocument();
  });

  it('switches to Amharic and marks the text lang="am" so the Ethiopic font applies', async () => {
    render(<PlayerPreview question={q} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'አማርኛ' }));
    const text = screen.getByText(q.text.am);
    expect(text).toHaveAttribute('lang', 'am');
    expect(screen.getByText(q.choices[0].am)).toBeInTheDocument();
    expect(screen.queryByText(q.text.en)).not.toBeInTheDocument();
  });

  it('reveals the correct answer and the fact after a wrong pick, and locks the choices', async () => {
    // Math.random = 0 keeps the shuffle deterministic: the order becomes [1, 2, 3, 0].
    vi.spyOn(Math, 'random').mockReturnValue(0);
    render(<PlayerPreview question={q} />);
    const buttons = choiceButtons();
    const wrong = buttons.find((b) => b.textContent?.includes(q.choices[2].en));
    if (!wrong) throw new Error('choice not found');
    await userEvent.setup().click(wrong);

    expect(screen.getByText('✓ Correct')).toBeInTheDocument();
    expect(screen.getByText('✗ Your pick')).toBeInTheDocument();
    expect(screen.getByText(q.fact.en)).toBeInTheDocument();
    // The correct choice carries the marker, and every choice is now disabled.
    const correct = buttons.find((b) => b.textContent?.includes('✓ Correct'));
    expect(correct).toHaveTextContent(q.choices[0].en);
    for (const b of choiceButtons()) expect(b).toBeDisabled();
  });

  it('treats choices[0] as correct wherever the shuffle puts it', async () => {
    for (const r of [0, 0.3, 0.6, 0.99]) {
      vi.spyOn(Math, 'random').mockReturnValue(r);
      const { unmount } = render(<PlayerPreview question={q} />);
      await userEvent.setup().click(choiceButtons()[0]);
      const marked = choiceButtons().find((b) => b.textContent?.includes('✓ Correct'));
      expect(marked).toHaveTextContent(q.choices[0].en);
      unmount();
    }
  });

  it('Reshuffle starts over: hides the answer again', async () => {
    render(<PlayerPreview question={q} />);
    const user = userEvent.setup();
    await user.click(choiceButtons()[0]);
    expect(screen.getByText(q.fact.en)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reshuffle' }));
    expect(screen.queryByText(q.fact.en)).not.toBeInTheDocument();
    for (const b of choiceButtons()) expect(b).toBeEnabled();
  });
});
