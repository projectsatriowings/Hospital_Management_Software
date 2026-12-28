'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Check, Moon, Pencil, Plus, Search, Sun, Sunrise, Sunset, Trash2 } from 'lucide-react';
import { Badge, Input, Select } from '@enterprise-hms/ui';
import { findAllergyConflicts } from '@enterprise-hms/types';
import { opdApi } from '@/lib/api';
import {
  RX_FORMS,
  RX_ROUTE_LABELS,
  RX_SCHEDULES,
  RX_SLOTS,
  changeLine,
  countedQuantity,
  formDefaults,
  missingFields,
  newLine,
  quantityUnit,
  sentence,
  totalAmount,
  type PharmacyMedicine,
  type RxForm,
  type RxLine,
  type RxSchedule,
  type RxTiming,
} from '@/lib/rxPad';

const LINK =
  'text-xs font-semibold text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded';
const SLOT_ICONS = [Sunrise, Sun, Sunset, Moon];
const LENGTHS = ['3', '5', '7', '10', '15', '30'];
const TIMINGS: Array<{ value: RxTiming; label: string }> = [
  { value: 'BEFORE_FOOD', label: 'Before food' },
  { value: 'AFTER_FOOD', label: 'After food' },
  { value: 'WITH_FOOD', label: 'With food' },
];

function Chip({
  on,
  className = '',
  ...props
}: { on: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-pressed={on}
      className={`min-h-9 px-3 rounded-lg border text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50 disabled:cursor-not-allowed ${
        on ? 'bg-brand text-brand-foreground border-brand' : 'bg-surface text-text border-border hover:bg-surface-subtle'
      } ${className}`}
      {...props}
    />
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="grid gap-1.5 sm:grid-cols-[6.5rem_1fr] sm:items-start">
      <span className="text-xs font-semibold text-text-muted sm:pt-2.5">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5 min-h-9">{children}</div>
    </div>
  );
}

function StockBadge({ stock }: { stock: number }) {
  return stock > 0 ? (
    <Badge variant="stable" size="sm">{`${stock} in stock`}</Badge>
  ) : (
    <Badge variant="warning" size="sm">Out of stock</Badge>
  );
}

