// Finds what a game card still lacks. Plain code, no model: the rules, their order and
// the Polish question hints live in elicit/checklist.json.
import { readFileSync } from "node:fs";
import { FIELD_NAMES } from "./card.js";
import type { FieldName, GameCard } from "./card.js";

export type ChecklistRule = { id: string; hint: string } & (
  | /** The field has a value from any source. */ { check: "filled"; field: FieldName }
  | /** The list field has at least `min` items. */ { check: "minItems"; field: FieldName; min: number }
  | /** At least `min` scenarios are confirmed. */ { check: "confirmedScenarios"; min: number }
);

export interface Gap {
  /** Rule id. */
  id: string;
  /** The card field to ask about, or "scenarios". */
  field: FieldName | "scenarios";
  /** Polish hint for the question. */
  hint: string;
}

// Resolved from dist/src/elicit/.
const DEFAULT_FILE = new URL("../../../elicit/checklist.json", import.meta.url);

/** Reads the rules; their order in the file is the order of the gaps. */
export function loadChecklist(file: URL | string = DEFAULT_FILE): ChecklistRule[] {
  const rules = JSON.parse(readFileSync(file, "utf8")) as ChecklistRule[];
  for (const rule of rules) {
    const known =
      rule.check === "confirmedScenarios" ||
      ((rule.check === "filled" || rule.check === "minItems") && FIELD_NAMES.includes(rule.field));
    const counted = rule.check === "filled" || Number.isInteger(rule.min);
    if (!rule.id || !rule.hint || !known || !counted) throw new Error(`bad checklist rule: ${JSON.stringify(rule)}`);
  }
  return rules;
}

function satisfied(card: GameCard, rule: ChecklistRule): boolean {
  if (rule.check === "confirmedScenarios") return card.scenarios.filter((s) => s.confirmed).length >= rule.min;
  const { source, value } = card.fields[rule.field];
  if (source === "empty") return false;
  return rule.check === "filled" || (Array.isArray(value) && value.length >= rule.min);
}

/** Unmet rules, most important first. */
export function findGaps(card: GameCard, rules: ChecklistRule[] = loadChecklist()): Gap[] {
  return rules
    .filter((rule) => !satisfied(card, rule))
    .map((rule) => ({
      id: rule.id,
      field: rule.check === "confirmedScenarios" ? "scenarios" : rule.field,
      hint: rule.hint,
    }));
}
