// Cuts the piece of a generated rules source that a repair is about, and puts the
// fixed piece back. The source is only parsed here, never executed.
import { SyntaxKind, type Node, type SourceFile } from "typescript/ast";
import { inspectSource, type TypesOptions } from "../gates/types.js";

export interface Snippet {
  start: number;
  end: number;
  code: string;
  /** A property of an object literal: its replacement takes no trailing comma. */
  member: boolean;
}

export interface Located {
  snippet: Snippet | null;
  /** The interfaces and type aliases of the source, so that a fix can use them. */
  types: string[];
}

/** A rules function as the gates name it (`view`, `apply:play`), or a line number. */
export type Target = string | number;

type Loose = Node & {
  name?: Node & { text?: string };
  text?: string;
  initializer?: Loose;
  properties?: Iterable<Loose>;
  declarationList?: { declarations: Iterable<Loose> };
};

interface Unit {
  node: Loose;
  member: boolean;
}

const lineOf = (text: string, position: number): number => text.slice(0, position).split("\n").length;

/** The object literal that `node` is or holds. */
const objectOf = (node: Loose | undefined): Loose | undefined => {
  if (node?.kind === SyntaxKind.ObjectLiteralExpression) return node;
  return node?.initializer?.kind === SyntaxKind.ObjectLiteralExpression ? node.initializer : undefined;
};

const property = (object: Loose | undefined, name: string): Loose | undefined =>
  [...(object?.properties ?? [])].find((p) => p.name?.text === name);

function find(file: SourceFile, target: Target): Unit | null {
  const statements = [...file.statements] as Loose[];
  const declarations = statements.flatMap((statement) => [
    ...(statement.declarationList?.declarations ?? [statement]),
  ]) as Loose[];
  const declared = (name: string | undefined) => {
    const i = declarations.findIndex((d) => d.name?.text === name);
    if (i < 0) return undefined;
    return statements.find((s) => s.pos <= declarations[i]!.pos && s.end >= declarations[i]!.end);
  };
  const rules = objectOf(declarations.find((d) => d.name?.text === "rules"));

  if (typeof target === "string") {
    const [kind, frame] = target.split(":") as [string, string | undefined];
    const found =
      frame === undefined
        ? property(rules, kind)
        : property(objectOf(property(objectOf(property(rules, "frames")), frame)), kind);
    if (!found) return null;
    // `view`, or `view: playerView`, may only name a top-level function.
    const reference =
      found.kind === SyntaxKind.ShorthandPropertyAssignment
        ? found.name?.text
        : found.initializer?.kind === SyntaxKind.Identifier
          ? found.initializer.text
          : undefined;
    const statement = reference ? declared(reference) : undefined;
    return statement ? { node: statement, member: false } : { node: found, member: true };
  }

  const covers = (node: Loose) => lineOf(file.text, node.getStart(file)) <= target && lineOf(file.text, node.end) >= target;
  const statement = statements.find(covers);
  if (!statement) return null;
  // Inside `rules`, narrow down to the innermost function.
  let unit: Unit = { node: statement, member: false };
  let object = statement.declarationList ? objectOf([...statement.declarationList.declarations][0] as Loose) : undefined;
  const isRules = object !== undefined && object === rules;
  for (let depth = 0; isRules && depth < 3; depth++) {
    const inner = [...(object?.properties ?? [])].find(covers);
    if (!inner) break;
    unit = { node: inner, member: true };
    object = objectOf(inner);
  }
  return unit;
}

/** The snippet for the first target that exists in the source. */
export function locate(source: string, targets: readonly Target[], options: TypesOptions = {}): Promise<Located> {
  const inspect = (file: SourceFile): Located => {
    const types = ([...file.statements] as Loose[])
      .filter((s) => s.kind === SyntaxKind.InterfaceDeclaration || s.kind === SyntaxKind.TypeAliasDeclaration)
      .map((s) => file.text.slice(s.getStart(file), s.end));
    for (const target of targets) {
      const unit = find(file, target);
      if (!unit) continue;
      const start = unit.node.getStart(file);
      const end = unit.node.end;
      return { snippet: { start, end, code: file.text.slice(start, end), member: unit.member }, types };
    }
    return { snippet: null, types };
  };
  return inspectSource(source, inspect, options);
}

/** The source with the snippet replaced and `helpers` added before `rules`. */
export function splice(source: string, snippet: Snippet, code: string, helpers = ""): string {
  const replacement = snippet.member ? code.trim().replace(/,$/, "") : code.trim();
  const result = source.slice(0, snippet.start) + replacement + source.slice(snippet.end);
  if (!helpers.trim()) return result;
  const at = result.search(/^(export\s+)?const\s+rules\b/m);
  const position = at < 0 ? result.length : at;
  return `${result.slice(0, position)}${helpers.trim()}\n\n${result.slice(position)}`;
}