function MedicineSearch({
  disabled,
  added,
  onAdd,
}: {
  disabled: boolean;
  added: string[];
  onAdd: (line: RxLine) => void;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // The reply is kept with the words it answers, so an old list is never shown for new words
  const [reply, setReply] = useState<{ query: string; medicines: PharmacyMedicine[]; failed: boolean } | null>(null);
  const text = query.trim();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        opdApi
          .searchMedicines(text, controller.signal)
          .then((res: any) => setReply({ query: text, medicines: res?.data || [], failed: false }))
          .catch(() => {
            if (!controller.signal.aborted) setReply({ query: text, medicines: [], failed: true });
          });
      },
      text ? 250 : 0
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, text]);

  const ready = reply?.query === text;
  const medicines = ready ? reply.medicines : [];
  const canAddTyped = text.length >= 2 && !medicines.some((m) => m.name.toLowerCase() === text.toLowerCase());
  const optionCount = medicines.length + (canAddTyped ? 1 : 0);

  const choose = (index: number) => {
    const medicine = medicines[index];
    if (medicine) onAdd(newLine(medicine.name, medicine));
    else if (canAddTyped) onAdd(newLine(text));
    else return;
    setQuery('');
    setActive(0);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (optionCount) setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : optionCount - 1)) % optionCount);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // Wait for the list: Enter must not add typed words when the pharmacy has that medicine
      if (open && ready) choose(active);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  const optionClass = (index: number) =>
    `w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left cursor-pointer ${
      index === active ? 'bg-surface-subtle' : ''
    }`;

  return (
    <div className="relative">
      <Input
        ref={inputRef}
        role="combobox"
        aria-label="Search medicine"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && optionCount ? `${listId}-${active}` : undefined}
        autoComplete="off"
        disabled={disabled}
        placeholder="Search medicine by name, e.g. Paracetamol"
        leftAdornment={<Search className="w-4 h-4" />}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label="Medicines"
          // Keeps the focus in the search box, so a click on a row is not lost to the blur
          onMouseDown={(e) => e.preventDefault()}
          className="absolute z-30 mt-1 w-full max-h-80 overflow-y-auto rounded-xl border border-border bg-surface shadow-lg divide-y divide-border"
        >
          {!ready && <p className="px-3 py-3 text-xs text-text-muted">Searching...</p>}
          {ready && reply.failed && (
            <p className="px-3 py-3 text-xs text-critical-text">The pharmacy list could not be loaded. You can still type the name.</p>
          )}
          {ready && !reply.failed && medicines.length === 0 && (
            <p className="px-3 py-3 text-xs text-text-muted">
              {text ? `No medicine named "${text}" in the pharmacy.` : 'The pharmacy has no medicines yet. Type a name.'}
            </p>
          )}
          {medicines.map((m, i) => (
            <div
              key={m.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(i)}
              className={optionClass(i)}
            >
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-text">{m.name}</span>
                {m.genericName && !m.name.toLowerCase().includes(m.genericName.toLowerCase()) && (
                  <span className="block text-xs text-text-muted">{m.genericName}</span>
                )}
              </span>
              <span className="flex items-center gap-2 shrink-0">
                {added.includes(m.name.toLowerCase()) && <span className="text-xs text-text-muted">Added</span>}
                <StockBadge stock={m.stock} />
              </span>
            </div>
          ))}
          {ready && canAddTyped && (
            <div
              id={`${listId}-${medicines.length}`}
              role="option"
              aria-selected={active === medicines.length}
              onMouseEnter={() => setActive(medicines.length)}
              onClick={() => choose(medicines.length)}
              className={optionClass(medicines.length)}
            >
              <span className="flex items-center gap-2 text-sm text-text">
                <Plus className="w-4 h-4 shrink-0" />
                <span>
                  Add <strong>{text}</strong>
                </span>
              </span>
              <span className="text-xs text-text-muted shrink-0">Not in our pharmacy</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MedicineCard({
  line,
  number,
  allergies,
  disabled,
  onChange,
  onRemove,
  open,
  onOpen,
}: {
  line: RxLine;
  number: number;
  open: boolean;
  onOpen: (open: boolean) => void;
  allergies: any[];
  disabled: boolean;
  onChange: (change: Partial<RxLine>) => void;
  onRemove: () => void;
}) {
  const rule = RX_FORMS[line.form];
  const missing = missingFields(line);
  const allergy = findAllergyConflicts([line.name, line.genericName || ''].filter(Boolean), allergies)[0];
  const counted = countedQuantity(line);
  const total = totalAmount(line);
  const packs = quantityUnit(line);
  const asked = line.quantity ? Number(line.quantity) : counted;
  const unitWord = asked && asked > 1 && packs !== 'ml' && packs !== 'mg' ? `${packs}s` : packs;
  const daily = line.schedule === 'DAILY';
  const label = line.name || `Medicine ${number}`;

  if (!open) {
    return (
      <div
        className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 ${
          allergy ? 'border-critical-border bg-critical-bg/20' : 'border-border bg-surface'
        }`}
      >
        <button
          type="button"
          disabled={disabled}
          aria-label={`Change ${label}`}
          onClick={() => onOpen(true)}
          className="group min-w-0 flex-1 flex items-center gap-2 text-left rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-text break-words">
              {number}. {line.name}
            </span>
            {allergy && (
              <span className="block text-xs font-semibold text-critical-text">Patient is allergic to {allergy.allergen}</span>
            )}
            <span className={`block text-xs ${missing.length ? 'text-warning-text' : 'text-text-muted'}`}>
              {missing.length ? `Still to fill: ${missing.join(', ')}` : sentence(line)}
            </span>
          </span>
          <Pencil className="w-4 h-4 shrink-0 text-text-muted group-hover:text-text" aria-hidden="true" />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onRemove}
          aria-label={`Remove ${label}`}
          className="p-2 rounded-lg text-text-muted hover:text-critical hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <fieldset
      disabled={disabled}
      className={`min-w-0 rounded-xl border p-4 space-y-3.5 ${
        allergy ? 'border-critical-border bg-critical-bg/20' : 'border-border bg-surface'
      }`}
    >
      <legend className="sr-only">{label}</legend>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-text break-words">
            {number}. {line.name}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
            {line.genericName && !line.name.toLowerCase().includes(line.genericName.toLowerCase()) && (
              <span>{line.genericName}</span>
            )}
            {line.fromPharmacy ? (
              <StockBadge stock={line.stock} />
            ) : (
              <Badge variant="neutral" size="sm">Not in our pharmacy</Badge>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${label}`}
          className="p-2 -m-1 rounded-lg text-text-muted hover:text-critical hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      {allergy && (
        <p role="alert" className="flex items-start gap-1.5 text-xs font-semibold text-critical-text">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          Patient is allergic to {allergy.allergen}
        </p>
      )}

      {line.askType && (
        <Row label="What is it?">
          {(Object.keys(RX_FORMS) as RxForm[]).map((form) => (
            <Chip key={form} on={false} onClick={() => onChange(formDefaults(form))}>
              {RX_FORMS[form].label}
            </Chip>
          ))}
        </Row>
      )}

      {!line.askType && (
        <>
          {(!line.fromPharmacy || line.form === 'OTHER') && (
            <div className="grid grid-cols-2 gap-3">
              <Select
                label="Type"
                value={line.form}
                onChange={(e) =>
                  onChange({ ...formDefaults(e.target.value as RxForm), varied: false, amounts: ['', '', '', ''], quantity: '' })
                }
                options={Object.entries(RX_FORMS).map(([value, r]) => ({ value, label: r.label }))}
              />
              {!line.fromPharmacy && (
                <Input
                  label="Strength"
                  placeholder="e.g. 500mg"
                  value={line.strength}
                  onChange={(e) => onChange({ strength: e.target.value })}
                />
              )}
            </div>
          )}

          {line.form !== 'CREAM' && !(line.varied && daily) && (
            <Row label={line.form === 'OTHER' ? 'How much' : 'Each time'}>
              {rule.quick.map((amount) => (
                <Chip key={amount} on={line.amount === amount} onClick={() => onChange({ amount })}>
                  {amount}
                </Chip>
              ))}
              <div className={line.form === 'OTHER' ? 'w-full sm:w-56' : 'w-20'}>
                <Input
                  aria-label={`Amount each time, ${label}`}
                  inputMode={line.form === 'OTHER' ? 'text' : 'decimal'}
                  placeholder={line.form === 'OTHER' ? 'e.g. 1 patch' : 'Amount'}
                  value={line.amount}
                  onChange={(e) => onChange({ amount: e.target.value })}
                />
              </div>
              {rule.units.length > 1 ? (
                <div className="w-28">
                  <Select
                    aria-label={`Unit, ${label}`}
                    value={line.unit}
                    onChange={(e) => onChange({ unit: e.target.value, quantity: '' })}
                    options={rule.units.map((u) => ({ value: u, label: u }))}
                  />
                </div>
              ) : (
                <span className="text-xs text-text">{rule.units[0]}</span>
              )}
            </Row>
          )}

          <Row label="When">
            {daily && (
              <div className="w-full grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {RX_SLOTS.map((slot, i) => {
                  const Icon = SLOT_ICONS[i];
                  return (
                    <div key={slot} className="space-y-1.5">
                      <Chip
                        on={line.slots[i]}
                        className="w-full py-2 flex items-center justify-center gap-1.5"
                        onClick={() => onChange({ slots: line.slots.map((on, j) => (j === i ? !on : on)) })}
                      >
                        <Icon className="w-4 h-4" aria-hidden="true" />
                        {slot}
                      </Chip>
                      {line.varied && line.slots[i] && (
                        <Input
                          aria-label={`${slot} amount in ${line.unit}, ${label}`}
                          inputMode="decimal"
                          placeholder={line.unit}
                          value={line.amounts[i]}
                          onChange={(e) =>
                            onChange({ amounts: line.amounts.map((a, j) => (j === i ? e.target.value : a)) })
                          }
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <div className="w-full sm:w-56">
              <Select
                aria-label={`How often, ${label}`}
                value={line.schedule}
                onChange={(e) => onChange({ schedule: e.target.value as RxSchedule })}
                options={RX_SCHEDULES.map((s) => ({ value: s.value, label: s.label }))}
              />
            </div>
            {daily && line.unit !== '' && (
              <button
                type="button"
                className={LINK}
                onClick={() =>
                  onChange(line.varied ? { varied: false } : { varied: true, amounts: line.slots.map(() => line.amount) })
                }
              >
                {line.varied ? 'Same amount each time' : 'Different amount at each time'}
              </button>
            )}
          </Row>

          {rule.routes.length > 1 && (
            <Row label="Given in">
              {rule.routes.map((route) => (
                <Chip key={route} on={line.route === route} onClick={() => onChange({ route, timing: '' })}>
                  {RX_ROUTE_LABELS[route]}
                </Chip>
              ))}
            </Row>
          )}

          {(line.route === 'ORAL' || line.form === 'TABLET') && (
            <Row label="Food">
              {TIMINGS.map((t) => (
                <Chip
                  key={t.value}
                  on={line.timing === t.value}
                  onClick={() => onChange({ timing: line.timing === t.value ? '' : t.value, route: 'ORAL' })}
                >
                  {t.label}
                </Chip>
              ))}
              {line.form === 'TABLET' && (
                <Chip
                  on={line.route === 'SUBLINGUAL'}
                  onClick={() => onChange({ timing: '', route: line.route === 'SUBLINGUAL' ? 'ORAL' : 'SUBLINGUAL' })}
                >
                  {RX_ROUTE_LABELS.SUBLINGUAL}
                </Chip>
              )}
            </Row>
          )}

          {line.schedule !== 'STAT' && (
            <Row label="How long">
              {LENGTHS.map((n) => (
                <Chip
                  key={n}
                  on={line.length === n && line.lengthUnit === 'days'}
                  aria-label={`${n} days`}
                  onClick={() => onChange({ length: n, lengthUnit: 'days' })}
                >
                  {n}
                </Chip>
              ))}
              <div className="w-20">
                <Input
                  aria-label={`How long, ${label}`}
                  inputMode="numeric"
                  placeholder="No."
                  value={line.length}
                  onChange={(e) => onChange({ length: e.target.value.replace(/\D/g, '').slice(0, 3) })}
                />
              </div>
              <div className="w-28">
                <Select
                  aria-label={`Days, weeks or months, ${label}`}
                  value={line.lengthUnit}
                  onChange={(e) => onChange({ lengthUnit: e.target.value as RxLine['lengthUnit'] })}
                  options={[
                    { value: 'days', label: 'days' },
                    { value: 'weeks', label: 'weeks' },
                    { value: 'months', label: 'months' },
                  ]}
                />
              </div>
            </Row>
          )}

          <Row label="Pharmacy gives">
            {counted && !line.quantity ? (
              <>
                <strong className="text-sm text-text">
                  {counted} {unitWord}
                </strong>
                <button type="button" className={LINK} onClick={() => onChange({ quantity: String(counted) })}>
                  Change
                </button>
              </>
            ) : (
              <>
                <div className="w-20">
                  <Input
                    aria-label={`Quantity, ${label}`}
                    inputMode="numeric"
                    placeholder="No."
                    value={line.quantity}
                    onChange={(e) => onChange({ quantity: e.target.value.replace(/\D/g, '').slice(0, 4) })}
                  />
                </div>
                <span className="text-xs text-text">{unitWord}</span>
              </>
            )}
            {line.form === 'SYRUP' && total && <span className="text-xs text-text-muted">({total} ml needed in total)</span>}
            {line.fromPharmacy && line.stock > 0 && asked && asked > line.stock && (
              <span className="text-xs font-semibold text-warning-text">Only {line.stock} in stock</span>
            )}
          </Row>

          <Input
            aria-label={`Note for the patient, ${label}`}
            placeholder="Note for the patient (optional), e.g. Shake well before use"
            value={line.note}
            onChange={(e) => onChange({ note: e.target.value })}
          />

        </>
      )}

      {missing.length > 0 ? (
        <p className="text-xs text-warning-text">Still to fill: {missing.join(', ')}</p>
      ) : (
        <div className="flex items-center justify-between gap-3 rounded-lg bg-stable-bg px-3 py-2">
          <p className="flex items-start gap-1.5 text-xs font-semibold text-stable-text">
            <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
            {sentence(line)}
          </p>
          <Chip on onClick={() => onOpen(false)}>
            Done
          </Chip>
        </div>
      )}
    </fieldset>
  );
}

/** Search the pharmacy, pick a medicine, tap the dose. */
export default function PrescriptionPad({
  lines,
  onChange,
  allergies,
  disabled,
}: {
  lines: RxLine[];
  onChange: React.Dispatch<React.SetStateAction<RxLine[]>>;
  allergies: any[];
  disabled: boolean;
}) {
  // One card is open at a time, so a long prescription still fits on the screen
  const [openKey, setOpenKey] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <MedicineSearch
        disabled={disabled}
        added={lines.map((l) => l.name.toLowerCase())}
        onAdd={(line) => {
          onChange((prev) => [...prev, line]);
          setOpenKey(line.key);
        }}
      />
      {lines.length === 0 && (
        <p className="py-6 text-center text-xs text-text-muted border border-dashed border-border rounded-xl">
          Search above and pick a medicine to start the prescription.
        </p>
      )}
      {lines.map((line, i) => (
        <MedicineCard
          key={line.key}
          line={line}
          number={i + 1}
          allergies={allergies}
          disabled={disabled}
          open={openKey === line.key && !disabled}
          onOpen={(open) => setOpenKey(open ? line.key : null)}
          onChange={(change) => onChange((prev) => prev.map((l) => (l.key === line.key ? changeLine(l, change) : l)))}
          onRemove={() => onChange((prev) => prev.filter((l) => l.key !== line.key))}
        />
      ))}
    </div>
  );
}
