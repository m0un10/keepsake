import type { Config } from '../core/config.ts';
import type { Logger } from '../core/log.ts';

/** Alerts go to Slack when a webhook is configured, and always to the log. */
export async function notify(config: Config, text: string, log: Logger): Promise<void> {
  log.warn(text);
  if (!config.slackWebhook) return;
  try {
    const res = await fetch(config.slackWebhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!res.ok) log.warn(`Slack webhook answered ${res.status}`);
  } catch (err) {
    log.warn(`Slack webhook failed: ${(err as Error).message}`);
  }
}
