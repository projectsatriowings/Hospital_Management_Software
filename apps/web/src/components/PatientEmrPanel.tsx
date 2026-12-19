'use client';

import React from 'react';
import Link from 'next/link';
import { Badge } from '@enterprise-hms/ui';
import { formatDateIN } from '@/lib/dateFormat';

type View = 'history' | 'reports' | 'treatment';

const fmt = (d?: string | null) => formatDateIN(d);

function Section({ title, children, empty }: { title: string; children: React.ReactNode; empty?: boolean }) {
  return (
    <section className="space-y-2">
      <h4 className="font-semibold text-sm text-text">{title}</h4>
      {empty ? <p className="text-xs text-text-muted p-3 border border-dashed border-border rounded-lg">Nothing recorded yet.</p> : children}
    </section>
  );
}

const HISTORY_LABELS: Record<string, string> = {
  pastMedical: 'Past illnesses & medical conditions',
  pastSurgical: 'Past surgeries',
  medicationHistory: 'Long-term medicines',
  familyHistory: 'Family history',
  socialHistory: 'Lifestyle & social history',
};

/** EMR views on the patient record. `emr` comes from GET /patients/:id/emr. */
export default function PatientEmrPanel({ emr, view, loading, error }: { emr: any; view: View; loading: boolean; error?: string | null }) {
  if (loading) return <p className="text-xs text-text-muted">Loading medical record…</p>;
  if (error) return <p role="alert" className="text-xs text-critical-text">{error}</p>;
  if (!emr) return null;

  if (view === 'history' && !emr.visible?.history) {
    return <p className="text-xs text-text-muted">Medical history and diagnoses are visible to doctors and nurses only.</p>;
  }

  if (view === 'history') {
    const keys = Object.keys(HISTORY_LABELS);
    const hasHistory = keys.some((k) => emr.medicalHistory?.[k]);
    return (
      <div className="space-y-6">
        <Section title="Medical history" empty={!hasHistory}>
          <dl className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {keys.map((k) => (
              <div key={k} className="p-3 rounded-lg border border-border bg-surface-subtle">
                <dt className="text-text-muted">{HISTORY_LABELS[k]}</dt>
                <dd className="text-text mt-1 whitespace-pre-wrap">{emr.medicalHistory?.[k]?.text || 'Not recorded'}</dd>
                {emr.medicalHistory?.[k] && (
                  <dd className="text-[10px] text-text-muted mt-1">Updated {fmt(emr.medicalHistory[k].recordedAt)}</dd>
                )}
              </div>
            ))}
          </dl>
          <p className="text-[11px] text-text-muted">History is taken from the latest consultation where it was recorded.</p>
        </Section>
        <Section title="Diagnoses" empty={!emr.diagnoses?.length}>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-text-muted border-b border-border">
                <tr>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Diagnosis</th>
                  <th className="py-2 pr-3">Code</th>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2">Doctor</th>
                </tr>
              </thead>
              <tbody>
                {emr.diagnoses?.map((d: any) => (
                  <tr key={d.id} className="border-b border-border/60">
                    <td className="py-2 pr-3 whitespace-nowrap">{fmt(d.date)}</td>
                    <td className="py-2 pr-3 text-text">{d.description}</td>
                    <td className="py-2 pr-3 font-mono">{d.code || '—'}</td>
                    <td className="py-2 pr-3">{d.type}</td>
                    <td className="py-2">{d.doctor || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
        <Section title="Presenting complaints" empty={!emr.complaints?.length}>
          <ul className="space-y-1 text-xs">
            {emr.complaints?.map((c: any) => (
              <li key={c.encounterId} className="flex gap-3">
                <span className="text-text-muted w-24 shrink-0">{fmt(c.date)}</span>
                <span className="text-text">{c.chiefComplaint}</span>
              </li>
            ))}
          </ul>
        </Section>
      </div>
    );
  }

  if (view === 'reports') {
    return (
      <div className="space-y-6">
        {emr.visible?.lab && (
          <Section title="Lab reports" empty={!emr.labReports?.length}>
            <div className="space-y-3">
              {emr.labReports?.map((r: any) => (
                <div key={r.id} className="p-3 rounded-lg border border-border">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-text">{r.testName || 'Lab test'}</span>
                    <span className="flex items-center gap-2">
                      <span className="text-text-muted">{fmt(r.date)}</span>
                      <Badge size="sm" variant={r.results?.length ? 'stable' : 'info'}>{r.results?.length ? 'Verified' : r.status}</Badge>
                      <Link href={`/report/${r.sampleId}`} className="text-primary hover:underline" target="_blank">
                        Open report
                      </Link>
                    </span>
                  </div>
                  {r.results?.length > 0 && (
                    <div className="overflow-x-auto mt-2">
                      <table className="w-full text-xs">
                        <tbody>
                          {Array.from(
                            new Map<string, any>(
                              (r.results || []).map((x: any) => [String(x.name || '').trim().toLowerCase(), x])
                            ).values()
                          ).map((x: any, i: number) => (
                            <tr key={i} className="border-t border-border/60">
                              <td className="py-1 pr-3">{x.name}</td>
                              <td className={`py-1 pr-3 font-semibold ${x.flag && x.flag !== 'NORMAL' ? 'text-critical-text' : 'text-text'}`}>
                                {x.value} {x.unit}
                              </td>
                              <td className="py-1 text-text-muted">{x.referenceRange || ''}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Section>
        )}
        {emr.visible?.imaging && (
          <Section title="Scan & imaging reports" empty={!emr.imagingReports?.length}>
            <div className="space-y-3">
              {emr.imagingReports?.map((r: any) => (
                <div key={r.id} className="p-3 rounded-lg border border-border text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-text">
                      {r.testName || r.modality} {r.bodyPart ? `· ${r.bodyPart}` : ''}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="text-text-muted">{fmt(r.date)}</span>
                      <Badge size="sm" variant={r.impression ? 'stable' : 'info'}>{r.status}</Badge>
                    </span>
                  </div>
                  {r.impression && (
                    <p className="text-text">
                      <span className="text-text-muted">Impression: </span>
                      {r.impression}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </Section>
        )}
        {!emr.visible?.lab && !emr.visible?.imaging && (
          <p className="text-xs text-text-muted">No lab or scan reports you can view here.</p>
        )}
      </div>
    );
  }

  if (!emr.visible?.followUps) {
    return <p className="text-xs text-text-muted">Treatment history is visible to doctors and nurses only.</p>;
  }

  return (
    <div className="space-y-6">
      <Section title="Follow-ups & reviews" empty={!emr.followUps?.length}>
        <ul className="space-y-2 text-xs">
          {emr.followUps?.map((f: any) => (
            <li key={f.id} className="p-3 rounded-lg border border-border flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-semibold text-text">{fmt(f.date)} {f.doctor ? `· ${f.doctor}` : ''}</p>
                {f.reason && <p className="text-text">{f.reason}</p>}
                {f.instructions && <p className="text-text-muted">{f.instructions}</p>}
              </div>
              <Badge size="sm" variant={f.status === 'COMPLETED' ? 'stable' : new Date(f.date) < new Date() ? 'warning' : 'info'}>
                {f.status}
              </Badge>
            </li>
          ))}
        </ul>
      </Section>
      {emr.visible?.procedures && (
        <Section title="Treatments & procedures" empty={!emr.procedures?.length}>
          <ul className="space-y-1 text-xs">
            {emr.procedures?.map((p: any) => (
              <li key={p.id} className="flex flex-wrap gap-3">
                <span className="text-text-muted w-24 shrink-0">{fmt(p.date)}</span>
                <span className="text-text font-medium">{p.name}</span>
                <Badge size="sm" variant="info">{p.kind === 'SURGERY' ? 'Surgery' : 'Procedure'}</Badge>
                <span className="text-text-muted">{p.status}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {emr.visible?.pharmacy && (
        <Section title="Medicines dispensed" empty={!emr.medicinesDispensed?.length}>
          <ul className="space-y-1 text-xs">
            {emr.medicinesDispensed?.map((d: any) => (
              <li key={d.id} className="flex gap-3">
                <span className="text-text-muted w-24 shrink-0">{fmt(d.date)}</span>
                <span className="text-text">{d.items.map((i: any) => `${i.name} × ${i.quantity}`).join(', ') || '—'}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {emr.visible?.discharge && (
        <Section title="Discharge summaries" empty={!emr.dischargeSummaries?.length}>
          <div className="space-y-3">
            {emr.dischargeSummaries?.map((d: any) => (
              <div key={d.id} className="p-3 rounded-lg border border-border text-xs space-y-1">
                <p className="font-semibold text-text">
                  {d.admissionNumber} · {fmt(d.admittedOn)} to {fmt(d.dischargedOn)}
                </p>
                <p><span className="text-text-muted">Final diagnosis: </span>{d.finalDiagnosis}</p>
                <p><span className="text-text-muted">Condition at discharge: </span>{d.dischargeCondition}</p>
                {d.medications && <p><span className="text-text-muted">Medicines: </span>{d.medications}</p>}
                {d.followUpPlan && <p><span className="text-text-muted">Follow-up: </span>{d.followUpPlan}</p>}
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}
