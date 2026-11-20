/* Designed (HTML) email, shown the full width of the reading area like a web page, the way iCloud Mail
   shows it: a white page, the sender's own layout inside, links opening in a new tab.
   The email runs in a sealed frame: no scripts, no forms, and (when Privacy & Security says so)
   no pictures loaded from outside. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Message, Person } from './types';
import { displayName } from './util';
import { brandLogoSvg } from './SenderAvatar';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const BASE_CSS = `
html,body{margin:0;padding:0;background:#ffffff;color:#1d1d1f}
body{padding:20px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;overflow-wrap:anywhere}
img{max-width:100%;height:auto}
table{max-width:100%}
a{color:#0a66d8}
.mbx-blocked{display:inline-block;min-width:24px;min-height:16px;padding:2px 6px;border:1px dashed #c7c7cc;border-radius:4px;color:#8e8e93;font-size:12px}
`;

/* Turns any email's HTML into a safe page for the frame. */
function safePage(html: string, loadRemote: boolean): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,iframe,frame,frameset,object,embed,applet,meta[http-equiv],link[rel=import],base').forEach((n) => n.remove());
  doc.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) {
      const v = a.value.trim().toLowerCase();
      if (a.name.startsWith('on') || ((a.name === 'href' || a.name === 'src' || a.name === 'action') && v.startsWith('javascript:'))) el.removeAttribute(a.name);
    }
  });
  if (!loadRemote) {
    doc.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src') || '';
      if (/^(https?:)?\/\//i.test(src)) {
        const span = doc.createElement('span');
        span.className = 'mbx-blocked';
        span.textContent = img.getAttribute('alt') || 'Picture';
        img.replaceWith(span);
      }
    });
    doc.querySelectorAll('[style*="url("]').forEach((el) => el.setAttribute('style', (el.getAttribute('style') || '').replace(/url\([^)]*\)/gi, 'none')));
    doc.querySelectorAll('link[rel~="stylesheet"]').forEach((n) => n.remove());
  }
  const head = doc.head;
  const csp = doc.createElement('meta');
  csp.setAttribute('http-equiv', 'Content-Security-Policy');
  csp.setAttribute('content', `default-src 'none'; style-src 'unsafe-inline' ${loadRemote ? 'https: http:' : ''}; img-src data: blob: 'self' ${loadRemote ? 'https: http:' : ''}; font-src data: ${loadRemote ? 'https:' : ''}; media-src data: ${loadRemote ? 'https:' : ''}`);
  head.prepend(csp);
  const base = doc.createElement('base');
  base.setAttribute('target', '_blank');
  head.append(base);
  const style = doc.createElement('style');
  style.textContent = BASE_CSS;
  head.prepend(style);
  return '<!doctype html>' + doc.documentElement.outerHTML;
}

/* A designed email for the sample companies: logo, heading, greeting, message and a grey footer. */
export function designedMail(m: Message, brand: string, me: Person, myName: string): string {
  const logo = brandLogoSvg(m.from.email, 76) ?? '';
  const company = displayName(m.from);
  const paragraphs = m.body
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const greeting = /^(hi|hello|hey|dear)\b/i.test(paragraphs[0] || '') ? paragraphs.shift()! : `Hello ${myName.split(' ')[0] || 'there'},`;
  const year = new Date(m.date).getFullYear();
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="padding:20px;background:#ffffff">
<div style="max-width:100%;margin:0 auto;background:#ffffff;border-radius:12px;box-shadow:0 2px 10px rgba(0,0,0,.10);overflow:hidden;font-family:Helvetica,Arial,sans-serif">
  <div style="padding:40px 32px 36px;text-align:center">
    <div style="display:flex;align-items:center;justify-content:center;gap:18px;margin-bottom:28px">
      ${logo}
      <span style="font-size:22px;font-weight:700;color:${brand};letter-spacing:-.01em">${esc(company)}</span>
    </div>
    <h1 style="margin:0 0 30px;font-size:24px;line-height:1.3;color:#2c3e50;font-weight:700">${esc(m.subject || company)}</h1>
    <p style="margin:0 0 18px;font-size:16px;color:#2c3e50">${esc(greeting)}</p>
    ${paragraphs.map((p) => `<p style="margin:0 auto 14px;max-width:820px;font-size:16px;line-height:1.6;color:#34495e">${esc(p).replace(/\n/g, '<br>')}</p>`).join('\n    ')}
  </div>
  <div style="padding:22px 32px;background:#f8f9fa;border-top:1px solid #e9ecef;text-align:center;font-size:13px;color:#6c757d;line-height:1.6">
    &copy; ${year} ${esc(company)}. All rights reserved.<br>
    This email was sent to ${esc(me.email)}.
  </div>
</div>
</body></html>`;
}

export default function HtmlMail({ html, loadRemote }: { html: string; loadRemote: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(240);
  const page = useMemo(() => safePage(html, loadRemote), [html, loadRemote]);

  useEffect(() => {
    const f = frame.current;
    if (!f) return;
    let ro: ResizeObserver | null = null;
    const fit = () => {
      const d = f.contentDocument;
      if (!d?.documentElement) return;
      const h = Math.max(d.documentElement.scrollHeight, d.body?.scrollHeight || 0);
      setHeight((old) => (Math.abs(old - h) > 1 ? h : old));
    };
    const onLoad = () => {
      fit();
      const d = f.contentDocument;
      if (!d) return;
      d.querySelectorAll('img').forEach((img) => img.addEventListener('load', fit));
      if ('ResizeObserver' in window && d.body) {
        ro = new ResizeObserver(fit);
        ro.observe(d.body);
      }
    };
    f.addEventListener('load', onLoad);
    if (f.contentDocument?.readyState === 'complete') onLoad();
    window.addEventListener('resize', fit);
    return () => {
      f.removeEventListener('load', onLoad);
      window.removeEventListener('resize', fit);
      ro?.disconnect();
    };
  }, [page]);

  return (
    <div className="html-page">
      <iframe
        ref={frame}
        className="html-frame"
        title="Message content"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={page}
        style={{ height }}
      />
    </div>
  );
}
