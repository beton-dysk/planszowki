// Type gate: checks one untrusted rules source against the contract in src/core/types.ts.
// The compiler runs on a sealed file system that holds only the source, the contract
// and the ES library. The source is parsed and checked, never executed.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SyntaxKind, type Node, type SourceFile } from "typescript/ast";
import { API, ModuleKind, ModuleResolutionKind, ScriptTarget, type Diagnostic } from "typescript/async";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";

const MAX_LINES = 5;
const MAX_LINE_LENGTH = 300;
const MAX_SOURCE_LENGTH = 200_000;
/** Far above a normal run of a few seconds, also on a busy NAS. */
export const TYPES_TIMEOUT_MS = 120_000;

export interface TypesOptions {
  /** Deadline of one compiler run. */
  timeoutMs?: number;
}

/** The compiler did not answer in time. Recognised by name, which survives a worker thread. */
export class TypeCheckTimeout extends Error {
  override name = "TypeCheckTimeout";
}

/** The same place in the virtual tree as src/games/<id>/rules.ts has in the real one. */
const SOURCE_PATH = "/gate/games/candidate/rules.ts";
const CONTRACT_PATH = "/gate/core/types.ts";
const CONTRACT_SPECIFIER = "../../core/types.js";

// Resolves from both src/gates and dist/src/gates; the image ships the .ts file.
const contractFile = ["../core/types.ts", "../../../src/core/types.ts"];

