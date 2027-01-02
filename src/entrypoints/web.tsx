// Web.exe entry: engine + gateway + Web frontend resources. No CLI surface.
// - no args (double click): start/reuse the embedded gateway and open Web once, no terminal.
// - --gateway ...: run the gateway host in foreground (used by detached gateway spawn).
// - --session-id/--resume ... (only when spawned by the gateway, FLOIRA_GATEWAY set):
//   internal background session engine for a Web session; no CLI flags/subcommands.
import { feature } from 'bun:bundle';
import pkg from '../../package.json';

if (typeof MACRO === 'undefined') {
  (globalThis as any).MACRO = {
    VERSION: pkg.version,
    BUILD_TIME: new Date().toISOString(),
    PACKAGE_URL: 'claude-code-source-snapshot',
    FEEDBACK_CHANNEL: 'github',
  };
}

process.env.COREPACK_ENABLE_AUTO_PIN = '0';

// Web.exe 保持 console 子系统以便被网关以 TTY 会话入口拉起；普通双击（无参数）立即隐藏自身控制台窗口。
async function hideOwnConsole(): Promise<void> {
  try {
    const ffi = await import('bun:ffi');
    const kernel32 = ffi.dlopen('kernel32.dll', {
      GetConsoleWindow: { args: [], returns: ffi.FFIType.ptr },
    });
    const hwnd = kernel32.symbols.GetConsoleWindow();
    if (!hwnd) return;
    const user32 = ffi.dlopen('user32.dll', {
      ShowWindow: { args: [ffi.FFIType.ptr, ffi.FFIType.i32], returns: ffi.FFIType.bool },
    });
    user32.symbols.ShowWindow(hwnd, 0);
  } catch {
    /* 非 Windows 或无控制台时忽略 */
  }
}

// Core 会话执行入口（内部）：网关以 `--session-worker <会话参数>` 拉起，无终端窗口。
async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (!feature('WEB_CONSOLE')) {
    return;
  }
  if (args.length === 0) {
    await hideOwnConsole();
    console.log = () => {};
    console.warn = () => {};
    console.error = () => {};
    const { launchWeb } = await import('../utils/webLauncher.js');
    process.exit(await launchWeb());
  }
  if (args[0] === '--gateway') {
    const { runGateway } = await import('../utils/gatewayHost.js');
    process.exit(await runGateway(args.slice(1)));
  }
  // 后台会话 worker：仅接受网关显式拉起（FLOIRA_GATEWAY），移除内部旗标后进入同一 Core 会话执行。
  if (process.env.FLOIRA_GATEWAY && args[0] === '--session-worker') {
    process.env.FLORIA_SESSION_WORKER = '1';
    process.argv = [process.argv[0]!, process.argv[1]!, ...args.slice(1)];
    // 无终端界面的 Core 执行：输出流丢弃、输入永不结束的伪 TTY，不渲染可见 TUI。
    const { Readable, Writable } = await import('node:stream');
    const sink = new Writable({
      write(_chunk, _encoding, callback) { callback() },
    }) as Writable & { isTTY?: boolean; columns?: number; rows?: number; setRawMode?: (mode: boolean) => void };
    sink.isTTY = true;
    sink.columns = 120;
    sink.rows = 40;
    sink.setRawMode = () => {};
    try {
      Object.defineProperty(process, 'stdout', { value: sink, configurable: true, writable: true });
    } catch {
      (process as { stdout: unknown }).stdout = sink;
    }
    const fakeStdin = new Readable({
      read() {},
    }) as Readable & {
      isTTY?: boolean; columns?: number; rows?: number; setRawMode?: (mode: boolean) => void;
      ref?: () => void; unref?: () => void;
    };
    fakeStdin.isTTY = true;
    fakeStdin.columns = 120;
    fakeStdin.rows = 40;
    fakeStdin.setRawMode = () => {};
    fakeStdin.ref = () => {};
    fakeStdin.unref = () => {};
    try {
      Object.defineProperty(process, 'stdin', { value: fakeStdin, configurable: true, writable: true });
    } catch {
      (process as { stdin: unknown }).stdin = fakeStdin;
    }
    process.on('uncaughtException', error => {
      try { process.stderr.write('worker uncaught: ' + ((error as Error)?.stack || String(error)) + '\n') } catch { /* ignore */ }
    });
    process.on('unhandledRejection', error => {
      try { process.stderr.write('worker rejection: ' + ((error as Error)?.stack || String(error)) + '\n') } catch { /* ignore */ }
    });
    const { startCapturingEarlyInput } = await import('../utils/earlyInput.js');
    startCapturingEarlyInput();
    const { main: engineMain } = await import('../main.js');
    await engineMain();
    return;
  }
  // Web.exe 不提供 CLI 入口（--print/--version/子命令等一律拒绝）。
  process.exit(1);
}

void main();
