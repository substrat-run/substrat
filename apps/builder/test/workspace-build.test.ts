import { describe, expect, it } from 'vitest';
import { dependencyBuildArgs } from '../src/workspace-build.js';

describe('dependencyBuildArgs', () => {
  it.each([
    ['a vertical in a monorepo, its app member included', '/build/source/demos/todo', '{./demos/todo/**}^...'],
    ['a vertical at the workspace root', '/build/source', '{./**}^...'],
  ])('selects the dependencies of every member under %s', (_, dir, filter) => {
    expect(dependencyBuildArgs('/build/source', dir)).toEqual(['--filter', filter, '--if-present', 'run', 'build']);
  });

  it('refuses a vertical outside the workspace', () => {
    expect(() => dependencyBuildArgs('/build/source', '/build/other')).toThrow(/outside the workspace/);
  });
});
