import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, setCsrfToken } from './api';
import { ChangePasswordPage, JoinPage, RecoverPage, SetupPage, VerifyPage } from './AuthPages';
import { Shell, type MeResponse } from './Shell';
import { TodayPage } from './TodayPage';
import { InboxPage } from './InboxPage';
import { PipelinePage } from './PipelinePage';
import { DealPage } from './DealPage';
import { ActivityPage, CalendarPage, CompanyPage, ReportsPage, ResearchPage, SettingsPage } from './OtherPages';
import { BusinessContextPage } from './BusinessContextPage';
import { WorkPage } from './WorkPage';
import { TeamPage } from './TeamPage';
import { RevenuePage } from './RevenuePage';
import { AppShellSkeleton } from './Skeletons';

export function App() {
  const qc = useQueryClient();
  const { data: me, isLoading, refetch } = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const res = await apiFetch<MeResponse>('/v2/auth/me');
      setCsrfToken(res.csrfToken);
      return res;
    },
    retry: false
  });

  async function handleSwitchWorkspace(orgId: string) {
    await apiFetch('/v2/workspaces/switch', { method: 'POST', json: { orgId } });
    await qc.invalidateQueries();
  }

  async function handleLogout() {
    await apiFetch('/v2/auth/logout', { method: 'POST' });
    setCsrfToken('');
    qc.clear();
    await refetch();
  }

  if (isLoading) {
    return <AppShellSkeleton />;
  }

  const mustChangePassword = Boolean((me?.person as { mustChangePassword?: boolean } | undefined)?.mustChangePassword);
  if (me && mustChangePassword) {
    return (
      <ChangePasswordPage
        email={me.person.email}
        onDone={() => void refetch()}
        onLogout={() => void handleLogout()}
      />
    );
  }

  return (
    <Routes>
      <Route path="/join" element={<JoinPage onAuthed={() => void refetch()} />} />
      <Route path="/verify" element={<VerifyPage />} />
      <Route path="/recover" element={<RecoverPage />} />
      <Route
        path="/setup"
        element={me ? <SetupPage onComplete={() => void refetch()} /> : <Navigate to="/join" replace />}
      />

      {me && me.activeOrgId ? (
        <Route element={<Shell me={me} onSwitchWorkspace={handleSwitchWorkspace} onLogout={handleLogout} />}>
          <Route path="/today" element={<TodayPage />} />
          <Route path="/today/reviews/:id" element={<InboxPage />} />
          <Route path="/inbox" element={<InboxPage />} />
          <Route path="/pipeline" element={<PipelinePage />} />
          <Route path="/deals/:id" element={<DealPage />} />
          <Route path="/companies/:id" element={<CompanyPage />} />
          <Route path="/research" element={<ResearchPage />} />
          <Route path="/work" element={<WorkPage />} />
          <Route path="/team" element={<TeamPage />} />
          <Route path="/revenue" element={<RevenuePage />} />
          <Route path="/context" element={<BusinessContextPage />} />
          <Route path="/calendar" element={<CalendarPage />} />
          <Route path="/reports" element={<ReportsPage />} />
          <Route path="/performance" element={<Navigate to="/reports" replace />} />
          <Route path="/activity" element={<ActivityPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/today" replace />} />
        </Route>
      ) : (
        <Route path="*" element={<Navigate to={me ? '/setup' : '/join'} replace />} />
      )}
    </Routes>
  );
}
