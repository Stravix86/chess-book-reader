import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';

/** Running inside the Android app (Capacitor), not a browser. */
export const isNative = Capacitor.isNativePlatform();

/** Status and navigation bar icons that stay readable on the app's theme. */
export function setSystemBars(dark: boolean) {
  if (!isNative) return;
  SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {
    /* an older WebView shell without the plugin: the bars keep the system's style */
  });
}
