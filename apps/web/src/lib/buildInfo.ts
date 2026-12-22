import { useEffect, useState } from 'react';
import { formatDateTimeIN } from './dateFormat';

export interface WebBuildInfo {
  version: string;
  commit: string;
  buildDate: string;
  displayVersion: string;
  formattedBuildDate: string;
}

const version = process.env.NEXT_PUBLIC_APP_VERSION || '1.0.0';
const commit = process.env.NEXT_PUBLIC_BUILD_COMMIT || 'dev';
const buildDate = process.env.NEXT_PUBLIC_BUILD_DATE || '';

export const BUILD_INFO: WebBuildInfo = {
  version,
  commit,
  buildDate,
  displayVersion: `v${version} (${commit})`,
  formattedBuildDate: buildDate ? formatDateTimeIN(buildDate, '') : '',
};

let liveBuildCache: WebBuildInfo | null = null;
let liveBuildPromise: Promise<WebBuildInfo> | null = null;

async function fetchLiveBuildInfo(): Promise<WebBuildInfo> {
  if (liveBuildCache) return liveBuildCache;
  if (!liveBuildPromise) {
    liveBuildPromise = fetch('/api/v1/version', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json?.success && (json.commit || json.buildHash || json.version)) {
          const v = String(json.version || version);
          const c = String(json.commit || json.buildHash || commit);
          const d = String(json.buildDate || buildDate || '');
          liveBuildCache = {
            version: v,
            commit: c,
            buildDate: d,
            displayVersion: String(json.displayVersion || `v${v} (${c})`),
            formattedBuildDate: d ? formatDateTimeIN(d, '') : '',
          };
          return liveBuildCache;
        }
        return BUILD_INFO;
      })
      .catch(() => BUILD_INFO);
  }
  return liveBuildPromise;
}

export function useLiveBuildInfo(): WebBuildInfo {
  const [info, setInfo] = useState<WebBuildInfo>(() => liveBuildCache || BUILD_INFO);
  useEffect(() => {
    let active = true;
    void fetchLiveBuildInfo().then((next) => {
      if (active) setInfo(next);
    });
    return () => {
      active = false;
    };
  }, []);
  return info;
}
