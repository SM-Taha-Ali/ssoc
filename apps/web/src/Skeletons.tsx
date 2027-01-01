import React from 'react';

function Bar({ w = '100%', h = 14, r = 6, style }: { w?: string | number; h?: number; r?: number; style?: React.CSSProperties }) {
  return <span className="skel" style={{ width: w, height: h, borderRadius: r, ...style }} aria-hidden="true" />;
}

export function AppShellSkeleton() {
  return (
    <div className="app-shell" aria-busy="true" aria-label="Loading workspace">
      <aside className="rail" style={{ padding: 16, gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Bar w={28} h={28} r={8} />
          <Bar w={68} h={16} />
        </div>
        <Bar w="100%" h={36} r={8} />
        <div style={{ display: 'grid', gap: 10, marginTop: 8 }}>
          {Array.from({ length: 6 }).map((_, i) => (
            <Bar key={i} w={i % 2 === 0 ? '82%' : '68%'} h={18} />
          ))}
        </div>
      </aside>
      <div className="main-col">
        <header className="topbar">
          <Bar w={160} h={16} />
          <Bar w={180} h={32} r={8} />
        </header>
        <div className="page">
          <TodaySkeleton />
        </div>
      </div>
    </div>
  );
}

export function TodaySkeleton() {
  return (
    <main className="page" aria-busy="true" aria-label="Loading today">
      <div className="page-header">
        <div style={{ display: 'grid', gap: 8 }}>
          <Bar w={240} h={28} />
          <Bar w={300} h={14} />
        </div>
        <Bar w={140} h={28} r={99} />
      </div>
      <div className="panel panel-pad" style={{ marginBottom: 24, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
        <div style={{ display: 'grid', gap: 10, flex: 1 }}>
          <Bar w="42%" h={20} />
          <Bar w="68%" h={14} />
        </div>
        <Bar w={140} h={36} r={6} />
      </div>
      <div className="today-grid">
        <div style={{ display: 'grid', gap: 12 }}>
          <Bar w={110} h={18} />
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="panel panel-pad" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <Bar w={34} h={34} r={99} />
              <div style={{ display: 'grid', gap: 8, flex: 1 }}>
                <Bar w="48%" h={14} />
                <Bar w="70%" h={12} />
              </div>
              <Bar w={52} h={14} />
            </div>
          ))}
        </div>
        <div style={{ display: 'grid', gap: 16 }}>
          <Bar w={100} h={18} />
          <div className="panel panel-pad" style={{ display: 'grid', gap: 12 }}>
            <Bar w="85%" h={14} />
            <Bar w="65%" h={14} />
            <Bar w="75%" h={14} />
          </div>
          <Bar w={120} h={18} />
          <div className="panel panel-pad" style={{ display: 'grid', gap: 10 }}>
            {Array.from({ length: 3 }).map((_, i) => (
              <Bar key={i} w={i === 1 ? '72%' : '90%'} h={13} />
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}

export function SettingsSkeleton() {
  return (
    <main className="page" aria-busy="true" aria-label="Loading settings">
      <div style={{ display: 'grid', gap: 8, marginBottom: 18 }}>
        <Bar w={220} h={28} />
        <Bar w={310} h={14} />
      </div>
      <div style={{ display: 'flex', gap: 12, marginBottom: 22, overflow: 'hidden' }}>
        {Array.from({ length: 6 }).map((_, i) => (
          <Bar key={i} w={108} h={32} r={6} />
        ))}
      </div>
      <div className="panel panel-pad" style={{ display: 'grid', gap: 16 }}>
        <Bar w="28%" h={18} />
        <div className="stats-row">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="stat-card" style={{ display: 'grid', gap: 10 }}>
              <Bar w="60%" h={12} />
              <Bar w="40%" h={22} />
            </div>
          ))}
        </div>
        <Bar w="100%" h={40} r={6} />
        <Bar w="100%" h={84} r={6} />
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Bar w={132} h={36} r={6} />
        </div>
      </div>
    </main>
  );
}

export function TablePageSkeleton({ rows = 5, cards = 0 }: { rows?: number; cards?: number }) {
  return (
    <main className="page" aria-busy="true" aria-label="Loading page">
      <div className="page-header">
        <div style={{ display: 'grid', gap: 8 }}>
          <Bar w={190} h={28} />
          <Bar w={320} h={14} />
        </div>
        <Bar w={130} h={36} r={6} />
      </div>
      {cards > 0 && (
        <div className="stats-row" style={{ marginBottom: 20 }}>
          {Array.from({ length: cards }).map((_, i) => (
            <div key={i} className="stat-card" style={{ display: 'grid', gap: 10 }}>
              <Bar w="55%" h={12} />
              <Bar w="38%" h={24} />
            </div>
          ))}
        </div>
      )}
      <div className="panel panel-pad" style={{ display: 'grid', gap: 14 }}>
        <Bar w="35%" h={16} />
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: 16, padding: '10px 0', borderTop: '1px solid var(--border)' }}>
            <Bar w="82%" h={14} />
            <Bar w="68%" h={14} />
            <Bar w="55%" h={14} />
            <Bar w="62%" h={20} r={99} />
          </div>
        ))}
      </div>
    </main>
  );
}

