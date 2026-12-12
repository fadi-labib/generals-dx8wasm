// SPDX-License-Identifier: GPL-3.0-or-later
//
// Validate tool arguments against the JSON Schemas in tools.mjs. The MCP SDK's low-level
// Server does no schema checking, so without this every enum, range and length advertised by
// tools/list was a suggestion: wait({seconds:'soon'}) slept for NaN milliseconds and reported
// success, and any shape at all reached the engine's hand-rolled parser.
//
// Deliberately a small subset -- exactly what tools.mjs uses -- rather than a dependency:
// type (object/array/string/integer/number/boolean), properties, required,
// additionalProperties:false, enum, minimum/maximum, minItems/maxItems, items.
// Returns an array of error strings (empty = valid). Defaults are NOT applied here: the
// engine treats a missing optional the same way, and the wire tests compare forwarded args.

export function validateArgs(schema, value, path = 'args') {
  const errors = [];
  const type = schema.type;
  const is = {
    object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
    array: Array.isArray,
    string: (v) => typeof v === 'string',
    integer: Number.isInteger,
    number: (v) => typeof v === 'number' && Number.isFinite(v),
    boolean: (v) => typeof v === 'boolean',
  };
  if (type && !(is[type] || (() => true))(value)) {
    errors.push(`${path}: expected ${type}, got ${describe(value)}`);
    return errors;
  }
  if (schema.enum && !schema.enum.includes(value))
    errors.push(`${path}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}, got ${JSON.stringify(value)}`);
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: must be >= ${schema.minimum}, got ${value}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: must be <= ${schema.maximum}, got ${value}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: needs at least ${schema.minItems} item(s), got ${value.length}`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: allows at most ${schema.maxItems} item(s), got ${value.length}`);
    if (schema.items) value.forEach((v, i) => errors.push(...validateArgs(schema.items, v, `${path}[${i}]`)));
  }
  if (is.object(value) && type === 'object') {
    const props = schema.properties || {};
    for (const key of schema.required || [])
      if (!(key in value)) errors.push(`${path}.${key}: required`);
    for (const [key, v] of Object.entries(value)) {
      if (key in props) errors.push(...validateArgs(props[key], v, `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${key}: unknown property`);
    }
  }
  return errors;
}

function describe(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}
