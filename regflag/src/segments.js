'use strict';

/** Operators RegFlag may use in a segment condition. */
const ALLOWED_OPERATORS = [
  'EQUAL',
  'NOT_EQUAL',
  'IN',
  'GREATER_THAN',
  'GREATER_THAN_INCLUSIVE',
  'LESS_THAN',
  'LESS_THAN_INCLUSIVE',
];

const SYMBOLS = {
  EQUAL: '=',
  NOT_EQUAL: '!=',
  IN: 'in',
  GREATER_THAN: '>',
  GREATER_THAN_INCLUSIVE: '>=',
  LESS_THAN: '<',
  LESS_THAN_INCLUSIVE: '<=',
};

/** Evaluate one condition against one trait value (a missing trait never matches). */
function evalCondition(traitValue, operator, value) {
  if (traitValue === undefined || traitValue === null) return false;
  const a = String(traitValue);
  const b = String(value);
  switch (operator) {
    case 'EQUAL':
      return a === b;
    case 'NOT_EQUAL':
      return a !== b;
    case 'IN':
      return b.split(',').map((s) => s.trim()).includes(a);
    default: {
      const x = Number(traitValue);
      const y = Number(value);
      if (Number.isNaN(x) || Number.isNaN(y)) return false;
      if (operator === 'GREATER_THAN') return x > y;
      if (operator === 'GREATER_THAN_INCLUSIVE') return x >= y;
      if (operator === 'LESS_THAN') return x < y;
      if (operator === 'LESS_THAN_INCLUSIVE') return x <= y;
      return false;
    }
  }
}

/** A user is in a segment when ALL conditions are true. */
function matchesConditions(traits, conditions) {
  return conditions.every((c) => evalCondition(traits[c.property], c.operator, c.value));
}

function describeCondition(c) {
  return `${c.property} ${SYMBOLS[c.operator] || c.operator} ${c.value}`;
}

function describeConditions(conditions) {
  return conditions.map(describeCondition).join(' AND ');
}

module.exports = { ALLOWED_OPERATORS, evalCondition, matchesConditions, describeCondition, describeConditions };
