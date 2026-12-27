export const TSCONFIG: string;
export const VITEST_CONFIG: string;
export const TEST_RUNNER: Readonly<Record<string, string>>;
export function packageJson(name: string, template?: 'sample' | 'blank'): string;
export const TEMPLATE_NAME: string;
export const TEMPLATES: Readonly<Record<'sample' | 'blank', { dir: string; name: string }>>;
export const BLANK_SHARED: readonly string[];
export const BLANK_REPLACES: readonly string[];
export function permissionsMdFor(templateMd: string, name: string, templateName?: string): string;
