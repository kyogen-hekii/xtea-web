import { expect, test } from 'vitest';
import { filterOperand, filterOperandProblem } from './filter-operands';
import { newField } from './application';

test('source default operand precedence is stable for combined and reordered definitions', () => {
  expect(filterOperand('')).toBe('EQ');
  expect(filterOperand('EQ,NE')).toBe('NE');
  expect(filterOperand('GENERIC,GE,SCAN,LT')).toBe('GENERIC');
  expect(filterOperand('LT,SCAN,GE,GENERIC')).toBe('GENERIC');
  expect(filterOperand('SCAN,IGNORE_IF_ZERO,REFLECT,GE')).toBe('REFLECT');
});

test('type validation is independent of defaults, candidate options and authoring origin', () => {
  const number = { ...newField('N', 'Number'), type: 'DECIMAL', scale: 2 };
  expect(filterOperandProblem(number, 'SCAN,VALUE(0)')).toContain('検索演算子');
  expect(filterOperandProblem(number, 'GENERIC')).toContain('検索演算子');
  expect(filterOperandProblem(number, 'SCAN,REFLECT,IGNORE_IF_ZERO')).toBeUndefined();
  expect(filterOperandProblem(number, 'GE,IGNORE_IF_ZERO,VALUE(0)')).toBeUndefined();
  for (const type of ['FLOAT', 'REAL', 'DOUBLE', 'DOUBLE PRECISION']) {
    const virtual = { ...number, type, virtual: true };
    expect(filterOperandProblem(virtual, 'SCAN')).toContain('検索演算子');
    expect(filterOperandProblem(virtual, 'GENERIC')).toContain('検索演算子');
    expect(filterOperandProblem(virtual, 'GE')).toBeUndefined();
    expect(filterOperandProblem(virtual, 'REFLECT')).toBeUndefined();
  }
  const date = { ...newField('D', 'Date'), type: 'DATE' };
  expect(filterOperandProblem(date, 'GENERIC')).toBeUndefined();
  expect(filterOperandProblem(date, 'SCAN')).toContain('検索演算子');
});