function readContract(): string {
  for (const relative of contractFile) {
    try {
      return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new Error("src/core/types.ts is missing");
}

/** The library directory of the native compiler binary. */
function libraryDirectory(): string {
  const require = createRequire(createRequire(import.meta.url).resolve("typescript/package.json"));
  const manifest = require.resolve(`@typescript/typescript-${process.platform}-${process.arch}/package.json`);
  return join(dirname(manifest), "lib");
}

/** Every file system request is answered here, so the compiler never reads the disk itself. */
function sealedFileSystem(files: Map<string, string>): FileSystemCallbacks {
  const libDir = libraryDirectory();
  const isLibrary = (path: string) =>
    dirname(path) === libDir && /^lib\.(es[a-z0-9.]*|decorators[a-z.]*)\.d\.ts$/.test(path.slice(libDir.length + 1));
  const directories = new Set([libDir]);
  for (const path of files.keys()) {
    for (let dir = dirname(path); !directories.has(dir); dir = dirname(dir)) directories.add(dir);
  }
  return {
    fileExists: (path: string) => files.has(path) || isLibrary(path),
    readFile: (path: string) => files.get(path) ?? (isLibrary(path) ? readFileSync(path, "utf8") : undefined),
    directoryExists: (path: string) => directories.has(path),
    getAccessibleEntries: () => ({ files: [], directories: [], symlinks: undefined }),
    realpath: serverFS.identity,
    stat: serverFS.fakeStat,
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };
}

const lineAt = (text: string, position: number): number => text.slice(0, position).split("\n").length;

/**
 * Rejects what could reach outside the contract or silence the compiler. The bundler reads
 * the real disk later, so this must not depend on the compiler reporting an unresolved name.
 */
function forbidden(file: SourceFile): string[] {
  const found: string[] = [];
  const report = (position: number, message: string) => found.push(`line ${lineAt(file.text, position)}: ${message}`);

  for (const match of file.text.matchAll(/@ts-(ignore|nocheck|expect-error)/g)) {
    report(match.index, `${match[0]} is not allowed`);
  }
  for (const reference of [...file.referencedFiles, ...file.typeReferenceDirectives, ...file.libReferenceDirectives]) {
    report(reference.pos, "reference directives are not allowed");
  }

  const onlyContract = `only "${CONTRACT_SPECIFIER}" may be imported`;
  const isContract = (node: Node | undefined) =>
    node?.kind === SyntaxKind.StringLiteral && (node as Node & { text: string }).text === CONTRACT_SPECIFIER;
  const visit = (node: Node): undefined => {
    const child = node as Node & { moduleSpecifier?: Node; expression?: Node; argument?: Node & { literal?: Node }; text?: string };
    const position = () => node.getStart(file);
    switch (node.kind) {
      case SyntaxKind.ImportDeclaration:
        if (!isContract(child.moduleSpecifier)) report(position(), onlyContract);
        break;
      case SyntaxKind.ExportDeclaration:
        if (child.moduleSpecifier && !isContract(child.moduleSpecifier)) report(position(), onlyContract);
        break;
      case SyntaxKind.ImportType:
        if (!isContract(child.argument?.literal)) report(position(), onlyContract);
        break;
      case SyntaxKind.ExternalModuleReference:
        report(position(), "require is not allowed");
        break;
      case SyntaxKind.CallExpression:
        if (child.expression?.kind === SyntaxKind.ImportKeyword) report(position(), "dynamic import is not allowed");
        break;
      case SyntaxKind.Identifier:
        if (child.text === "require") report(position(), "require is not allowed");
        break;
    }
    node.forEachChild(visit);
    return undefined;
  };
  file.forEachChild(visit);
  return found;
}

function describe(diagnostic: Diagnostic): string {
  const where =
    diagnostic.fileName === CONTRACT_PATH ? "core/types.ts " : diagnostic.fileName === SOURCE_PATH ? "" : "compiler ";
  const line = diagnostic.startPosition ? `line ${diagnostic.startPosition.line + 1}: ` : "";
  let text = diagnostic.text;
  for (let next = diagnostic.messageChain?.[0]; next; next = next.messageChain?.[0]) text += ` ${next.text}`;
  return `${where}${line}TS${diagnostic.code} ${text}`;
}

/** Compiler options of the gate. */
const OPTIONS = {
  target: ScriptTarget.ES2023,
  lib: ["es2023"],
  types: [],
  module: ModuleKind.ESNext,
  moduleResolution: ModuleResolutionKind.Bundler,
  strict: true,
  noUncheckedIndexedAccess: true,
  noUncheckedSideEffectImports: true,
  verbatimModuleSyntax: true,
  noEmit: true,
};

/** Runs `use` with a compiler on the sealed `files`; a compiler that hangs is killed. */
async function withCompiler<T>(
  files: Map<string, string>,
  { timeoutMs = TYPES_TIMEOUT_MS }: TypesOptions,
  use: (api: API) => Promise<T>,
): Promise<T> {
  const api = new API({ fs: sealedFileSystem(files), useCaseSensitiveFileNames: true });
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new TypeCheckTimeout(`the type check took over ${timeoutMs} ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([use(api), deadline]);
  } finally {
    clearTimeout(timer);
    if (timedOut) await kill(api);
    await api.close();
  }
}

/** Closing only ends the compiler's input, which a hung one never reads. */
async function kill(api: API): Promise<void> {
  // Internal fields of the TypeScript client; the public API has no way to stop the process.
  const { client } = api as unknown as { client: { connecting?: Promise<void>; process?: ChildProcess } };
  await client.connecting?.catch(() => undefined);
  client.process?.kill("SIGKILL");
}

/** Parses the source on the sealed file system and hands over its syntax tree. It is never executed. */
export async function inspectSource<T>(source: string, inspect: (file: SourceFile) => T, options: TypesOptions = {}): Promise<T> {
  return withCompiler(new Map([[SOURCE_PATH, source]]), options, async (api) => {
    const snapshot = await api.createSnapshot({
      createPrograms: [{ rootFiles: [SOURCE_PATH], compilerOptions: { ...OPTIONS, noLib: true } }],
    });
    const file = await snapshot.operation.createdPrograms![0]!.getSourceFile(SOURCE_PATH);
    if (!file) throw new Error("the compiler did not load the source");
    return inspect(file);
  });
}

/** Returns the first few problems as short lines; an empty list means the source passes. */
export async function checkTypes(source: string, options: TypesOptions = {}): Promise<string[]> {
  if (source.length > MAX_SOURCE_LENGTH) return [`the source is longer than ${MAX_SOURCE_LENGTH} characters`];
  const files = new Map([
    [SOURCE_PATH, source],
    [CONTRACT_PATH, readContract()],
  ]);
  return withCompiler(files, options, async (api) => {
    const snapshot = await api.createSnapshot({
      createPrograms: [
        {
          rootFiles: [SOURCE_PATH],
          compilerOptions: OPTIONS,
        },
      ],
    });
    const program = snapshot.operation.createdPrograms![0]!;
    const file = await program.getSourceFile(SOURCE_PATH);
    if (!file) throw new Error("the compiler did not load the source");
    let lines = forbidden(file);
    if (!lines.length) {
      const diagnostics = [
        ...(await program.getConfigFileParsingDiagnostics()),
        ...(await program.getProgramDiagnostics()),
        ...(await program.getGlobalDiagnostics()),
        ...(await program.getSyntacticDiagnostics()),
        ...(await program.getSemanticDiagnostics()),
      ];
      lines = diagnostics.map(describe);
    }
    return lines.slice(0, MAX_LINES).map((line) => line.slice(0, MAX_LINE_LENGTH));
  });
}
