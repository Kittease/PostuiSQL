import type { ValueOutput } from "../core/type-registry.ts"

/** Whether the values are numbers, with or without decimals. */
export function isNumber(output: ValueOutput): boolean {
  return output === "whole-number" || output === "number"
}

/** Whether the text is a number in JSON, and so in SQL: `NaN` and `Infinity` are not. */
export function isNumberText(text: string): boolean {
  return /^-?(0|[1-9]\d*)(\.\d+)?(e[+-]?\d+)?$/i.test(text)
}
