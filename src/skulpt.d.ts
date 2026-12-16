/** Skulpt грузится обычными <script> из /vendor/skulpt (UMD, не ES-модуль) —
 * поэтому здесь только минимальные типы для того, чем мы пользуемся, не
 * полное покрытие API. */
declare const Sk: {
  configure(opts: {
    output?: (text: string) => void;
    inputfun?: (prompt: string) => string | Promise<string>;
    inputfunTakesPrompt?: boolean;
    read?: (filename: string) => string;
    __future__?: unknown;
    execLimit?: number | null;
    yieldLimit?: number;
  }): void;
  python3: unknown;
  builtins: Record<string, unknown>;
  builtin: {
    func: new (fn: (...args: unknown[]) => unknown) => unknown;
    float_: new (value: number) => unknown;
    str: new (value: string) => unknown;
    none: { none$: unknown };
  };
  ffi: { remapToJs(value: unknown): unknown };
  builtinFiles?: { files: Record<string, string> };
  TurtleGraphics?: { target: string; width?: number; height?: number };
  importMainWithBody(name: string, dumpJS: boolean, body: string, canSuspend: boolean): unknown;
  misceval: {
    asyncToPromise(fn: () => unknown): Promise<unknown>;
    promiseToSuspension(promise: Promise<unknown>): unknown;
  };
};
