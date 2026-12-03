// The library behind the CLI: compare and report from code, or define a capture config.

export { capture, type CaptureOptions, type CaptureResult } from './capture/capture.ts';
export { type AffectedPages, changedPages, pagesReachedBy } from './capture/changed.ts';
export {
  type Category,
  type Comparison,
  type CompareOptions,
  compareTrees,
  DEFAULT_COMPARE_OPTIONS,
  type Entry,
  type Totals,
} from './compare/compare.ts';
export {
  type BrowserType,
  type CaptureConfig,
  type ChangedConfig,
  defineConfig,
  type DockerHost,
  pagesTagged,
  type HookContext,
  type MatrixBrowser,
  type MatrixConfig,
  type PageConfig,
  type RemoteHost,
  type StabilizeConfig,
  type StateConfig,
} from './config.ts';
export { connectBrowser } from './matrix/hosts/host.ts';
export { startParallelsTask } from './matrix/hosts/remote.ts';
export { diffPair, type DiffResult, loadPng, type RgbaImage } from './compare/image.ts';
export {
  DEFAULT_REPORT_OPTIONS,
  type ReportOptions,
  type ReportResult,
  type ReportSummary,
  writeMatrixReport,
  writeReport,
} from './report/report.ts';
export {
  captureMatrix,
  type MatrixOptions,
  type MatrixResult,
  type MatrixRun,
  probeMatrix,
  type ProbeResult,
} from './matrix/matrix.ts';
export type { Manifest, ShotRecord, TreeMode } from './shared/tree.ts';
