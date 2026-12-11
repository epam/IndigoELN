import { createFileRoute, Outlet, redirect } from '@tanstack/react-router';
import { useEffect } from 'react';

import { AppShell } from '@/components/layout/app-shell';
import { auth } from '@/lib/auth';
import { prewarmKetcher } from '@/lib/ketcher';

export const Route = createFileRoute('/_auth')({
  beforeLoad: async ({ location }) => {
    if (await auth.getAccessToken()) return;
    // Keycloak redirects to its own login page and never hands control back here. Cognito
    // answers false, because its credential form is the /login route.
    if (await auth.requireLogin(location.href)) return;
    throw redirect({ to: '/login', search: { redirect: location.href } });
  },
  component: AuthLayout,
});

function AuthLayout() {
  // Reaction schemes are drawn by Ketcher on most pages, so its ~1.3 s cold start is begun once
  // the shell has painted rather than at the first structure. Idle, so it never competes with the
  // page's own first load; Safari has no requestIdleCallback.
  useEffect(() => {
    if ('requestIdleCallback' in window) {
      const id = requestIdleCallback(() => prewarmKetcher());
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(prewarmKetcher, 0);
    return () => clearTimeout(id);
  }, []);

  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}
