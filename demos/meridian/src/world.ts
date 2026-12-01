/**
 * Meridian's sample world (#3108): the Swedish scope's cast and what they start with. Node-free,
 * because it is not only the local run's: the kernel's `seatWorld` runs it under `substrat serve`
 * and in a hosted seeded preview alike, and does the platform's half itself (a principal per
 * persona, its role, the identity link its `sub` signs in by).
 *
 * One scope, so one country. The node harness (`seed.ts`, which the scenarios drive) seats a
 * Spanish scope beside the Swedish one and a second company for the cross-tenant beat; a world
 * seats the scope it is given. So Pablo, who works in Spain, is not seated here, and Mallory, who
 * is another company's, is `elsewhere`. Either, signing in, is a stranger to this scope: the first
 * stranger takes its unclaimed owner seat, as on a new install, and anyone after is turned away. Karin's contract has its terms and is not issued: issuing
 * seals each signatory's address to the Scrive connection's key, and a local run has no
 * connection (`provision.ts`, #687). Connect Scrive and issue it from the app.
 *
 * The templates are here rather than in `seed.ts` so both read one copy.
 */
import type { SeedWorld, WorldPersona } from '@substrat-run/kernel';
import { EMPLOYEE_SELF } from './provision.js';
import { PERSONAS } from './personas.js';

export const ONBOARDING_SE = {
  key: 'onboarding-se',
  title: 'Onboarding — Sverige',
  content: {
    sections: [
      {
        title: 'Första dagen',
        items: [
          // 'anstallningsavtal' used to be a checkbox here. It is a signed
          // DOCUMENT now (ANSTALLNINGSAVTAL_SE below) — a checkbox recording
          // that a contract was signed is not evidence that it was.
          { key: 'utrustning', label: 'Dator och passerkort utlämnade', type: 'check' as const },
          { key: 'bankuppgifter', label: 'Bankuppgifter för lön registrerade', type: 'check' as const },
        ],
      },
    ],
  },
};

export const ONBOARDING_ES = {
  key: 'onboarding-es',
  title: 'Onboarding — España',
  content: {
    sections: [
      {
        title: 'Primer día',
        items: [
          // 'contrato' moved to ANSTALLNINGSAVTAL_ES for the same reason.
          { key: 'equipo', label: 'Equipo y tarjeta de acceso entregados', type: 'check' as const },
          { key: 'registro_jornada', label: 'Registro de jornada explicado', type: 'check' as const },
        ],
      },
    ],
  },
};

/**
 * The employment contract — a `document` protocol, not a checklist.
 *
 * There are no items. The engine holds a hash and a pointer to
 * `hr_employment_terms`; the terms themselves never leave this vertical.
 *
 * `hashRecipe` is REQUIRED by the engine, and it is the load-bearing half of a
 * document signature: an auditor reading this template years from now must be
 * able to recompute the hash from the vertical's own rows. It has to match
 * `employmentTermsHash()` in module.ts word for word.
 */
export const HASH_RECIPE =
  "SHA-256 over, in this exact order, one field per line, each line terminated by \\n: " +
  "'anstallningsavtal/1', 'employee=<employee id>', 'role=<role title>', " +
  "'salary=<monthly salary> <currency>', 'scope=<occupancy pct>', " +
  "'start=<ISO start date>', 'notice=<notice months>'. " +
  'Values are taken verbatim from the latest hr_employment_terms row for the ' +
  'employee; money is a decimal string, never a float. See employmentTermsHash().';

export const ANSTALLNINGSAVTAL_SE = {
  key: 'anstallningsavtal-se',
  title: 'Anställningsavtal — Sverige',
  content: {
    kind: 'document' as const,
    documentType: 'anstallningsavtal',
    hashRecipe: HASH_RECIPE,
    description:
      'Signeras av arbetsgivaren och den anställde med BankID via Scrive. Den ' +
      'anställde har normalt inget konto i systemet när avtalet signeras.',
  },
};

export const ANSTALLNINGSAVTAL_ES = {
  key: 'anstallningsavtal-es',
  title: 'Contrato de trabajo — España',
  content: {
    kind: 'document' as const,
    documentType: 'anstallningsavtal',
    hashRecipe: HASH_RECIPE,
    description: 'Firmado por la empresa y la persona contratada.',
  },
};

