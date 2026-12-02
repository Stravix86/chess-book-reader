import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { SplashScreen } from '@capacitor/splash-screen';
import { goBack } from './back';

/** Running inside the Android app (Capacitor), not a browser. */
export const isNative = Capacitor.isNativePlatform();

const ignore = () => {
  /* a plugin missing from an older build of the app: carry on without it */
};

/** Set up the app's native behaviour (called once at start-up). */
export function initNative() {
  if (!isNative) return;
  document.documentElement.classList.add('native');
  // back closes what's open, then leaves the book; from the library it backgrounds the
  // app (as Android apps do), keeping its state
  App.addListener('backButton', () => {
    if (!goBack()) App.minimizeApp().catch(ignore);
  }).catch(ignore);
}

/** The first screen is drawn: let the launch screen go (it waits for this, so there's no blank flash). */
export function appReady() {
  if (!isNative) return;
  requestAnimationFrame(() => requestAnimationFrame(() => SplashScreen.hide({ fadeOutDuration: 180 }).catch(ignore)));
}

/** Status and navigation bar icons that stay readable on the app's theme. */
export function setSystemBars(dark: boolean) {
  if (!isNative) return;
  SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(ignore);
}

/** A light tick, as Android gives when something snaps into place. */
export function tick() {
  if (!isNative) return;
  Haptics.impact({ style: ImpactStyle.Light }).catch(ignore);
}
