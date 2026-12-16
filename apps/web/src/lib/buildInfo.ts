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
