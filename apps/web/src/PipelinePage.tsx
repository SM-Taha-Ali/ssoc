import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, formatMoney, initials, stageColor, stageLabel, uuid } from './api';
import { TablePageSkeleton } from './Skeletons';

interface DealRow {
  _id: string;
  title: string;
  companyName: string;
  companyDomain?: string;
  stage: string;
  nextActionText?: string;
  estimatedAmount?: { minor: number; currency: string };
  ownerName: string;
  dueAt?: string;
}

export function PipelinePage() {
  const [params, setParams] = useSearchParams();
  const stageFilter = params.get('stage') ?? '';
  const scopeFilter = params.get('scope') ?? 'all';
  const qc = useQueryClient();
  const [showNew, setShowNew] = useState(false);
  const [company, setCompany] = useState('');
  const [domain, setDomain] = useState('');
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('https://buyer.example.invalid/rfp/manual');
  const [err, setErr] = useState('');

  const { data, isLoading, error } = useQuery({
    queryKey: ['pipeline', stageFilter, scopeFilter],
    queryFn: () => {
      const sp = new URLSearchParams();
      if (stageFilter) sp.set('stage', stageFilter);
      if (scopeFilter === 'mine') sp.set('scope', 'mine');
      return apiFetch<{ items: DealRow[] }>(`/v2/pipeline?${sp.toString()}`);
    }
  });

  async function createDeal(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    try {
      const res = await apiFetch<{ campaigns: Array<{ id: string }> }>('/v2/research');
      const campaign = res.campaigns[0]?.id ?? 'cmp_default';
      await apiFetch('/v2/tools/ssoc_capture', {
        method: 'POST',
        json: {
          campaign,
          company,
          domain: domain || undefined,
          source,
          sourceKey: `manual_${Date.now()}`,
          title,
          buyerType: 'buyer',
          observed: new Date().toISOString(),
          requestKey: uuid(),
          expectedVersion: 0
        }
      });
      setShowNew(false);
      setCompany(''); setDomain(''); setTitle('');
      await qc.invalidateQueries({ queryKey: ['pipeline'] });
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : 'Failed to capture opportunity');
    }
  }

  const items = data?.items ?? [];

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Pipeline</h1>
          <div className="row-sub tabular">{items.length} opportunit{items.length === 1 ? 'y' : 'ies'}</div>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setShowNew((v) => !v)}>+ Opportunity</button>
      </div>

      {showNew && (
        <form onSubmit={createDeal} className="panel panel-pad" style={{ marginBottom: 20 }}>
          <h2>Capture new opportunity</h2>
          {err && <div className="alert bad">{err}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
            <div className="field"><label htmlFor="nc">Company</label><input id="nc" required value={company} onChange={(e) => setCompany(e.target.value)} /></div>
            <div className="field"><label htmlFor="nd">Domain</label><input id="nd" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="buyer.com" /></div>
            <div className="field"><label htmlFor="nt">Opportunity title</label><input id="nt" required value={title} onChange={(e) => setTitle(e.target.value)} /></div>
            <div className="field"><label htmlFor="ns">HTTPS Source URL</label><input id="ns" required type="url" value={source} onChange={(e) => setSource(e.target.value)} /></div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="btn btn-primary">Capture</button>
            <button type="button" className="btn" onClick={() => setShowNew(false)}>Cancel</button>
          </div>
        </form>
      )}

      <div className="tabs" role="tablist">
        <button type="button" className={`tab${scopeFilter === 'all' && !stageFilter ? ' active' : ''}`} onClick={() => setParams({})}>All deals</button>
        <button type="button" className={`tab${scopeFilter === 'mine' ? ' active' : ''}`} onClick={() => setParams({ scope: 'mine' })}>My deals</button>
        <button type="button" className={`tab${stageFilter === 'engaged' ? ' active' : ''}`} onClick={() => setParams({ stage: 'engaged' })}>Engaged</button>
        <button type="button" className={`tab${stageFilter === 'payment_pending' ? ' active' : ''}`} onClick={() => setParams({ stage: 'payment_pending' })}>Payment pending</button>
      </div>

      {isLoading ? (
        <TablePageSkeleton rows={6} />
      ) : error ? (
        <div className="alert bad">{error instanceof Error ? error.message : 'Error loading pipeline'}</div>
      ) : items.length === 0 ? (
        <div className="panel panel-pad"><p className="row-sub" style={{ margin: 0 }}>No opportunities match this filter.</p></div>
      ) : (
        <div className="panel table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Stage</th>
                <th>Next action</th>
                <th>Value</th>
                <th>Owner</th>
                <th>Due</th>
              </tr>
            </thead>
            <tbody>
              {items.map((d) => (
                <tr key={d._id}>
                  <td>
                    <Link to={`/deals/${d._id}`} style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'inherit', textDecoration: 'none' }}>
                      <span className="initials org" aria-hidden="true">{initials(d.companyName)}</span>
                      <div>
                        <div className="row-title">{d.companyName}</div>
                        <div className="row-sub">{d.title}</div>
                      </div>
                    </Link>
                  </td>
                  <td>
                    <span className="badge">
                      <span className={`dot ${stageColor(d.stage)}`} aria-hidden="true" />
                      {stageLabel(d.stage)}
                    </span>
                  </td>
                  <td>{d.nextActionText ?? '—'}</td>
                  <td className="tabular">{formatMoney(d.estimatedAmount)}</td>
                  <td>{d.ownerName}</td>
                  <td className="tabular row-sub">{d.dueAt ? new Date(d.dueAt).toLocaleDateString() : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
