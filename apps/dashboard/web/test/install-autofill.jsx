import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import '@substrat-run/ui/wa/register';
import { requestOk } from '@substrat-run/ui/wa';
import { CreateApp } from '../src/views/CreateApp';

const root = createRoot(document.querySelector('main'));
const result = document.querySelector('output');
const tick = () => new Promise((resolve) => setTimeout(resolve, 50));
const problems = [];
async function exercise(owned, inner) {
  const entry = {
    slug: owned ? 'acme/auth-server' : 'auth-server', name: 'Issuer', owned, listed: !owned, installable: true, provides: ['oidc-issuer'], requires: [],
    envSpec: ['ADMIN_EMAIL', 'ADMIN_PASSWORD'].map((key) => ({ key, label: key, required: false, secret: key === 'ADMIN_PASSWORD' })),
  };
  let submitted;
  flushSync(() => root.render(<CreateApp key={String(owned) + inner} catalog={requestOk([entry])} preselect={entry.slug}
    authServers={[]} onCancel={() => {}} onCreate={async (input) => { submitted = input.config; }} />));
  await tick();
  const submit = [...document.querySelectorAll('wa-button')].find((button) => button.textContent.trim() === 'Create app');
  submit.click();
  await tick();
  const message = document.querySelector('[role="alert"]')?.textContent;
  if (submitted || !message?.includes('ADMIN_EMAIL') || !message.includes('ADMIN_PASSWORD')) problems.push('required fields');
  const values = { ADMIN_EMAIL: 'admin@acme.test', ADMIN_PASSWORD: 'eight-characters' };
  for (const [key, value] of Object.entries(values)) {
    const field = document.querySelector(`wa-input[label^="${key}"]`);
    const target = inner ? field.shadowRoot.querySelector('input') : field;
    target.value = value; // Autofill without an input or change event.
  }
  await tick();
  submit.click();
  await tick();
  if (Object.entries(values).some(([key, value]) => submitted?.[key] !== value)) {
    problems.push((owned ? 'owned' : 'listed') + (inner ? ' inner' : ' host'));
  }
}
async function run() {
  for (const owned of [true, false]) for (const inner of [true, false]) await exercise(owned, inner);
  result.textContent = problems.join(', ') || 'pass';
}
run().catch((error) => { result.textContent = error.name + ' ' + error.stack.split('\n')[1]; });
