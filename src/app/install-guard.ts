export interface InstallContext {
  readonly standalone: boolean;
  readonly allowBrowser: boolean;
}

export function detectStandalone(win: Window): boolean {
  if (win.matchMedia('(display-mode: standalone)').matches) {
    return true;
  }
  const nav = win.navigator;
  return 'standalone' in nav && nav.standalone === true;
}

export function canCreateVault(ctx: InstallContext): boolean {
  return ctx.standalone || ctx.allowBrowser;
}
