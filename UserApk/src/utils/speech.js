import { NativeModules, NativeEventEmitter, PermissionsAndroid, Platform } from 'react-native';

/**
 * Voice search on top of the phone's own speech recogniser (android/.../SpeechSearchModule.kt).
 * Languages: 'en-IN' (English, Indian accent) and 'hi-IN' (Hindi). Whether a language works offline or at all is up to the phone.
 */
export const LOCALES = [
  { id: 'en-IN', label: 'English' },
  { id: 'hi-IN', label: 'हिन्दी' },
];

const Native = NativeModules.SpeechSearch;
export const speechSupported = () => Platform.OS === 'android' && !!Native;

/** Android's SpeechRecognizer error codes, as something the customer can act on. `kind` drives what the sheet offers next. */
export function speechErrorFor(code) {
  switch (code) {
    case 1: // network timeout
    case 2: // network
    case 4: // server
      return { kind: 'network', message: 'Could not reach the speech service. Check your internet and try again.' };
    case 3:
      return { kind: 'audio', message: 'The microphone could not be used. Close other apps that use it and try again.' };
    case 5:
      return { kind: 'cancelled', message: '' };
    case 6: // nothing was said
    case 7: // nothing understood (phones report plain silence this way too)
      return { kind: 'nomatch', message: 'I did not catch that. Tap Try again and say it a little louder, like “paneer tikka”.' };
    case 8:
      return { kind: 'busy', message: 'Voice search is busy. Wait a moment and try again.' };
    case 9:
      return { kind: 'permission', message: 'Microphone permission is needed for voice search.' };
    default:
      return { kind: 'failed', message: 'Voice search did not work. You can try again or type instead.' };
  }
}

/** 'granted' | 'denied' (asked, said no) | 'blocked' (said "don't ask again": only Settings can fix it). */
export async function micAlreadyGranted() {
  if (Platform.OS !== 'android') return true;
  return PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
}

export async function ensureMicPermission() {
  if (Platform.OS !== 'android') return 'granted';
  const p = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;
  if (await PermissionsAndroid.check(p)) return 'granted';
  // no rationale dialog here: our own themed sheet (VoiceSearchSheet "primer") explains it before this system prompt
  const r = await PermissionsAndroid.request(p);
  if (r === PermissionsAndroid.RESULTS.GRANTED) return 'granted';
  return r === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN ? 'blocked' : 'denied';
}

/**
 * One listening session. Handlers: onStart, onLevel(dB), onPartial(text), onResult(text), onError({ kind, message }), onEnd.
 * Returns { stop, cancel, off }: stop finishes and delivers what was heard, cancel drops it, off removes the listeners.
 */
export async function listen({ locale = 'en-IN', onStart, onLevel, onPartial, onResult, onError, onEnd }) {
  if (!speechSupported()) throw new Error('Voice search is not available on this phone.');
  const bus = new NativeEventEmitter(Native);
  const subs = [
    bus.addListener('speechStart', () => onStart?.()),
    bus.addListener('speechLevel', e => onLevel?.(e?.level ?? 0)),
    bus.addListener('speechPartial', e => onPartial?.(e?.text || '')),
    bus.addListener('speechResults', e => onResult?.((e?.text || '').trim())),
    bus.addListener('speechError', e => onError?.(speechErrorFor(e?.code))),
    bus.addListener('speechEnd', () => onEnd?.()),
  ];
  const off = () => subs.forEach(s => s.remove());
  try {
    await Native.start(locale);
  } catch (e) {
    off();
    throw e;
  }
  return {
    stop: () => Native.stop(),
    cancel: () => {
      off();
      Native.cancel();
    },
    off,
  };
}
