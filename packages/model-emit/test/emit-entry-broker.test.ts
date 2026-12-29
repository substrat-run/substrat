/**
 * #3466: the entry a supervised broker is served from. Only `supervisor.broker` adds the broker's
 * supervisor and its two bindings; without it the entry is byte for byte what it was, so no checked-in
 * entry, demo or scaffold changes.
 */
import { describe, expect, it } from 'vitest';
import { renderEntry, type EntryConfig } from '../src/index.js';

const BASE: EntryConfig = {
  name: 'Todo',
  sources: ['package.json', 'spec/model.ts', 'src/provision.ts'],
  provision: './provision.js',
  envSpec: false,
  operations: [{ from: '../spec/model.js', names: ['todoOperations'] }],
  ownerRole: 'admin',
};

describe('renderEntry with a supervised broker (#3466)', () => {
  it('exports the broker supervisor only when asked, and is otherwise the supervised entry line for line', () => {
    const scopes = renderEntry({ ...BASE, supervisor: { app: 'todo' } });
    expect(renderEntry({ ...BASE, supervisor: { app: 'todo', broker: false } })).toBe(scopes);
    expect(scopes).not.toMatch(/DeliveryBroker|brokerFacetCodeFrom|SUBSTRAT_BROKER_FACET/);

    const broker = renderEntry({ ...BASE, supervisor: { app: 'todo', broker: true } });
    expect(broker).toContain(
      "export const DeliveryBrokerDO = defineDeliveryBrokerSupervisorDO({\n  code: brokerFacetCodeFrom,\n  app: 'todo',\n" +
        '  relayHost: { modules: MODULES, permissions },\n});\nregisterSupervisedDeliveryBroker(DeliveryBrokerDO);',
    );
    expect(broker).toContain('  brokerFacetCodeFrom,\n  defineDeliveryBrokerSupervisorDO,\n  registerSupervisedDeliveryBroker,\n');
    expect(broker).toContain('  SUBSTRAT_BROKER_FACET?: string;\n  SUBSTRAT_DELIVERY_BROKER?: DurableObjectNamespace;\n');
    // Nothing else moves: removing the three blocks it adds gives the scope-only entry back.
    const without = broker
      .replace('  brokerFacetCodeFrom,\n  defineDeliveryBrokerSupervisorDO,\n  registerSupervisedDeliveryBroker,\n', '')
      .replace(/\n\n\/\*\*\n \* The delivery broker[^]*?registerSupervisedDeliveryBroker\(DeliveryBrokerDO\);/, '')
      .replace(/  \/\*\* The packaged broker facet[^\n]*\n  SUBSTRAT_BROKER_FACET\?: string;\n  SUBSTRAT_DELIVERY_BROKER\?: DurableObjectNamespace;\n/, '');
    expect(without).toBe(scopes);
  });

  it('keeps the broker objects that hold rows where both scope classes run (step A)', () => {
    const both = renderEntry({ ...BASE, supervisor: { app: 'todo', newScopesOnly: true, broker: true } });
    expect(both).toContain('registerSupervisedDeliveryBroker(DeliveryBrokerDO, { keepObjectBrokers: true });');
    expect(both).not.toContain('registerSupervisedDeliveryBroker(DeliveryBrokerDO);');
    // The object broker it keeps is the one `defineScopeDO` registers, so the entry still imports it.
    expect(both).toContain('  defineScopeDO,\n');
    // Every scope behind the supervisor: nothing to keep, and the call is as before.
    expect(renderEntry({ ...BASE, supervisor: { app: 'todo', broker: true } })).not.toContain('keepObjectBrokers');
  });
});
