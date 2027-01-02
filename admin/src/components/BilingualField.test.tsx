import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BilingualField } from './BilingualField';

const field = (enValue: string, amValue: string) => <BilingualField label="Question" name="Question text" enValue={enValue} amValue={amValue} enProps={{}} amProps={{}} />;

describe('<BilingualField>', () => {
  it('warns under each box holding the other language, and not otherwise', () => {
    const { rerender } = render(field('ጤፍ ምንድን ነው?', 'What is teff?'));
    expect(screen.getByText(/has Amharic letters/)).toBeInTheDocument();
    expect(screen.getByText(/no Amharic letters/)).toBeInTheDocument();

    rerender(field('What is teff?', 'ጤፍ ምንድን ነው?'));
    expect(screen.queryByText(/Amharic letters/)).not.toBeInTheDocument();
  });
});
