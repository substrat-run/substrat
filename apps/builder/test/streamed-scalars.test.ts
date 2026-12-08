import { describe, expect, it } from 'vitest';
import { sourceBuildRequest, sourceBuildScalarsOf } from '@substrat-run/contracts';
import { streamedScalarsDiffer } from '../src/streamed-scalars.js';

describe('a streamed build request', () => {
	// What the builder parsed from the body, and what the control plane says it judged the push by.
	const request = sourceBuildRequest.parse({
		version: '1.0.0', tenant: 'acme', origin: { source: 'cli' },
		snapshot: { files: [{ path: 'package.json', base64: 'e30=', executable: false }] },
	});

	it('is built only when the control plane judged the same scalars, and refused on any difference', () => {
		// Key order and the defaults a parse fills in are not differences.
		const { allowFork: _, ...rest } = sourceBuildScalarsOf(request);
		expect(streamedScalarsDiffer(JSON.parse(JSON.stringify({ ...rest, allowFork: false })), request)).toBe(false);
		expect(streamedScalarsDiffer({ version: '1.0.0', tenant: 'acme', origin: { source: 'cli' } }, request)).toBe(false);

		expect(streamedScalarsDiffer({ version: '2.0.0', tenant: 'acme', origin: { source: 'cli' } }, request)).toBe(true);
		expect(streamedScalarsDiffer({ version: '1.0.0', tenant: 'another-team', origin: { source: 'cli' } }, request)).toBe(true);
		expect(streamedScalarsDiffer({ version: '1.0.0', tenant: 'acme' }, request)).toBe(true);
		expect(streamedScalarsDiffer({ version: '1.0.0', tenant: 'acme', origin: { source: 'cli' }, snapshot: {} }, request)).toBe(true);
	});
});
