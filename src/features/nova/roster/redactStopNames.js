/**
 * Words that are names AND ordinary words — 021Fixes / 06. On their own they
 * are only taken for a student when written as a name (a capital letter, not
 * at the start of a sentence): "what is the grace period" stays as it is.
 * A full name ("Grace Wanjiru") is always a student.
 */
export const STOP_NAMES = new Set([
  // English
  'grace', 'faith', 'hope', 'joy', 'mercy', 'patience', 'precious', 'gift', 'blessing', 'charity', 'peace',
  'will', 'mark', 'may', 'rose', 'june', 'april', 'august', 'sunday', 'prince', 'king', 'major', 'honest',
  'victor', 'goodluck', 'favour', 'favor', 'happy', 'lucky', 'sharp', 'brilliant', 'promise', 'trust',
  // Swahili
  'neema', 'imani', 'baraka', 'amani', 'furaha', 'zawadi', 'tumaini', 'upendo', 'bahati', 'rehema', 'pendo',
  'faraja', 'subira', 'hekima', 'tumaini', 'heri', 'jumamosi', 'jumapili',
]);

/** Never a student, whatever the roster says: plan names and Nova's own. */
export const NEVER_NAMES = new Set(['silver', 'gold', 'bronze', 'nova', 'mpesa', 'admin', 'staff', 'session', 'morning', 'evening']);
