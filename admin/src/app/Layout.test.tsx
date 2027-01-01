import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeUser } from '@/test/helpers';
import { renderRoutes } from '@/test/render';
import { Layout } from './Layout';

const show = (over: Parameters<typeof makeUser>[0] = {}, auth: Parameters<typeof renderRoutes>[0]['auth'] = {}) =>
  renderRoutes({
    user: makeUser(over),
    auth,
    route: '/dashboard',
    routes: [{ element: <Layout />, children: [{ path: '/dashboard', element: <p>Dashboard page</p> }, { path: '/questions', element: <p>Questions page</p> }] }],
  });

const menuButton = () => screen.getByRole('button', { name: 'Open menu' });
const drawer = () => screen.queryByRole('dialog', { name: 'Menu' });
const inDrawer = () => within(screen.getByRole('dialog', { name: 'Menu' }));

describe('the phone drawer', () => {
  it('is closed at first, and closes when a page is picked', async () => {
    const user = userEvent.setup();
    show();
    expect(drawer()).not.toBeInTheDocument();
    await user.click(menuButton());
    expect(menuButton()).toHaveAttribute('aria-expanded', 'true');
    await user.click(inDrawer().getByRole('link', { name: 'All questions' }));
    expect(await screen.findByText('Questions page')).toBeInTheDocument();
    expect(drawer()).not.toBeInTheDocument();
    expect(menuButton()).toHaveFocus();
  });

  it('closes with Esc and with a tap outside, and gives focus back to the menu button', async () => {
    const user = userEvent.setup();
    show();
    await user.click(menuButton());
    await user.keyboard('{Escape}');
    expect(drawer()).not.toBeInTheDocument();
    expect(menuButton()).toHaveFocus();

    await user.click(menuButton());
    await user.click(screen.getByTestId('drawer-backdrop'));
    expect(drawer()).not.toBeInTheDocument();
    expect(menuButton()).toHaveFocus();
  });

  it('closes when the browser goes back', async () => {
    const user = userEvent.setup();
    const { router } = show();
    await user.click(menuButton());
    await user.click(inDrawer().getByRole('link', { name: 'All questions' }));
    await user.click(menuButton());
    expect(drawer()).toBeInTheDocument();
    await router.navigate(-1);
    await waitFor(() => expect(drawer()).not.toBeInTheDocument());
  });

  it('keeps focus inside while open', async () => {
    const user = userEvent.setup();
    show();
    await user.click(menuButton());
    const close = inDrawer().getByRole('button', { name: 'Close menu' });
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(inDrawer().getAllByRole('link').at(-1)).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
  });

  it.each([
    ['admin', true],
    ['editor', false],
  ] as const)('shows the admin-only pages to an %s: %s', async (role, shown) => {
    const user = userEvent.setup();
    show({ role });
    await user.click(menuButton());
    for (const name of ['Users', 'App sections', 'Broadcasts']) {
      expect(!!inDrawer().queryByRole('link', { name })).toBe(shown);
    }
  });
});

describe('the phone account menu', () => {
  const account = () => screen.getByRole('button', { name: 'Account' });
  const menu = () => within(screen.getByRole('group', { name: 'Account' }));

  it('switches the theme and signs out', async () => {
    const user = userEvent.setup();
    const signOut = vi.fn(async () => undefined);
    show({}, { signOut });
    await user.click(account());
    await user.click(menu().getByRole('button', { name: 'Switch to dark mode' }));
    expect(document.documentElement).toHaveClass('dark');
    await user.click(menu().getByRole('button', { name: 'Switch to light mode' }));
    await user.click(menu().getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledOnce();
  });

  it('opens the password dialog, and focus comes back to the account button', async () => {
    const user = userEvent.setup();
    show({ username: 'hana' });
    await user.click(account());
    await user.click(menu().getByRole('button', { name: 'Change password' }));
    expect(screen.queryByRole('group', { name: 'Account' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Change password' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(account()).toHaveFocus();
  });

  it('closes with Esc and with a tap outside', async () => {
    const user = userEvent.setup();
    show();
    await user.click(account());
    await user.keyboard('{Escape}');
    expect(account()).toHaveAttribute('aria-expanded', 'false');
    await user.click(account());
    await user.click(screen.getByText('Dashboard page'));
    expect(account()).toHaveAttribute('aria-expanded', 'false');
  });
});
