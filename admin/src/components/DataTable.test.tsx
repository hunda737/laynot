import { render, screen, within } from '@testing-library/react';
import { DataTable } from './DataTable';
import type { Column } from './DataTable';

interface Row {
  id: number;
  name: string;
}

const columns: Column<Row>[] = [
  { key: 'select', label: 'Select', phoneHeader: 'Select all on this page', header: <input type="checkbox" aria-label="Select all" />, cell: (r) => <input type="checkbox" aria-label={`Select ${r.name}`} /> },
  { key: 'name', header: 'Name', cell: (r) => r.name },
  { key: 'icon', header: <b>!</b>, label: 'Warnings', cell: () => '2' },
  { key: 'actions', header: 'Actions', label: '', cell: () => <button type="button">Edit</button> },
  { key: 'more', header: '', cell: () => <button type="button">More</button> },
];

describe('DataTable', () => {
  it('names each cell for the phone cards, except the ones that hold only buttons', () => {
    render(<DataTable caption="People" columns={columns} rows={[{ id: 1, name: 'Hana' }]} rowKey={(r) => r.id} />);
    const cells = within(screen.getAllByRole('row')[1]).getAllByRole('cell');
    expect(cells.map((c) => c.getAttribute('data-label'))).toEqual(['Select', 'Name', 'Warnings', null, null]);
  });

  it('writes the table roles out, as browsers drop them when the rows become cards', () => {
    const { container } = render(<DataTable caption="People" columns={columns} rows={[{ id: 1, name: 'Hana' }]} rowKey={(r) => r.id} />);
    for (const el of container.querySelectorAll('table, thead, tbody, tr, th, td')) expect(el).toHaveAttribute('role');
    expect(screen.getByRole('table', { name: 'People' })).toBeInTheDocument();
  });

  it('keeps a working header, such as select all, with its text beside it on a phone', () => {
    render(<DataTable columns={columns} rows={[]} rowKey={(r) => r.id} />);
    expect(screen.getByRole('checkbox', { name: 'Select all' })).toBeInTheDocument();
    expect(screen.getByText('Select all on this page')).toHaveClass('md:hidden');
  });
});
