'use client';

import React, { useEffect, useState } from 'react';
import { Input, Select } from '@enterprise-hms/ui';

export interface PostalLocalityOption {
  name: string;
  block: string;
  district: string;
  state: string;
  country: string;
  pincode: string;
}

export function usePinCodeLocalities(pinCode: string) {
  const [localities, setLocalities] = useState<PostalLocalityOption[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const pin = (pinCode || '').trim();
    if (!/^[1-9][0-9]{5}$/.test(pin)) {
      setLocalities([]);
      setStatus(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setStatus('Looking up PIN code...');
    fetch(`https://api.postalpincode.in/pincode/${pin}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((json) => {
        const entry = Array.isArray(json) ? json[0] : null;
        if (entry?.Status === 'Success' && Array.isArray(entry.PostOffice) && entry.PostOffice.length > 0) {
          const seen = new Set<string>();
          const parsed: PostalLocalityOption[] = [];
          for (const po of entry.PostOffice) {
            const name = String(po.Name || '').trim();
            const block = String(po.Block || po.Taluk || '').trim();
            const district = String(po.District || '').trim();
            const state = String(po.State || '').trim();
            const country = String(po.Country || 'India').trim();
            const key = `${name}|${block}|${district}`.toLowerCase();
            if (!name || seen.has(key)) continue;
            seen.add(key);
            parsed.push({ name, block, district, state, country, pincode: pin });
          }
          setLocalities(parsed);
          setStatus(
            parsed.length === 1
              ? `1 locality found for PIN ${pin} — select below or enter manually.`
              : `${parsed.length} localities found for PIN ${pin} — please select your area or enter manually.`
          );
        } else {
          setLocalities([]);
          setStatus('PIN code not found in directory — enter locality, city, and state manually.');
        }
      })
      .catch((err) => {
        if (err?.name !== 'AbortError') {
          setLocalities([]);
          setStatus('Unable to look up PIN code — enter locality, city, and state manually.');
        }
      })
      .finally(() => setLoading(false));

    return () => controller.abort();
  }, [pinCode]);

  return { localities, status, loading };
}

export function PinLocalitySelector({
  pinCode,
  locality,
  onLocalityChange,
  onSelectLocality,
  label = 'Area / Village / Locality',
  placeholder = 'Enter area / village / post office',
  uppercase = false,
}: {
  pinCode: string;
  locality: string;
  onLocalityChange: (val: string) => void;
  onSelectLocality: (opt: PostalLocalityOption) => void;
  label?: string;
  placeholder?: string;
  uppercase?: boolean;
}) {
  const { localities, status } = usePinCodeLocalities(pinCode);
  const [selectedKey, setSelectedKey] = useState('');

  useEffect(() => {
    setSelectedKey('');
  }, [pinCode]);

  const formatVal = (v: string) => (uppercase ? v.toUpperCase() : v);

  return (
    <div className="space-y-2">
      {localities.length > 0 && (
        <Select
          label={`Select Locality for PIN ${pinCode}`}
          value={selectedKey}
          onChange={(e) => {
            const idx = Number(e.target.value);
            setSelectedKey(e.target.value);
            const chosen = localities[idx];
            if (chosen) {
              onSelectLocality({
                ...chosen,
                name: formatVal(chosen.name),
                block: formatVal(chosen.block),
                district: formatVal(chosen.district),
                state: formatVal(chosen.state),
                country: formatVal(chosen.country),
              });
            }
          }}
          options={[
            { value: '', label: `-- Choose from ${localities.length} matching localities --` },
            ...localities.map((loc, idx) => ({
              value: String(idx),
              label: [loc.name, loc.block && loc.block !== loc.district ? loc.block : '', loc.district]
                .filter(Boolean)
                .join(' · '),
            })),
          ]}
        />
      )}
      <Input
        label={label}
        value={locality}
        onChange={(e) => onLocalityChange(formatVal(e.target.value))}
        placeholder={placeholder}
      />
      {status && <p className="text-[11px] text-text-muted">{status}</p>}
    </div>
  );
}
