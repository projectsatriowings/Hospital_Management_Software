'use client';

import { useEffect, useState } from 'react';
import { platformServiceApi } from '@/lib/api';

export interface IntegrationChannels {
  whatsapp: boolean;
  sms: boolean;
  email: boolean;
  payment: boolean;
  abha: boolean;
  pacs: boolean;
}

const DEFAULT_CHANNELS: IntegrationChannels = {
  whatsapp: false,
  sms: false,
  email: false,
  payment: false,
  abha: false,
  pacs: false,
};

export function useIntegrationChannels(): IntegrationChannels {
  const [channels, setChannels] = useState<IntegrationChannels>(DEFAULT_CHANNELS);

  useEffect(() => {
    let active = true;
    platformServiceApi
      .getIntegrationChannels()
      .then((res: any) => {
        if (active && res?.data) {
          setChannels({ ...DEFAULT_CHANNELS, ...res.data });
        }
      })
      .catch(() => {
        if (active) setChannels(DEFAULT_CHANNELS);
      });
    return () => {
      active = false;
    };
  }, []);

  return channels;
}
