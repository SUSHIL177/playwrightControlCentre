/// <reference types="vite/client" />
import type { ControlCenterAPI } from '../preload/index';

declare global {
  interface Window {
    pwControlCenter: ControlCenterAPI;
    /**
     * Set by the browser bridge in main.tsx when the SPA runs in a real browser (bridge on
     * :17890, hosted multi-user instance, public tunnel, or the Vite dev server). The Electron
     * renderer never sets it — its window.pwControlCenter is the preload IPC bridge.
     */
    __PACC_BROWSER_SHELL__?: boolean;
  }
}
