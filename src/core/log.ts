export interface Logger {
  info(line: string): void;
  warn(line: string): void;
  error(line: string): void;
}

/** Progress and diagnostics go to stderr so `--json` output on stdout stays clean. */
export function stderrLogger(prefix = ''): Logger {
  const p = prefix ? `[${prefix}] ` : '';
  return {
    info: (line) => process.stderr.write(`${p}${line}\n`),
    warn: (line) => process.stderr.write(`${p}warning: ${line}\n`),
    error: (line) => process.stderr.write(`${p}error: ${line}\n`),
  };
}

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };
