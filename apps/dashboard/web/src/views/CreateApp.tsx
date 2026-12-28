import { useEffect, useRef, useState } from 'react';
import { signInSetupOf, usesInstallerSetup } from '@substrat-run/contracts';
import { RequestIdNote, requestIdOf } from '../components/RequestIdNote';
import { Button, Input, RequestView, Select, Skeleton, SkeletonRegion, mapOk, valueOr, type RequestState } from '@substrat-run/ui/wa';
import { type AppAuthChoice, type AppRow, type CatalogEntry, type ContractChoice, type ContractChoices, type EnvVarSpec, type InstallReview, type ModelCatalogOption, type PeopleMasterChoices } from '../lib/api';
import { InstallReviewFacts } from '../components/InstallReviewFacts';
import { PeopleMasterPicker, peopleChoiceOwed } from '../components/PeopleMasterPicker';
import { ContractPicker, contractChoiceComplete, contractChoiceSent, peopleFromHost } from '../components/ContractPicker';
import { ModelSettingPicker } from './ModelSettingPicker';
import { ENV_OPTS, verticalMeta } from '../lib/demo';
import { Ic } from '../lib/icons';
import { slugify } from '../lib/format';
import { navigate, teamPath } from '../lib/router';
import { Page } from '../components/layout';
import { card, Pill } from '../components/ui';

/**
 * What the form posts: `peopleMaster` (K-63) only when the person chose among several masters, and
 * `contracts` only when the person chose among several installs for the app's contract uses.
 */
export interface CreateAppInput {
  verticalSlug: string;
  name: string;
  auth?: AppAuthChoice;
  config?: Record<string, string>;
  peopleMaster?: string;
  contracts?: ContractChoice;
}

interface Source {
  /** Display name of the picked vertical. */
  title: string;
  engineLine: string;
  accent: string;
  defaultName: string;
  /** The catalog slug the app is created under. */
  verticalSlug: string;
  /** The vertical's declared config fields (#426) — rendered on the Configure step so
   *  first-run values ride WITH provisioning instead of a later Env-tab save. */
  envSpec: EnvVarSpec[];
  /** Declared capabilities (#427): an `oidc-issuer` PROVIDER gets no Identity section
   *  (an issuer doesn't delegate to another issuer); a REQUIRER's Identity section is
   *  its declared delegation seam. */
  provides: string[];
  requires: string[];
  /** The team pushes it itself, so it is not reviewed on the way in (D-84). */
  owned: boolean;
}

/** Short marketing lines for the first-party verticals the live catalog can offer. */
const TEMPLATE_BLURBS: Record<string, string> = {
  protocol: 'Documents, protocols & e-signing',
  documents: 'Documents, protocols & e-signing',
  workorder: 'Work orders, time & material, self-inspection',
};

/**
 * Create App — pure INSTANTIATION (the demand side of the marketplace split). Step 1
 * picks a vertical from the team's live catalog (`GET /api/teams/:teamId/catalog`), grouped **Marketplace**
 * (published) and **Your verticals** (your team's own, private unless published). Step 2
 * configures + creates: `POST /api/teams/:teamId/apps` provisions an instance — your data, your domain.
 * Building a NEW app from code (GitHub import, CLI push) lives at the foot of the Apps list
 * (it was the Verticals page until #3530): a repo import produces a pushed version, not a
 * running app, so it isn't a create-app source.
 */
export function CreateApp({
  catalog,
  onRetryCatalog,
  teamName,
  authServers,
  onCancel,
  onCreate,
  loadModelCatalog,
  loadPeopleChoices,
  loadContractChoices,
  loadInstallReview,
  preselect,
}: {
  /** A request, not an array (#3244): "Nothing is published" waits for an answer. */
  catalog: RequestState<CatalogEntry[]>;
  onRetryCatalog?: () => void;
  /** The current team's display name — slugified into the hostname preview, mirroring the worker. */
  teamName?: string;
  /** The team's ACTIVE Auth Server apps — offered as one-click issuers in the Identity section. */
  authServers: AppRow[];
  onCancel: () => void;
  onCreate: (input: CreateAppInput) => Promise<void>;
  /** The models a `kind: 'model'` setting may hold (#1054) — read only when the picked vertical declares one. */
  loadModelCatalog?: () => Promise<ModelCatalogOption[]>;
  /** K-63: where an install of the picked vertical would take its people from, and the team's installs of that app. */
  loadPeopleChoices?: (verticalSlug: string) => Promise<PeopleMasterChoices>;
  /** App-contracts guard 2: what an install of the picked vertical would bind its contract uses to. */
  loadContractChoices?: (verticalSlug: string) => Promise<ContractChoices>;
  /** D-84: what installing somebody else's app asks of the team, shown on the Configure step. */
  loadInstallReview?: (verticalSlug: string) => Promise<InstallReview | null>;
  /**
   * The app `?app=<slug>` names (#4599): once the catalog answers with it installable, the page opens
   * on its Configure step, and Back returns to the picker. A slug matches a catalog entry exactly, or
   * the name after a team's `<team>/` prefix when only one entry has it; anything else shows the picker.
   */
  preselect?: string | null;
}) {
  const [picked, setPicked] = useState<Source | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const wanted = picked || dismissed || !preselect ? undefined : preselectedIn(valueOr(catalog, []), preselect);
  const source = picked ?? (wanted ? sourceOf(wanted) : null);

  if (!source) {
    return <ChooseVertical catalog={catalog} onRetry={onRetryCatalog} onCancel={onCancel} onPick={setPicked} />;
  }
  // Remount before a catalog refresh can render or submit a private value as plain text.
  const privateFields = source.envSpec.filter((s) => s.secret).map((s) => s.key).sort();
  return <Configure key={JSON.stringify([source.verticalSlug, privateFields])} source={source} teamName={teamName} authServers={authServers} onBack={() => { setPicked(null); setDismissed(true); }} onCancel={onCancel} onCreate={onCreate} loadModelCatalog={loadModelCatalog} loadPeopleChoices={loadPeopleChoices} loadContractChoices={loadContractChoices} loadInstallReview={loadInstallReview} disabled={valueOr(catalog, []).length === 0} />;
}

function Stepper({ step }: { step: 1 | 2 }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: step === 1 ? 500 : 400, color: step === 1 ? 'var(--text-primary)' : 'var(--text-tertiary)' }}>
        <span style={{ width: 20, height: 20, borderRadius: '50%', background: step === 1 ? 'var(--brand-600)' : 'var(--surface-active)', color: step === 1 ? '#fff' : undefined, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 600 }}>
          {step === 1 ? '1' : <Ic name="check" size={12} color="var(--status-success-fg)" />}
        </span>
        App
      </span>
      <span style={{ width: 48, height: 1, background: 'var(--border-strong)' }} />
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: step === 2 ? 500 : 400, color: step === 2 ? 'var(--text-primary)' : 'var(--text-tertiary)' }}>
        <span style={{ width: 20, height: 20, borderRadius: '50%', background: step === 2 ? 'var(--brand-600)' : 'transparent', border: step === 2 ? 'none' : '1px solid var(--border-strong)', color: step === 2 ? '#fff' : undefined, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 600, boxSizing: 'border-box' }}>2</span>
        Configure
      </span>
    </div>
  );
}

function Header({ onCancel }: { onCancel: () => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
      <div style={{ fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>Create an app</div>
      <div style={{ flex: 1 }} />
      <Button variant="ghost" onClick={onCancel}>Cancel</Button>
    </div>
  );
}

/** Catalog rows while the catalog is read — `VerticalRow`'s height and parts (#3244). */
function CatalogSkeleton() {
  return (
    <SkeletonRegion label="Loading the catalog…">
      {[0, 1, 2].map((i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, height: 56, padding: '0 16px', borderBottom: '1px solid var(--border-subtle)' }}>
          <Skeleton w={8} h={8} r={4} />
          <span style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1 }}>
            <Skeleton w="35%" h={12} />
            <Skeleton w="55%" h={10} />
          </span>
          <Skeleton w={64} h={28} r={8} />
        </div>
      ))}
    </SkeletonRegion>
  );
}

/** What the Configure step is opened with for one catalog entry. */
function sourceOf(entry: CatalogEntry): Source {
  const meta = verticalMeta(entry.slug);
  return {
    title: entry.name,
    engineLine: `${meta.label} · installed as your instance`,
    accent: meta.accent,
    defaultName: entry.name,
    verticalSlug: entry.slug,
    envSpec: (entry.envSpec ?? []).map((field) => {
      if (!usesInstallerSetup(entry.slug, entry.provides, entry.envSpec)) return field;
      if (field.key === 'ADMIN_EMAIL') return { ...field, required: true };
      if (field.key === 'ADMIN_PASSWORD') return { ...field, required: true, secret: true, description: 'Use 8–128 characters.' };
      return field;
    }),
    provides: entry.provides ?? [],
    requires: entry.requires ?? [],
    owned: entry.owned,
  };
}

/**
 * The installable entry `?app=<slug>` names: the exact slug, else one owned `<team>/<slug>`. Only the
 * team's own apps answer to a bare name, so a link to the team's app never opens another publisher's
 * listed `<publisher>/<slug>` when the team has none by that name.
 */
export function preselectedIn(entries: readonly CatalogEntry[], slug: string): CatalogEntry | undefined {
  const exact = entries.find((e) => e.slug === slug);
  const match = exact ?? (() => {
    const tail = entries.filter((e) => e.owned && e.slug.endsWith(`/${slug}`));
    return tail.length === 1 ? tail[0] : undefined;
  })();
  return match?.installable ? match : undefined;
}

function VerticalRow({ entry, onPick }: { entry: CatalogEntry; onPick: (s: Source) => void }) {
  const meta = verticalMeta(entry.slug);
  // An owned vertical shows its visibility; a not-yet-promoted one can't be installed
  // (provisioning would fail without a prod version) — point at its versions instead.
  const subtitle = entry.owned
    ? entry.installable
      ? 'Your app'
      : 'No version in production yet — promote one from its versions'
    : TEMPLATE_BLURBS[entry.slug] ?? `${meta.label} app`;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, height: 56, padding: '0 16px', borderBottom: '1px solid var(--border-subtle)' }}>
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: meta.accent }} />
      <span style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
        <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
          {entry.name}
          {entry.owned && <Pill kind={entry.listed ? 'success' : 'neutral'}>{entry.listed ? 'Published' : 'Private'}</Pill>}
          {entry.plugin && <Pill kind="neutral">Plugin</Pill>}
        </span>
        <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{subtitle}</span>
      </span>
      <Button
        variant="secondary"
        size="sm"
        disabled={!entry.installable}
        onClick={() => onPick(sourceOf(entry))}
      >
        Install
      </Button>
    </div>
  );
}

function ChooseVertical({
  catalog,
  onRetry,
  onCancel,
  onPick,
}: {
  catalog: RequestState<CatalogEntry[]>;
  onRetry?: () => void;
  onCancel: () => void;
  onPick: (s: Source) => void;
}) {
  // One registry, two lenses: the public marketplace, and what your team pushed
  // (which may ALSO be published — it stays in your group, badged, not duplicated).
  const marketplace = mapOk((c: CatalogEntry[]) => c.filter((e) => e.listed && !e.owned))(catalog);
  const mine = valueOr(catalog, []).filter((e) => e.owned);

  return (
    <Page maxWidth={720}>
      <Header onCancel={onCancel} />
      <Stepper step={1} />

      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '16px 16px 12px', borderBottom: '1px solid var(--border-subtle)' }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>Marketplace</span>
          <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>ready to install</span>
        </div>
        <RequestView
          state={marketplace}
          what="the catalog"
          onRetry={onRetry}
          skeleton={<CatalogSkeleton />}
          empty={<div style={{ padding: '20px 16px', fontSize: 12.5, color: 'var(--text-tertiary)' }}>Nothing is published to the marketplace yet.</div>}
        >
          {(entries) => entries.map((entry) => <VerticalRow key={entry.slug} entry={entry} onPick={onPick} />)}
        </RequestView>
      </div>

      {mine.length > 0 && (
        <div style={{ ...card, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '16px 16px 12px', borderBottom: '1px solid var(--border-subtle)' }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>Your apps</span>
            <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>what your team pushed</span>
          </div>
          {mine.map((entry) => <VerticalRow key={entry.slug} entry={entry} onPick={onPick} />)}
        </div>
      )}

      <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
        Every install is your own instance — your data, your domain, upgraded only when you choose.
        Building your own?{' '}
        <a href={teamPath('/apps')} onClick={(e) => { e.preventDefault(); navigate('/apps'); }}>Import a repository or push from the CLI on Apps →</a>
      </div>
    </Page>
  );
}