export function InboxSkeleton() {
  return (
    <div className="inbox-layout" aria-busy="true" aria-label="Loading inbox">
      <div className="inbox-queue" style={{ padding: 14, display: 'grid', gap: 10, alignContent: 'start' }}>
        <Bar w="50%" h={18} style={{ marginBottom: 6 }} />
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="panel panel-pad" style={{ padding: 12, display: 'grid', gap: 8 }}>
            <Bar w="65%" h={14} />
            <Bar w="85%" h={12} />
          </div>
        ))}
      </div>
      <div style={{ padding: 28, display: 'grid', gap: 18, alignContent: 'start' }}>
        <Bar w="40%" h={24} />
        <Bar w="65%" h={14} />
        <div className="panel panel-pad" style={{ display: 'grid', gap: 12 }}>
          <Bar w="92%" h={14} />
          <Bar w="84%" h={14} />
          <Bar w="78%" h={14} />
          <Bar w="50%" h={14} />
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <Bar w={110} h={36} r={6} />
          <Bar w={90} h={36} r={6} />
        </div>
      </div>
    </div>
  );
}

export function DetailSkeleton() {
  return (
    <main className="page" aria-busy="true" aria-label="Loading details">
      <div style={{ display: 'grid', gap: 10, marginBottom: 20 }}>
        <Bar w={90} h={14} />
        <Bar w={280} h={28} />
        <Bar w={360} h={14} />
      </div>
      <div className="today-grid">
        <div style={{ display: 'grid', gap: 16 }}>
          <div className="panel panel-pad" style={{ display: 'grid', gap: 12 }}>
            <Bar w="32%" h={18} />
            <Bar w="95%" h={14} />
            <Bar w="88%" h={14} />
            <Bar w="74%" h={14} />
          </div>
          <div className="panel panel-pad" style={{ display: 'grid', gap: 12 }}>
            <Bar w="28%" h={18} />
            <Bar w="90%" h={14} />
            <Bar w="65%" h={14} />
          </div>
        </div>
        <div className="panel panel-pad" style={{ display: 'grid', gap: 12 }}>
          <Bar w="45%" h={18} />
          <Bar w="85%" h={14} />
          <Bar w="70%" h={14} />
          <Bar w="90%" h={14} />
        </div>
      </div>
    </main>
  );
}

export function CardsSkeleton({ count = 3 }: { count?: number }) {
  return (
    <main className="page" aria-busy="true" aria-label="Loading">
      <div className="page-header">
        <div style={{ display: 'grid', gap: 8 }}>
          <Bar w={200} h={28} />
          <Bar w={300} h={14} />
        </div>
      </div>
      <div style={{ display: 'grid', gap: 14 }}>
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="panel panel-pad" style={{ display: 'grid', gap: 10 }}>
            <Bar w="38%" h={18} />
            <Bar w="78%" h={13} />
            <Bar w="58%" h={13} />
          </div>
        ))}
      </div>
    </main>
  );
}
