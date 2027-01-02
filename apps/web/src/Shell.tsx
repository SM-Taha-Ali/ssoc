import React, { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Sun, Mail, Columns3, Search, Calendar, BarChart3, Settings, Bell, Bookmark, ChevronDown, LogOut, ArrowLeft, Briefcase, CheckSquare, Users, Wallet
} from 'lucide-react';
import { apiFetch, initials } from './api';

export interface MeResponse {
  csrfToken: string;
  person: { id: string; email: string; name: string };
  activeOrgId?: string;
  memberId?: string;
  role?: 'owner' | 'manager' | 'seller';
  zone?: string;
  memberships: Array<{ orgId: string; orgName: string; slug: string; memberId: string; role: string; zone: string }>;
}

export function Shell({ me, onSwitchWorkspace, onLogout }: {
  me: MeResponse;
  onSwitchWorkspace: (orgId: string) => Promise<void>;
  onLogout: () => Promise<void>;
}) {
  const loc = useLocation();
  const nav = useNavigate();
  const [searchOpen, setSearchOpen] = useState(false);
  const [wsOpen, setWsOpen] = useState(false);
  const [q, setQ] = useState('');

  const { data: inboxData } = useQuery({
    queryKey: ['inbox-count', me.activeOrgId],
    queryFn: () => apiFetch<{ items: Array<{ reviewState: string }> }>('/v2/inbox'),
    enabled: Boolean(me.activeOrgId)
  });
  const pendingCount = inboxData?.items.filter((i) => i.reviewState === 'pending').length ?? 0;

  const { data: searchData } = useQuery({
    queryKey: ['global-search', q, me.activeOrgId],
    queryFn: () => apiFetch<{
      companies: Array<{ _id: string; name: string; canonicalDomain?: string }>;
      deals: Array<{ _id: string; title: string; stage: string }>;
    }>(`/v2/search?q=${encodeURIComponent(q)}`),
    enabled: searchOpen && q.trim().length > 1
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setWsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const activeWs = me.memberships.find((m) => m.orgId === me.activeOrgId);
  const parts = loc.pathname.split('/').filter(Boolean);
  const rootSegment = parts[0] || 'today';
  const crumbTitle =
    rootSegment === 'deals'
      ? 'Opportunity'
      : rootSegment === 'companies'
        ? 'Company'
        : rootSegment === 'context'
          ? 'Business Context'
          : rootSegment === 'work'
            ? 'Work'
            : rootSegment === 'team'
              ? 'Team'
              : rootSegment === 'revenue'
                ? 'Revenue'
                : rootSegment.charAt(0).toUpperCase() + rootSegment.slice(1);
  const isSubPage = rootSegment === 'activity' || rootSegment === 'deals' || rootSegment === 'companies' || parts[1] === 'reviews';
  const parentRoute =
    rootSegment === 'deals' || rootSegment === 'companies'
      ? { to: '/pipeline', label: 'Pipeline' }
      : parts[1] === 'reviews'
        ? { to: '/inbox', label: 'Inbox' }
        : null;
  const searchParams = new URLSearchParams(loc.search);
  const activeStage = searchParams.get('stage');
  const onActivity = rootSegment === 'activity';

  function handleBack() {
    if (window.history.length > 1) nav(-1);
    else nav(parentRoute?.to ?? '/today');
  }

  return (
    <div className="app-shell">
      <nav className="rail" aria-label="Primary navigation">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">S</span>
          <span className="rail-label">SSOC</span>
        </div>

        <div style={{ position: 'relative' }}>
          <button
            type="button"
            className="workspace-pill"
            style={{ width: '100%' }}
            aria-expanded={wsOpen}
            onClick={() => setWsOpen((v) => !v)}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <span className="initials org" style={{ width: 22, height: 22, fontSize: 10 }}>
                {initials(activeWs?.orgName ?? 'WS')}
              </span>
              {activeWs?.orgName ?? 'Select workspace'}
            </span>
            <ChevronDown size={14} strokeWidth={1.65} aria-hidden="true" />
          </button>
          {wsOpen && (
            <div
              role="menu"
              style={{
                position: 'absolute', left: 0, right: 0, top: '100%', zIndex: 40,
                background: '#fff', border: '1px solid var(--border)', borderRadius: 8, padding: 4,
                boxShadow: '0 8px 24px rgba(22,25,37,0.08)'
              }}
            >
              {me.memberships.map((m) => (
                <button
                  key={m.orgId}
                  type="button"
                  role="menuitem"
                  className="nav-item"
                  style={{ width: '100%', border: 0, background: m.orgId === me.activeOrgId ? 'var(--selected)' : 'transparent', cursor: 'pointer' }}
                  onClick={() => { setWsOpen(false); void onSwitchWorkspace(m.orgId); }}
                >
                  <span>{m.orgName}</span>
                  <span className="row-sub">{m.role}</span>
                </button>
              ))}
              <Link to="/setup" className="nav-item" onClick={() => setWsOpen(false)}>+ New workspace</Link>
            </div>
          )}
        </div>

        <NavLink to="/today" aria-label="Today" title="Today" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
          <span className="nav-left"><Sun size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Today</span></span>
        </NavLink>
        <NavLink to="/inbox" aria-label="Inbox" title="Inbox" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
          <span className="nav-left"><Mail size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Inbox</span></span>
          {pendingCount > 0 && <span className="nav-count">{pendingCount}</span>}
        </NavLink>
        <NavLink to="/pipeline" aria-label="Pipeline" title="Pipeline" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
          <span className="nav-left"><Columns3 size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Pipeline</span></span>
        </NavLink>
        <NavLink to="/work" aria-label="Work" title="Work" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
          <span className="nav-left"><CheckSquare size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Work</span></span>
        </NavLink>
        <NavLink to="/research" aria-label="Research" title="Research" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
          <span className="nav-left"><Search size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Research</span></span>
        </NavLink>
        <NavLink to="/calendar" aria-label="Calendar" title="Calendar" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
          <span className="nav-left"><Calendar size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Calendar</span></span>
        </NavLink>
        <NavLink to="/team" aria-label="Team" title="Team" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
          <span className="nav-left"><Users size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Team</span></span>
        </NavLink>
        <NavLink to="/revenue" aria-label="Revenue" title="Revenue" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
          <span className="nav-left"><Wallet size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Revenue</span></span>
        </NavLink>
        <NavLink to="/reports" aria-label="Reports" title="Reports" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
          <span className="nav-left"><BarChart3 size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Reports</span></span>
        </NavLink>
        <NavLink to="/context" aria-label="Business Context" title="Business Context" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
          <span className="nav-left"><Briefcase size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Context</span></span>
        </NavLink>

        <div className="rail-section">Favorites</div>
        <Link to="/pipeline?stage=engaged" aria-label="Needs a reply" title="Needs a reply" className={`nav-item rail-fav${rootSegment === 'pipeline' && activeStage === 'engaged' ? ' active' : ''}`}>
          <span className="nav-left"><Bookmark size={15} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Needs a reply</span></span>
        </Link>
        <Link to="/pipeline?stage=payment_pending" aria-label="Awaiting payment" title="Awaiting payment" className={`nav-item rail-fav${rootSegment === 'pipeline' && activeStage === 'payment_pending' ? ' active' : ''}`}>
          <span className="nav-left"><Bookmark size={15} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Awaiting payment</span></span>
        </Link>

        <NavLink to="/settings" aria-label="Settings" title="Settings" className={({ isActive }) => `nav-item mobile-settings-link${isActive ? ' active' : ''}`}>
          <span className="nav-left"><Settings size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Settings</span></span>
        </NavLink>

        <div className="rail-footer">
          <NavLink to="/settings" aria-label="Settings" title="Settings" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
            <span className="nav-left"><Settings size={17} strokeWidth={1.65} aria-hidden="true" /><span className="rail-label">Settings</span></span>
          </NavLink>
          <div className="user-row">
            <span className="initials" aria-hidden="true">{initials(me.person.name)}</span>
            <div className="user-meta" style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{me.person.name}</div>
              <div className="row-sub" style={{ textTransform: 'capitalize' }}>{me.role ?? 'member'}</div>
            </div>
            <button type="button" className="btn" style={{ padding: 6, border: 0, background: 'transparent' }} title="Sign out" aria-label="Sign out" onClick={() => void onLogout()}>
              <LogOut size={15} strokeWidth={1.65} />
            </button>
          </div>
        </div>
      </nav>

      <div className="main-col">
        <header className="topbar">
          <div className="breadcrumb">
            {isSubPage && (
              <button
                type="button"
                className="back-link"
                onClick={handleBack}
                aria-label="Go back"
                title="Go back"
                style={{ marginRight: 4 }}
              >
                <ArrowLeft size={14} strokeWidth={1.65} aria-hidden="true" />
                <span>Back</span>
              </button>
            )}
            <Link to="/today">{activeWs?.orgName ?? 'Workspace'}</Link>
            <span aria-hidden="true">/</span>
            {parentRoute ? (
              <>
                <Link to={parentRoute.to}>{parentRoute.label}</Link>
                <span aria-hidden="true">/</span>
              </>
            ) : null}
            <b>{crumbTitle}</b>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button type="button" className="search-btn" onClick={() => setSearchOpen(true)}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Search size={14} strokeWidth={1.65} aria-hidden="true" />
                <span>Search</span>
              </span>
              <kbd>⌘K</kbd>
            </button>
            <button
              type="button"
              className={`btn${onActivity ? ' icon-btn-active' : ''}`}
              style={{ padding: 6, border: 0, minWidth: 34, minHeight: 34 }}
              title={onActivity ? 'Back from Activity' : 'Activity & notifications'}
              aria-label={onActivity ? 'Back from Activity' : 'Activity'}
              aria-pressed={onActivity}
              onClick={() => (onActivity ? handleBack() : nav('/activity'))}
            >
              <Bell size={17} strokeWidth={1.65} />
            </button>
          </div>
        </header>

        <Outlet />
      </div>

      {searchOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Global search"
          onClick={() => setSearchOpen(false)}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(22,25,37,0.28)', zIndex: 50,
            display: 'grid', placeItems: 'start center', paddingTop: '12vh', paddingInline: 16
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: 540, background: '#fff', borderRadius: 10, border: '1px solid var(--border)', overflow: 'hidden' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
              <Search size={16} color="var(--muted)" />
              <input
                autoFocus
                aria-label="Search companies and opportunities"
                placeholder="Search companies, opportunities…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                style={{ border: 0, outline: 'none', flex: 1, fontSize: 14 }}
              />
              <button type="button" className="btn" style={{ padding: '4px 8px', minHeight: 28 }} onClick={() => setSearchOpen(false)}>Esc</button>
            </div>
            <div style={{ maxHeight: 320, overflowY: 'auto', padding: 8 }}>
              {q.trim().length <= 1 ? (
                <div className="row-sub" style={{ padding: 12 }}>Type at least 2 characters to search within {activeWs?.orgName}.</div>
              ) : (
                <>
                  {(searchData?.deals ?? []).map((d) => (
                    <button
                      key={d._id}
                      type="button"
                      className="nav-item"
                      style={{ width: '100%', border: 0, background: 'transparent', cursor: 'pointer' }}
                      onClick={() => { setSearchOpen(false); nav(`/deals/${d._id}`); }}
                    >
                      <span>{d.title}</span>
                      <span className="row-sub">{d.stage}</span>
                    </button>
                  ))}
                  {(searchData?.companies ?? []).map((c) => (
                    <button
                      key={c._id}
                      type="button"
                      className="nav-item"
                      style={{ width: '100%', border: 0, background: 'transparent', cursor: 'pointer' }}
                      onClick={() => { setSearchOpen(false); nav(`/companies/${c._id}`); }}
                    >
                      <span>{c.name}</span>
                      <span className="row-sub">{c.canonicalDomain ?? 'company'}</span>
                    </button>
                  ))}
                  {searchData && searchData.deals.length === 0 && searchData.companies.length === 0 && (
                    <div className="row-sub" style={{ padding: 12 }}>No scoped matches found.</div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
