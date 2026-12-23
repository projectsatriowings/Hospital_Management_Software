// Public "request bin" sites show every message to anyone who has the link. They are handy for a
// developer's own test, but a reset code or a patient's message must never be sent to one.
const PUBLIC_TEST_INBOXES = ['webhook.site', 'requestbin.com', 'requestbin.net', 'hookbin.com', 'requestcatcher.com'];

export function isPublicTestInbox(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return PUBLIC_TEST_INBOXES.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

/** The configured EMAIL_WEBHOOK_URL / SMS_WEBHOOK_URL, or undefined when unset or a public test inbox. */
export function messageWebhookUrl(channel: 'EMAIL' | 'SMS'): string | undefined {
  const url = (channel === 'EMAIL' ? process.env.EMAIL_WEBHOOK_URL : process.env.SMS_WEBHOOK_URL)?.trim();
  return url && !isPublicTestInbox(url) ? url : undefined;
}
