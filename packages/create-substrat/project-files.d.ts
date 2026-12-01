export const TSCONFIG: string;
export const VITEST_CONFIG: string;
export const TEST_RUNNER: Readonly<Record<string, string>>;
export function packageJson(name: string): string;
export const TEMPLATE_NAME: string;
export function permissionsMdFor(templateMd: string, name: string): string;
