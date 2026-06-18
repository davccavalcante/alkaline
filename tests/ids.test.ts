import { describe, expect, it } from 'vitest';
import { asExecutionId, asTaskId, newExecutionId, newTaskId } from '../src/index.js';

describe('ids', () => {
  it('brands non-empty strings as ids', () => {
    expect(asExecutionId('exe_1')).toBe('exe_1');
    expect(asTaskId('tsk_1')).toBe('tsk_1');
  });

  it('rejects empty strings', () => {
    expect(() => asExecutionId('')).toThrow(/non-empty/);
    expect(() => asTaskId('')).toThrow(/non-empty/);
  });

  it('prefixes generated ids for readability', () => {
    expect(newExecutionId('abc').startsWith('exe_')).toBe(true);
    expect(newTaskId('abc').startsWith('tsk_')).toBe(true);
  });
});
