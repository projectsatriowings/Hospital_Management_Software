'use client';

import { formatDateIN, formatDateTimeIN } from '@/lib/dateFormat';
import React, { useState, useEffect, useCallback } from 'react';
import {
  MessageSquare,
  Star,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Plus,
  RefreshCw,
  Search,
  TrendingUp,
  Smile,
  Meh,
  Frown,
  ShieldAlert,
} from 'lucide-react';
import { crmApi, patientsApi } from '@/lib/api';
import { Select, Skeleton } from '@enterprise-hms/ui';

export default function PatientCrmDashboard() {
  const [activeTab, setActiveTab] = useState<'feed' | 'escalations' | 'analytics'>('feed');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Data states
  const [feedbackList, setFeedbackList] = useState<any[]>([]);
  const [escalations, setEscalations] = useState<any[]>([]);
  const [analytics, setAnalytics] = useState<any | null>(null);
  const [patients, setPatients] = useState<any[]>([]);

  // Search & Filter
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  // Modals
  const [isNewFeedbackOpen, setIsNewFeedbackOpen] = useState(false);
  const [isResolveModalOpen, setIsResolveModalOpen] = useState(false);
  const [selectedFeedback, setSelectedFeedback] = useState<any | null>(null);

  // Forms
  const [feedbackForm, setFeedbackForm] = useState({
    patientId: '',
    rating: 5,
    category: 'NURSING',
    comments: '',
  });

  const [resolveForm, setResolveForm] = useState({
    status: 'RESOLVED',
    resolutionNote: 'Spoke directly with patient family; rectified billing inquiry and addressed care concerns.',
  });

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const [fbRes, escRes, anaRes, patRes] = await Promise.all([
        crmApi.getFeedback(),
        crmApi.getEscalations(),
        crmApi.getAnalytics(),
        patientsApi.getAll({ limit: 50 }).catch(() => ({ data: [] })),
      ]);

      setFeedbackList(fbRes.data || []);
      setEscalations(escRes.data || []);
      setAnalytics(anaRes.data || null);
      setPatients(patRes.data || []);
    } catch (err: any) {
      console.error('Failed to load CRM data:', err);
      setError(err?.response?.data?.error?.message || 'Failed to load Patient Feedback & CRM data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  // Handle submit feedback
  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedbackError(null);
    if (!feedbackForm.patientId) {
      setFeedbackError('Please select a patient before submitting feedback.');
      return;
    }
    try {
      setSubmittingFeedback(true);
      await crmApi.submitFeedback({
        patientId: feedbackForm.patientId,
        rating: Number(feedbackForm.rating),
        category: feedbackForm.category,
        comments: feedbackForm.comments,
      });
      setIsNewFeedbackOpen(false);
      setFeedbackForm({
        patientId: '',
        rating: 5,
        category: 'NURSING',
        comments: '',
      });
      await loadData();
    } catch (err: any) {
      setFeedbackError(err?.message || 'Error recording patient feedback');
    } finally {
      setSubmittingFeedback(false);
    }
  };

  // Handle resolve feedback
  const handleResolveFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFeedback) return;
    try {
      await crmApi.updateFeedbackStatus(selectedFeedback.id, resolveForm);
      setIsResolveModalOpen(false);
      setSelectedFeedback(null);
      loadData();
    } catch (err: any) {
      alert(err?.response?.data?.error?.message || 'Error updating feedback status');
    }
  };

  // Metrics
  const npsScore = analytics?.npsScore ?? 0;
  const averageRating = analytics?.averageRating ?? 0;
  const openComplaints = feedbackList.filter((f) => f.status !== 'RESOLVED' && f.status !== 'CLOSED').length;
  const slaBreaches = escalations.length;

  const filteredFeed = feedbackList.filter((f) => {
    const q = searchQuery.toLowerCase();
    const fullName = `${f.patient?.firstName || ''} ${f.patient?.lastName || ''}`.trim().toLowerCase();
    const matchesQuery =
      f.comments?.toLowerCase().includes(q) ||
      f.category?.toLowerCase().includes(q) ||
      fullName.includes(q) ||
      f.patient?.mrn?.toLowerCase().includes(q);

    if (categoryFilter === 'ALL') return matchesQuery;
    return matchesQuery && f.category === categoryFilter;
  });

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">
            Patient CRM & Experience Desk
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Patient satisfaction feedback, 48-hour complaint SLA escalation tracker, and Net Promoter Score (NPS) analytics.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={loadData}
            disabled={loading}
            className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-text bg-surface border border-border rounded-lg hover:bg-surface-subtle"
          >
            <RefreshCw className={`w-4 h-4 ${loading ?'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            onClick={() => setIsNewFeedbackOpen(true)}
            className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-brand-foreground bg-brand rounded-lg hover:bg-brand-hover shadow-sm"
          >
            <Plus className="w-4 h-4" />
            Log Feedback
          </button>
        </div>
      </div>

      {/* KPI Stats Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 bg-surface border border-border rounded-xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-text-muted uppercase">Net Promoter Score</p>
            {loading ? (
              <Skeleton className="h-8 w-16 mt-1.5" />
            ) : (
              <p className={`text-2xl font-bold mt-1 ${npsScore >= 50 ?'text-stable' : npsScore >= 0 ? 'text-info' : 'text-critical'}`}>
                {npsScore > 0 ? `+${npsScore}` : npsScore}
              </p>
            )}
            <p className="text-xs text-text-muted mt-1">Based on patient promoter %</p>
          </div>
          <div className="p-3 bg-stable-bg text-stable rounded-lg">
            <Smile className="w-6 h-6" />
          </div>
        </div>

        <div className="p-4 bg-surface border border-border rounded-xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-text-muted uppercase">Average Patient Rating</p>
            {loading ? (
              <Skeleton className="h-8 w-24 mt-1.5" />
            ) : (
              <div className="flex items-center gap-1.5 mt-1">
                <span className="text-2xl font-bold text-text">{averageRating.toFixed(1)}</span>
                <div className="flex text-warning">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <Star
                      key={star}
                      className={`w-4 h-4 ${star <= Math.round(averageRating) ?'fill-current' : 'text-text-muted'}`}
                    />
                  ))}
                </div>
              </div>
            )}
            <p className="text-xs text-text-muted mt-1">Out of 5.0 stars</p>
          </div>
          <div className="p-3 bg-warning-bg text-warning rounded-lg">
            <Star className="w-6 h-6 fill-current" />
          </div>
        </div>

        <div className="p-4 bg-surface border border-border rounded-xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-text-muted uppercase">Open Inquiries / Grievances</p>
            {loading ? <Skeleton className="h-8 w-14 mt-1.5" /> : <p className="text-2xl font-bold text-text mt-1">{openComplaints}</p>}
            <p className="text-xs text-text-muted mt-1">Active resolution queue</p>
          </div>
          <div className="p-3 bg-info-bg text-info rounded-lg">
            <MessageSquare className="w-6 h-6" />
          </div>
        </div>

        <div className="p-4 bg-surface border border-border rounded-xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-text-muted uppercase">48h SLA Escalations</p>
            {loading ? <Skeleton className="h-8 w-14 mt-1.5" /> : <p className="text-2xl font-bold text-critical mt-1">{slaBreaches}</p>}
            <p className="text-xs text-critical mt-1">Unresolved &gt; 48 hours</p>
          </div>
          <div className="p-3 bg-critical-bg text-critical rounded-lg">
            <ShieldAlert className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-border bg-surface rounded-t-xl px-4 pt-3">
        <div className="flex space-x-6">
          <button
            onClick={() => setActiveTab('feed')}
            className={`pb-3 text-sm font-semibold border-b-2 flex items-center gap-2 ${ activeTab ==='feed'
                ? 'border-brand text-brand'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <MessageSquare className="w-4 h-4" />
            Feedback Queue ({feedbackList.length})
          </button>
          <button
            onClick={() => setActiveTab('escalations')}
            className={`pb-3 text-sm font-semibold border-b-2 flex items-center gap-2 ${ activeTab ==='escalations'
                ? 'border-brand text-brand'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <ShieldAlert className="w-4 h-4" />
            48h SLA Escalation Watch
            {slaBreaches > 0 && (
              <span className="px-2 py-0.5 text-xs bg-critical-bg text-critical-text rounded-full font-bold">
                {slaBreaches} Breached
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('analytics')}
            className={`pb-3 text-sm font-semibold border-b-2 flex items-center gap-2 ${ activeTab ==='analytics'
                ? 'border-brand text-brand'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
          >
            <TrendingUp className="w-4 h-4" />
            NPS & Sentiment Analytics
          </button>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="p-4 bg-critical-bg border border-critical-border rounded-xl text-critical-text flex items-center justify-between">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-critical" />
            <span className="text-sm font-medium">{error}</span>
          </div>
          <button onClick={loadData} className="px-3 py-1 bg-critical-bg hover:bg-critical-bg text-critical-text rounded text-xs font-semibold">
            Retry
          </button>
        </div>
      )}

      {/* TAB 1: FEEDBACK FEED */}
      {activeTab === 'feed' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row justify-between items-center gap-3 bg-surface p-3 border border-border rounded-xl">
            <div className="relative w-full sm:w-80">
              <Search className="w-4 h-4 text-text-muted absolute left-3 top-3" />
              <input
                type="text"
                placeholder="Search feedback comments, category or patient..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-sm border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-brand"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-text-muted uppercase">Category:</span>
              <Select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="px-3 py-1.5 text-xs border rounded-lg bg-surface"
              >
                <option value="ALL">All Categories</option>
                <option value="NURSING">Nursing Care</option>
                <option value="CLINICAL">Doctor Consultation</option>
                <option value="BILLING">Billing & Cashier</option>
                <option value="FOOD">Dietary & Food Quality</option>
                <option value="CLEANLINESS">Cleanliness & Hygiene</option>
                <option value="FACILITY">Facility & Wait Times</option>
              </Select>
            </div>
          </div>

          <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
                <tr>
                  <th className="px-6 py-4">Patient</th>
                  <th className="px-6 py-4">Rating</th>
                  <th className="px-6 py-4">Category</th>
                  <th className="px-6 py-4">Patient Comments</th>
                  <th className="px-6 py-4">Status</th>
                  <th className="px-6 py-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredFeed.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center text-text-muted">
                      No patient feedback matching current criteria.
                    </td>
                  </tr>
                ) : (
                  filteredFeed.map((item) => (
                    <tr key={item.id} className="hover:bg-surface-subtle/80 align-top">
                      <td className="px-6 py-4">
                        <div className="font-semibold text-text">
                          {item.patient ? `${item.patient.firstName || ''} ${item.patient.lastName || ''}` : 'Anonymous Patient'}
                        </div>
                        {item.patient?.mrn && (
                          <div className="text-xs font-mono text-text-muted">{item.patient.mrn}</div>
                        )}
                        <div className="text-xs text-text-muted mt-1">
                          {formatDateIN(item.createdAt)}
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-1 text-warning font-bold">
                          <span>{item.rating}</span>
                          <Star className="w-4 h-4 fill-current" />
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <span className="px-2.5 py-0.5 rounded text-xs font-medium bg-surface-subtle text-text">
                          {item.category}
                        </span>
                      </td>
                      <td className="px-6 py-4 max-w-sm">
                        <div className="text-text text-xs italic">&quot;{item.comments}&quot;</div>
                        {(item.resolutionNote || item.resolutionNotes) && (
                          <div className="text-xs text-stable-text mt-1.5 bg-stable-bg p-1.5 rounded">
                            <span className="font-semibold">Resolution: </span>
                            {item.resolutionNote || item.resolutionNotes}
                          </div>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${ item.status ==='RESOLVED' || item.status === 'CLOSED'
                            ? 'bg-stable-bg text-stable-text'
                            : item.status === 'REVIEWED' || item.status === 'IN_PROGRESS'
                            ? 'bg-info-bg text-info-text'
                            : 'bg-warning-bg text-warning-text'
                        }`}>
                          {item.status}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right">
                        {item.status !== 'RESOLVED' && item.status !== 'CLOSED' && (
                          <button
                            onClick={() => {
                              setSelectedFeedback(item);
                              setIsResolveModalOpen(true);
                            }}
                            className="px-2.5 py-1 text-xs font-semibold text-brand hover:bg-surface-subtle rounded"
                          >
                            Resolve
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SLA ESCALATIONS */}
      {activeTab === 'escalations' && (
        <div className="space-y-4">
          <div className="p-4 bg-critical-bg border border-critical-border rounded-xl text-critical-text flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-critical mt-0.5" />
            <div>
              <h2 className="text-sm font-bold">Patient Grievance 48-Hour SLA Watchlist</h2>
              <p className="text-xs text-critical-text mt-0.5">
                The complaints listed below were logged more than 48 hours ago and have not been resolved. Clinical ombudsman intervention is required.
              </p>
            </div>
          </div>

          <div className="bg-surface border border-border rounded-xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-text-muted">
              <thead className="bg-surface-subtle border-b border-border text-text-muted uppercase text-xs font-semibold">
                <tr>
                  <th className="px-6 py-4">Patient</th>
                  <th className="px-6 py-4">Logged At</th>
                  <th className="px-6 py-4">Age (Hours)</th>
                  <th className="px-6 py-4">Grievance Summary</th>
                  <th className="px-6 py-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {escalations.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-6 py-12 text-center text-text-muted">
                      Zero SLA breaches! All patient feedback is being addressed within 48 hours.
                    </td>
                  </tr>
                ) : (
                  escalations.map((item) => {
                    const hoursAgo = Math.floor((Date.now() - new Date(item.createdAt).getTime()) / (1000 * 60 * 60));
                    return (
                      <tr key={item.id} className="hover:bg-surface-subtle/80">
                        <td className="px-6 py-4 font-semibold text-text">
                          {item.patient ? `${item.patient.firstName || ''} ${item.patient.lastName || ''}` : 'Anonymous'}
                          <span className="block text-xs font-normal text-text-muted font-mono">
                            {item.patient?.mrn || 'WALK-IN'}
                          </span>
                        </td>
                        <td className="px-6 py-4">{formatDateTimeIN(item.createdAt)}</td>
                        <td className="px-6 py-4 font-mono font-bold text-critical">
                          {hoursAgo}h (Overdue)
                        </td>
                        <td className="px-6 py-4 max-w-sm text-xs text-text">
                          &quot;{item.comments}&quot;
                        </td>
                        <td className="px-6 py-4 text-right">
                          <button
                            onClick={() => {
                              setSelectedFeedback(item);
                              setIsResolveModalOpen(true);
                            }}
                            className="px-3 py-1.5 text-xs font-semibold text-brand-foreground bg-critical hover:bg-critical rounded-lg shadow-sm"
                          >
                            Expedite & Resolve
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: NPS & SENTIMENT ANALYTICS */}
      {activeTab === 'analytics' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Promoters */}
            <div className="p-6 bg-surface border border-border rounded-xl shadow-sm text-center">
              <Smile className="w-10 h-10 text-stable mx-auto mb-2" />
              <div className="text-3xl font-bold text-stable font-mono">
                {analytics?.promoters ?? 0}
              </div>
              <div className="text-sm font-bold text-text mt-1">Promoters (Rating 5)</div>
              <p className="text-xs text-text-muted mt-1">Highly satisfied advocates</p>
            </div>

            {/* Passives */}
            <div className="p-6 bg-surface border border-border rounded-xl shadow-sm text-center">
              <Meh className="w-10 h-10 text-warning mx-auto mb-2" />
              <div className="text-3xl font-bold text-warning font-mono">
                {analytics?.passives ?? 0}
              </div>
              <div className="text-sm font-bold text-text mt-1">Passives (Rating 4)</div>
              <p className="text-xs text-text-muted mt-1">Satisfied but unenthusiastic</p>
            </div>

            {/* Detractors */}
            <div className="p-6 bg-surface border border-border rounded-xl shadow-sm text-center">
              <Frown className="w-10 h-10 text-critical mx-auto mb-2" />
              <div className="text-3xl font-bold text-critical font-mono">
                {analytics?.detractors ?? 0}
              </div>
              <div className="text-sm font-bold text-text mt-1">Detractors (Rating 1-3)</div>
              <p className="text-xs text-text-muted mt-1">Dissatisfied patients requiring outreach</p>
            </div>
          </div>

          {/* Feedback by Category Breakdown */}
          {analytics?.byCategory && (
            <div className="bg-surface border border-border rounded-xl shadow-sm p-6 space-y-4">
              <h2 className="text-sm font-bold text-text">Feedback Volume by Category</h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                {Object.entries(analytics.byCategory).map(([cat, count]: [string, any]) => (
                  <div key={cat} className="p-3 bg-surface-subtle border rounded-lg">
                    <span className="text-xs text-text-muted uppercase font-semibold">{cat.replace(/_/g, ' ')}</span>
                    <p className="text-lg font-bold text-text font-mono mt-1">{count} reviews</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* MODAL 1: RECORD FEEDBACK */}
      {isNewFeedbackOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
          <div className="bg-surface rounded-xl shadow-xl w-full max-w-md p-6 space-y-4">
            <h2 className="text-lg font-bold text-text">Log Patient Experience / Feedback</h2>
            {feedbackError && (
              <div className="p-2.5 rounded-lg bg-critical-bg border border-critical-border text-xs text-critical-text">
                {feedbackError}
              </div>
            )}
            <form onSubmit={handleSubmitFeedback} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-text">Patient *</label>
                <Select
                  value={feedbackForm.patientId}
                  onChange={(e) => setFeedbackForm({ ...feedbackForm, patientId: e.target.value })}
                  required
                  className="w-full px-3 py-1.5 text-sm border rounded-lg"
                >
                  <option value="">-- Select Patient --</option>
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.firstName} {p.lastName} ({p.mrn})
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Overall Rating (1 - 5 Stars)</label>
                <div className="flex gap-2 items-center mt-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      type="button"
                      key={star}
                      onClick={() => setFeedbackForm({ ...feedbackForm, rating: star })}
                      className="p-1 hover:scale-110 transition-transform"
                    >
                      <Star
                        className={`w-7 h-7 ${ star <= feedbackForm.rating ?'text-warning fill-current' : 'text-text-muted'
                        }`}
                      />
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Category</label>
                <Select
                  value={feedbackForm.category}
                  onChange={(e) => setFeedbackForm({ ...feedbackForm, category: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg"
                >
                  <option value="NURSING">Nursing Care</option>
                  <option value="CLINICAL">Doctor Consultation</option>
                  <option value="BILLING">Billing Transparency</option>
                  <option value="FOOD">Dietary & Food Quality</option>
                  <option value="CLEANLINESS">Cleanliness & Facilities</option>
                  <option value="FACILITY">Wait Times & Facilities</option>
                </Select>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Patient Comments</label>
                <textarea
                  required
                  rows={3}
                  placeholder="Detail comments, compliments, or grievances..."
                  value={feedbackForm.comments}
                  onChange={(e) => setFeedbackForm({ ...feedbackForm, comments: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsNewFeedbackOpen(false)}
                  className="px-4 py-2 text-sm text-text-muted hover:bg-surface-subtle rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold text-brand-foreground bg-brand hover:bg-brand-hover rounded-lg shadow"
                >
                  Submit Feedback
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: RESOLVE FEEDBACK */}
      {isResolveModalOpen && selectedFeedback && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
          <div className="bg-surface rounded-xl shadow-xl w-full max-w-md p-6 space-y-4">
            <h2 className="text-lg font-bold text-text">Resolve Patient Feedback / Grievance</h2>
            <div className="p-3 bg-surface-subtle border rounded-lg text-xs space-y-1">
              <span className="font-semibold text-text">Original Comment:</span>
              <p className="text-text-muted italic">&quot;{selectedFeedback.comments}&quot;</p>
            </div>
            <form onSubmit={handleResolveFeedback} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-text">Resolution Status</label>
                <Select
                  value={resolveForm.status}
                  onChange={(e) => setResolveForm({ ...resolveForm, status: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg"
                >
                  <option value="RESOLVED">RESOLVED</option>
                  <option value="REVIEWED">REVIEWED</option>
                  <option value="NEW">NEW</option>
                </Select>
              </div>

              <div>
                <label className="text-xs font-semibold text-text">Action Taken / Resolution Summary</label>
                <textarea
                  required
                  rows={3}
                  value={resolveForm.resolutionNote}
                  onChange={(e) => setResolveForm({ ...resolveForm, resolutionNote: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsResolveModalOpen(false)}
                  className="px-4 py-2 text-sm text-text-muted hover:bg-surface-subtle rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold text-brand-foreground bg-stable hover:bg-stable rounded-lg shadow"
                >
                  Record Resolution
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
