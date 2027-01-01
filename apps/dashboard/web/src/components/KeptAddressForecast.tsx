import { useRequest, type RequestState } from '@substrat-run/ui/wa';
import { teamApi } from '../lib/api';
import { releasesWords, type KeptAddressForecast } from '../lib/kept-addresses';
import { DEV_MOCK } from '../lib/mock';

/**
 * #5796: which kept addresses archiving these apps would release. `archiving` empty: nothing is asked. A dialog
 * holds its confirm while this is loading, so the names are on the page before a person can confirm.
 */
export function useKeptAddressForecast(teamId: string, archiving: readonly string[]): RequestState<KeptAddressForecast | null> {
  const ids = archiving.join(',');
  return useRequest<KeptAddressForecast | null>(
    async () => (DEV_MOCK || ids === '' ? null : teamApi(teamId).getKeptAddressLimit({ archiving: ids })),
    [teamId, ids],
  ).state;
}

/** The names, above the confirm. A read that failed says so and holds nothing back: the answer names what was released. */
export function KeptAddressNote({ forecast }: { forecast: RequestState<KeptAddressForecast | null> }) {
  if (forecast.state === 'error') {
    return <div>Your team can keep a limited number of addresses. Whether this releases one could not be read; you are told afterwards.</div>;
  }
  const words = forecast.state === 'ok' && forecast.value ? releasesWords(forecast.value) : null;
  if (forecast.state !== 'ok' || !forecast.value || !words) return null;
  return (
    <div>
      {words}
      {forecast.value.releases.map((h) => (
        <div key={h} style={{ fontFamily: 'var(--font-mono)' }}>{h}</div>
      ))}
    </div>
  );
}

/** What deleting the whole team releases at once: its apps are archived one after the other, so the limit holds there too. */
export function useTeamDeleteForecast(teamId: string, open: boolean): RequestState<KeptAddressForecast | null> {
  return useRequest<KeptAddressForecast | null>(async () => {
    if (DEV_MOCK || !open) return null;
    const { entries, nextCursor } = await teamApi(teamId).listApps({ limit: 200 });
    if (nextCursor !== null) throw new Error('more apps than one forecast takes');
    return entries.length === 0 ? null : teamApi(teamId).getKeptAddressLimit({ archiving: entries.map((a) => a.app_scope_id).join(',') });
  }, [teamId, open]).state;
}

/** One line of the team delete dialog. Nothing answers afterwards, so a failed read says what may happen. */
export function TeamDeleteReleases({ forecast }: { forecast: RequestState<KeptAddressForecast | null> }) {
  if (forecast.state === 'error') return <div>→ a limited number of its addresses stay reserved; whether some are released at once could not be read</div>;
  if (forecast.state !== 'ok' || !forecast.value?.releases.length) return null;
  const { limit, releases } = forecast.value;
  return (
    <div>
      → {releases.length} of its addresses {releases.length === 1 ? 'is' : 'are'} released at once, since at most {limit} stay reserved. Another team can then take {releases.length === 1 ? 'it' : 'them'}:
      <div style={{ fontFamily: 'var(--font-mono)', maxHeight: 120, overflowY: 'auto' }}>{releases.map((h) => <div key={h}>{h}</div>)}</div>
    </div>
  );
}
