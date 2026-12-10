export {
  compileProject,
  DEFAULT_PLAYWRIGHT_VERSION,
  DEFAULT_TYPESCRIPT_VERSION,
  DEFAULT_NODE_TYPES_VERSION,
  type CompileProjectInput,
  type CompileResult,
  type CompileDiagnostic,
  type ElementInput,
} from "./compile.js";

export {
  buildSpecFile,
  buildElementsFile,
  collectFlowRefs,
  flowFunctionName,
  CodegenError,
  type BuildSpecOptions,
  type ResolvedElementInfo,
  type SpecBuildResult,
} from "./codegen.js";

export { locatorExpression, LocatorCodeError } from "./locatorCode.js";

export {
  RUNTIME_TS,
  fixturesIndexTemplate,
  generatedPackageJson,
  generatedReadme,
  generatedTsConfig,
  moduleStem,
  playwrightConfigTemplate,
  type FixtureRegistryEntry,
  type GeneratedPackageOptions,
  type PlaywrightConfigOptions,
} from "./templates.js";

export { canonicalJson, Code, hashCanonical, sha256, slugify, toIdentifier } from "./util.js";