function Configure({ source, teamName, authServers, onBack, onCancel, onCreate, loadModelCatalog, loadPeopleChoices, loadContractChoices, loadInstallReview, disabled }: { source: Source; teamName?: string; authServers: AppRow[]; onBack: () => void; onCancel: () => void; onCreate: (i: CreateAppInput) => Promise<void>; loadModelCatalog?: () => Promise<ModelCatalogOption[]>; loadPeopleChoices?: (verticalSlug: string) => Promise<PeopleMasterChoices>; loadContractChoices?: (verticalSlug: string) => Promise<ContractChoices>; loadInstallReview?: (verticalSlug: string) => Promise<InstallReview | null>; disabled: boolean }) {
  const [name, setName] = useState(source.defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [errorRequestId, setErrorRequestId] = useState<string>();
  // The vertical's declared config (#426), collected HERE so first-run values ride with
  // provisioning — the instance is born configured (an issuer with its admin) instead of
  // live-but-unconfigured until someone finds the Env tab. Non-secrets prefill their
  // declared default; secrets always start blank.
  // A model setting (#1054) starts blank instead: its declared default is preselected only once the
  // catalog says it is listed, since the install refuses a model the catalog does not price.
  const [config, setConfig] = useState<Record<string, string>>(() => initialConfig(source.envSpec));
  useEffect(() => {
    // A catalog refresh can add fields. Keep even an explicitly cleared value.
    setConfig((current) => source.envSpec.every((s) => Object.hasOwn(current, s.key))
      ? current
      : { ...initialConfig(source.envSpec), ...current });
  }, [source.envSpec]);
  const declaresModel = source.envSpec.some((s) => s.kind === 'model');
  const [modelCatalog, setModelCatalog] = useState<ModelCatalogOption[]>([]);
  const [modelCatalogError, setModelCatalogError] = useState<string>();
  useEffect(() => {
    if (!declaresModel || !loadModelCatalog) return;
    let live = true;
    loadModelCatalog()
      .then((catalog) => {
        if (!live) return;
        setModelCatalog(catalog);
        const listed = new Set(catalog.filter((m) => m.status === 'active').map((m) => m.id));
        setConfig((m) => {
          const next = { ...m };
          for (const s of source.envSpec) {
            if (s.kind === 'model' && !next[s.key] && s.default && listed.has(s.default)) next[s.key] = s.default;
          }
          return next;
        });
      })
      .catch((e: unknown) => live && setModelCatalogError((e as Error).message || 'The model list could not be read.'));
    return () => {
      live = false;
    };
  }, [declaresModel, loadModelCatalog, source.envSpec]);
  // K-63: an app that takes its people from another, in a team with several installs of that one,
  // asks which. Unread or unreadable, the form offers no choice and the install binds as it would
  // without one (the one install, or none and a step saying what to do).
  const [peopleChoices, setPeopleChoices] = useState<PeopleMasterChoices | null>(null);
  const [peopleMaster, setPeopleMaster] = useState('');
  useEffect(() => {
    if (!loadPeopleChoices) return;
    let live = true;
    loadPeopleChoices(source.verticalSlug)
      .then((choices) => live && setPeopleChoices(choices))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [loadPeopleChoices, source.verticalSlug]);
  // App-contracts guard 2: an app whose contract uses several installs could serve asks which, and
  // one the install would refuse says why before the person fills in anything else. Unread or
  // unreadable, the form asks nothing and the install route judges the plan itself.
  const [contractChoices, setContractChoices] = useState<ContractChoices | null>(null);
  const [contracts, setContracts] = useState<ContractChoice>({});
  useEffect(() => {
    if (!loadContractChoices) return;
    let live = true;
    loadContractChoices(source.verticalSlug)
      .then((choices) => live && setContractChoices(choices))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [loadContractChoices, source.verticalSlug]);
  const contractsBlocked = contractChoices?.refusal != null || !contractChoiceComplete(contractChoices, contracts);
  const contractsSent = contractChoiceSent(contractChoices, contracts);
  // A plugin whose host its people can come from is asked once: the host answers both.
  const hostPeople = peopleFromHost(contractChoices, contracts, peopleChoices);
  // D-84 (#3614): what somebody else's app asks of the team, shown before it is installed. It is no
  // consent step, so nothing waits on it: reading, unreadable or none, Create stays as it is.
  const reviewed = !source.owned && loadInstallReview !== undefined;
  const [review, setReview] = useState<InstallReview | null | 'failed' | undefined>(undefined);
  useEffect(() => {
    if (!reviewed) return;
    let live = true;
    loadInstallReview(source.verticalSlug)
      .then((r) => live && setReview(r))
      .catch(() => live && setReview('failed'));
    return () => {
      live = false;
    };
  }, [reviewed, loadInstallReview, source.verticalSlug]);
  const fields = useRef(new Map<string, HTMLDivElement>());
  const configGroups = new Map<string, EnvVarSpec[]>();
  for (const s of source.envSpec) {
    const g = s.group ?? 'Configuration';
    (configGroups.get(g) ?? configGroups.set(g, []).get(g)!).push(s);
  }
  const host = slugify(name);
  // The default hostname is `<app>-<team>.global.substrat.run` (provision.ts's
  // tenant-suffix scheme); teamless sessions fall back to the unsuffixed form.
  const suffix = `${teamName ? `-${slugify(teamName)}` : ''}.global.substrat.run`;

  // The Identity choice (vertical-auth-detach.md §2.4). 'builtin' = the vertical's own
  // auth (the safe default — every vertical supports it); an issuer app = one-click SSO
  // (the client is registered there automatically); 'external' = any OIDC issuer,
  // configured by hand. Hidden when installing an `oidc-issuer` PROVIDER itself (#427,
  // capability-declared — the legacy `auth-server` slug is grandfathered) — an issuer
  // doesn't authenticate against another issuer.
  const identityApplies = !source.provides.includes('oidc-issuer') && source.verticalSlug !== 'auth-server';
  // A declared requirer (#427): the Identity section is the vertical's own delegation
  // seam, so say so — the offer is capability-driven, not a generic form section.
  const declaresOidc = source.requires.includes('oidc-issuer');
  const [identity, setIdentity] = useState('builtin');
  const [issuer, setIssuer] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  // #3462: a vertical that declares the vertical-auth sign-in settings has no accounts of its
  // own, so "built-in" would install an app nobody can sign in to. The same rule the Apps
  // table judges an installed app by, over what this form would deliver.
  const signInApplies = identityApplies && signInSetupOf({ envSpec: source.envSpec, delivered: {}, identity: null }).state !== 'not-applicable';
  // Judged over what `submit` sends: a blank-after-trim value is dropped there, so it is here.
  const sent = Object.fromEntries(Object.entries(config).filter(([, v]) => v.trim() !== ''));
  const signInMissing =
    signInApplies && identity === 'builtin' && signInSetupOf({ envSpec: source.envSpec, delivered: sent, identity: null }).state === 'unconfigured';
  const identityOptions = [
    { value: 'builtin', label: signInApplies ? 'None yet — set up sign-in later' : 'Built-in — this app manages its own users' },
    ...authServers.map((a) => ({ value: a.app_scope_id, label: `Auth Server — ${a.name}` })),
    { value: 'external', label: 'External OIDC issuer…' },
  ];

  const authChoice = (): AppAuthChoice | undefined => {
    if (!identityApplies || identity === 'builtin') return undefined;
    if (identity === 'external') {
      return {
        source: 'external',
        issuer: issuer.trim(),
        clientId: clientId.trim(),
        ...(clientSecret ? { clientSecret } : {}),
      };
    }
    return { source: 'auth-server', scopeId: identity };
  };
  const externalIncomplete = identity === 'external' && (!issuer.trim() || !clientId.trim());

  const submit = async () => {
    setErrorRequestId(undefined);
    // Autofill can update only the native input or only its custom element, without
    // firing an input event. Prefer the changed native value, including a cleared one.
    const filled: Record<string, string> = {};
    const missing: string[] = [];
    for (const spec of source.envSpec) {
      const field = fields.current.get(spec.key)?.querySelector<HTMLElement & { value?: string }>('wa-input');
      const native = field?.shadowRoot?.querySelector('input');
      const stored = config[spec.key] ?? '';
      const value = native && native.value !== stored ? native.value : field?.value ?? stored;
      if (value.trim()) filled[spec.key] = value;
      else if (spec.required) missing.push(spec.label ?? spec.key);
    }
    if (missing.length) return setError('Fill ' + missing.join(', ') + ' to continue.');
    const password = filled.ADMIN_PASSWORD;
    if (usesInstallerSetup(source.verticalSlug, source.provides, source.envSpec) && password && (password.length < 8 || password.length > 128)) {
      return setError('Admin password must be at least 8 and at most 128 characters.');
    }
    setBusy(true);
    setError(undefined);
    try {
      await onCreate({
        verticalSlug: source.verticalSlug,
        name: name.trim() || source.defaultName,
        auth: authChoice(),
        ...(Object.keys(filled).length > 0 ? { config: filled } : {}),
        ...(peopleChoiceOwed(peopleChoices) && (hostPeople ?? peopleMaster) ? { peopleMaster: hostPeople ?? peopleMaster } : {}),
        ...(contractsSent ? { contracts: contractsSent } : {}),
      });
    } catch (e) {
      setError((e as Error).message);
      setErrorRequestId(requestIdOf(e));
      setBusy(false);
    }
  };

  return (
    <Page maxWidth={720}>
      <Header onCancel={onCancel} />
      <Stepper step={2} />
      <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingBottom: 12, borderBottom: '1px solid var(--border-subtle)' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: source.accent }} />
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
              {source.title}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{source.engineLine}</div>
          </div>
          <div style={{ flex: 1 }} />
          <a href="#" onClick={(e) => { e.preventDefault(); onBack(); }} style={{ fontSize: 12.5 }}>Change</a>
        </div>

        <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} hint="Prefilled from the app — you can rename later." />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-secondary)' }}>URL</div>
          <div style={{ display: 'flex', alignItems: 'center', height: 32, border: '1px solid var(--border-default)', borderRadius: 6, overflow: 'hidden', fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>
            <span style={{ padding: '0 10px', lineHeight: '30px', color: 'var(--text-primary)', background: 'var(--surface-card)' }}>{host}</span>
            <span style={{ padding: '0 10px', lineHeight: '30px', color: 'var(--text-tertiary)', background: 'var(--surface-inset)', borderLeft: '1px solid var(--border-subtle)', flex: 1 }}>{suffix}</span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>Live as soon as provisioning completes. Custom domains attach later.</div>
        </div>

        <Select label="Environment" options={ENV_OPTS} value="Production" style={{ width: 220 }} />

        {[...configGroups.entries()].map(([group, specs]) => (
          <div key={group} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)', paddingTop: 4 }}>{group}</div>
            {specs.map((s) => s.kind === 'model' ? (
              <div key={s.key} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-secondary)' }}>{`${s.label ?? s.key}${s.required ? '' : ' (optional)'}`}</div>
                <ModelSettingPicker value={config[s.key] ?? ''} catalog={modelCatalog} onChange={(value) => setConfig((m) => ({ ...m, [s.key]: value }))} />
                {modelCatalogError
                  ? <div role="alert" style={{ fontSize: 11, color: 'var(--status-danger-fg)' }}>{modelCatalogError}</div>
                  : s.description && <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{s.description}</div>}
              </div>
            ) : (
              <div key={s.key} ref={(el) => { if (el) fields.current.set(s.key, el); else fields.current.delete(s.key); }}>
                <Input
                  label={`${s.label ?? s.key}${s.required ? '' : ' (optional)'}`}
                  type={s.secret ? 'password' : 'text'}
                  value={config[s.key] ?? ''}
                  onChange={(e) => setConfig((m) => ({ ...m, [s.key]: e.target.value }))}
                  placeholder={s.placeholder ?? ''}
                  hint={s.description}
                  style={{ maxWidth: 420 }}
                />
              </div>
            ))}
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
              Delivered with provisioning, so the app starts configured. Editable later under Settings → Environment.
            </div>
          </div>
        ))}

        {identityApplies && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Select
              label="Identity"
              options={identityOptions}
              value={identity}
              onChange={(e) => setIdentity(e.target.value)}
              style={{ maxWidth: 420 }}
            />
            {signInMissing && (
              <div role="alert" style={{ background: 'var(--status-warning-bg)', color: 'var(--status-warning-fg)', borderRadius: 6, padding: '10px 12px', fontSize: 12, lineHeight: 1.5 }}>
                This app has no sign-in of its own. Without an issuer, nobody can sign in to it: pick one of your Auth Servers or an external OIDC issuer here, or set OIDC issuer above. You can also do it after install, under Settings → Identity.
              </div>
            )}
            {declaresOidc && identity === 'builtin' && !signInMissing && (
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                This app can delegate sign-in to an OIDC issuer — pick one of your issuer apps for team-wide SSO, or keep built-in accounts.
              </div>
            )}
            {identity !== 'builtin' && identity !== 'external' && (
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                Users sign in through this Auth Server — the app is registered there automatically when it's created.
              </div>
            )}
            {identity === 'external' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <Input label="Issuer URL" value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder="https://auth.example.com" hint={`Register the redirect URL https://${host}.global.substrat.run/api/auth/callback at your issuer.`} />
                <div style={{ display: 'flex', gap: 10 }}>
                  <Input label="Client ID" value={clientId} onChange={(e) => setClientId(e.target.value)} style={{ flex: 1 }} />
                  <Input label="Client secret" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} style={{ flex: 1 }} />
                </div>
              </div>
            )}
          </div>
        )}

        {peopleChoiceOwed(peopleChoices) && hostPeople === null && (
          <PeopleMasterPicker choices={peopleChoices} value={peopleMaster} onChange={setPeopleMaster} />
        )}

        {contractChoices && <ContractPicker choices={contractChoices} value={contracts} onChange={setContracts} />}

        {reviewed && (
          <section data-testid="install-review" aria-label="What this app asks for" style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}>What this app asks for</div>
            {review === undefined && <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Reading…</div>}
            {review === 'failed' && <div role="alert" style={{ fontSize: 12.5, color: 'var(--status-warning-fg)' }}>This could not be read now. You can still create the app.</div>}
            {review === null && <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>There is nothing to show for this app yet.</div>}
            {review && review !== 'failed' && (
              <>
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>As declared by version {review.version}, the one a new install runs.</div>
                <InstallReviewFacts review={review} />
              </>
            )}
          </section>
        )}

        {error && <div role="alert" style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{error}</div>}
        <RequestIdNote id={errorRequestId} />

        {/* A review makes the form long: the actions then stay in view, so Create is not behind it. */}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingTop: 8, borderTop: '1px solid var(--border-subtle)', ...(reviewed ? { position: 'sticky' as const, bottom: 0, paddingBottom: 8, background: 'var(--surface-card)', zIndex: 1 } : {}) }}>
          <Button onClick={submit} disabled={busy || disabled || externalIncomplete || contractsBlocked}>{busy ? 'Creating…' : 'Create app'}</Button>
          <Button variant="ghost" onClick={onBack}>Back</Button>
          <div style={{ flex: 1 }} />
          <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Appears in your grid immediately — provisions in the background.</div>
        </div>
      </div>
    </Page>
  );
}

function initialConfig(fields: EnvVarSpec[]): Record<string, string> {
  return Object.fromEntries(fields.map((s) => [s.key, s.secret || s.kind === 'model' ? '' : s.default ?? '']));
}
