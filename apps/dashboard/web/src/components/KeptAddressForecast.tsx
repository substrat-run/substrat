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