/** Each persona's role in the Swedish scope, as `seedDemo` assigns it. An employee holds none. */
const SWEDEN: Record<string, Pick<WorldPersona, 'role' | 'elsewhere'> | null> = {
  'dev|hedda': { role: 'hr-admin' },
  'dev|mats': { role: 'manager' },
  'dev|petra': { role: 'payroll' },
  'dev|elin': {},
  // Another company's HR admin: a world with one scope leaves them out.
  'dev|mallory': { elsewhere: true },
  // Works in the Spanish scope, which a one-scope world does not hold.
  'dev|pablo': null,
};

export const WORLD: SeedWorld = {
  personas: PERSONAS.flatMap((p): WorldPersona[] => {
    const seat = SWEDEN[p.sub];
    return seat === null || seat === undefined ? [] : [{ ...p, ...seat }];
  }),
  async build(world) {
    const hedda = world.as('dev|hedda');
    const elin = world.as('dev|elin').principal;
    const mats = world.as('dev|mats').principal;

    await hedda.invoke('hr/define-leave-type', { key: 'vacation', label: 'Semester', kind: 'vacation', annualDays: '25' });
    await hedda.invoke('hr/define-leave-type', { key: 'vab', label: 'Vård av barn', kind: 'vab' });
    await hedda.invoke('hr/define-leave-type', { key: 'sick', label: 'Sjukfrånvaro', kind: 'sick' });
    const elinEmp = await hedda.invoke<{ id: string }>('hr/create-employee', {
      number: 'SE-001', name: 'Elin Ek', email: 'elin@nordljus.se', nationalId: '19900101-0000', principalRef: elin, startedAt: '2024-01-15',
    });
    const karinEmp = await hedda.invoke<{ id: string }>('hr/create-employee', {
      number: 'SE-002', name: 'Karin Berg', email: 'karin@nordljus.se',
    });
    // Mats is a team lead: a manager who is ALSO an employee, with his own balance and timesheet.
    const matsEmp = await hedda.invoke<{ id: string }>('hr/create-employee', {
      number: 'SE-003', name: 'Mats Lund', email: 'mats@nordljus.se', principalRef: mats, startedAt: '2022-09-01',
    });
    // HR is staff: Hedda has her own employee row, which is also the address a contract she issues invites (#852).
    await hedda.invoke('hr/create-employee', {
      number: 'SE-004', name: 'Hedda Ohlsson', email: 'hedda@nordljus.se', principalRef: hedda.principal, startedAt: '2021-03-01',
    });
    await hedda.invoke('hr/accrue', { employeeId: elinEmp.id, leaveTypeKey: 'vacation', days: '25' });
    await hedda.invoke('hr/accrue', { employeeId: matsEmp.id, leaveTypeKey: 'vacation', days: '25' });
    await hedda.invoke('hr/create-project', { code: 'nordljus-app', name: 'Nordljus App' });
    await hedda.invoke('hr/create-project', { code: 'internal', name: 'Internal' });
    await hedda.invoke('protocol/define-template', ONBOARDING_SE);
    await hedda.invoke('protocol/define-template', ANSTALLNINGSAVTAL_SE);
    // Elin is a new hire: her onboarding checklist is started, so the app opens on that state.
    await hedda.invoke('hr/start-onboarding', { templateKey: 'onboarding-se', employeeId: elinEmp.id });
    // Karin has been offered a job and has not started. Her terms are set; the contract is not issued (above).
    await hedda.invoke('hr/set-employment-terms', {
      employeeId: karinEmp.id,
      roleTitle: 'Systemutvecklare',
      monthlySalary: '52000',
      currency: 'SEK',
      scopePct: '100',
      startDate: '2026-09-01',
      noticeMonths: '3',
    });

    // Employee self-service, narrowed to each person's own record: the declared shape (#2071).
    for (const [sub, employeeId] of [['dev|elin', elinEmp.id], ['dev|mats', matsEmp.id]] as const) {
      await world.grantShape({
        to: sub,
        entity: { entityType: 'employee', entityId: employeeId },
        permissions: EMPLOYEE_SELF,
        grantedBy: 'dev|hedda',
      });
    }
  },
};
