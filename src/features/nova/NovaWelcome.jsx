import { capabilitiesFor } from './capabilities';

/**
 * The first open — 021Fixes / 05 (owner 8, 29). Once per browser. The one
 * place the provider is named, as a privacy fact, and it says plainly what
 * is kept (gap samples and "doesn't match" reports store the masked
 * question).
 */
export const WELCOME_KEY = 'nova:welcomed:v1';
export const SHIPPED = 'A';
export const WELCOME_TEXT = "I'm an AI assistant: your questions are answered by Cloudflare's AI and aren't used for training. A question I can't answer is kept, with numbers and codes removed, so the answer can be added. I can make mistakes, so check anything important.";

export function welcomed() {
  try { return localStorage.getItem(WELCOME_KEY) === '1'; } catch { return true; }
}

export default function NovaWelcome({ plan, flags, onDone }) {
  const caps = capabilitiesFor({ plan, flags, shipped: SHIPPED, lang: 'en' });
  const done = () => {
    try { localStorage.setItem(WELCOME_KEY, '1'); } catch { /* blocked storage: shown again next time */ }
    onDone();
  };
  return (
    <div className="nova-welcome">
      <img src="/nova/nova-128.webp" alt="" width="64" height="64" />
      <h2 className="nova-welcome-title">Hi, I&apos;m Nova!</h2>
      <p>I can:</p>
      <ul>
        {caps.map((c) => <li key={c}>{c.charAt(0).toUpperCase() + c.slice(1)}.</li>)}
      </ul>
      <p className="nova-welcome-small">{WELCOME_TEXT}</p>
      <button type="button" className="btn btn-primary w-100" onClick={done}>OK</button>
    </div>
  );
}
