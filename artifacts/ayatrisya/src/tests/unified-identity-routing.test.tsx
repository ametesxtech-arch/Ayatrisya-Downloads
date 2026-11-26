import React from 'react';
// @ts-ignore
globalThis.React = React;
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatPage } from '../pages/workspace/Chat';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => store.set(key, String(value)),
  removeItem: (key: string) => store.delete(key),
  clear: () => store.clear(),
  get length() { return store.size; },
  key: (index: number) => Array.from(store.keys())[index] ?? null,
});

vi.stubGlobal('window', {
  location: { search: '', pathname: '/workspace', hash: '' },
  matchMedia: vi.fn().mockImplementation(() => ({
    matches: false,
    media: '',
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
  innerWidth: 1280,
  innerHeight: 800,
  visualViewport: { height: 800 },
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  scrollTo: vi.fn(),
});

vi.mock('@/desktop/use-runtime', () => ({
  useDesktopRuntime: () => ({ desktop: null, checking: false, refresh: vi.fn() }),
}));

vi.mock('@/hooks/use-prefs', () => ({
  useCaps: () => ({ caps: [{ id: 'v1-fast', available: true, model: 'v1-fast', label: 'V1 Fast' }] }),
  usePrefs: () => ({
    prefs: {
      theme: 'dark',
      mode: 'Normal',
      model: 'v1-fast',
      sidebarCollapsed: false,
      workspaceMode: 'standard',
      homeSections: { projects: true, conversations: true, items: true },
      homeDensity: 'comfortable',
      recentCommands: [],
      enterToSend: true,
      historyPinnedFirst: true,
      logoIdle: false,
      wallpaper: 'none',
    },
    save: vi.fn(),
  }),
}));

vi.mock('@/integrations/firebase/AuthProvider', () => ({
  useAuth: () => ({
    user: { uid: 'u1', email: 'user@example.com', displayName: 'Niharika', emailVerified: true },
    guest: false,
    loading: false,
    configured: true,
    signOut: vi.fn(),
  }),
}));

vi.mock('wouter', () => ({
  useLocation: () => ['/workspace', vi.fn()],
  Link: ({ children, href, className, ...rest }: any) => (
    <a href={href} className={className} {...rest}>{children}</a>
  ),
}));

vi.mock('@/ai/client', () => ({
  modelClient: {
    sendChat: vi.fn().mockResolvedValue({ text: 'Response from Ayatrisya AI' }),
    generateResponse: vi.fn().mockResolvedValue('AI response'),
  },
}));

describe('Unified Ayatrisya Identity — No Exposed Provider or Fallback Labels', () => {
  beforeEach(() => {
    store.clear();
  });

  it('hides server-side context/token telemetry in standard mode and keeps Ayatrisya V1 Fast / V2 Best identity', () => {
    const html = renderToStaticMarkup(<ChatPage path="/workspace" goto={vi.fn()} notify={vi.fn()} />);
    expect(html.toLowerCase()).not.toContain('gemini-flash-lite');
    expect(html.toLowerCase()).not.toContain('(fallback)');
    expect(html).not.toContain('chat-context-telemetry');

    const chatSrc = readFileSync(resolve(__dirname, '../pages/workspace/Chat.tsx'), 'utf8');
    expect(chatSrc).toContain("prefs.workspaceMode === 'developer' && contextTelemetry");
    expect(chatSrc).toContain("prefs.model === 'v2-best' ? 'Ayatrisya V2 Best' : 'Ayatrisya V1 Fast'");
    expect(chatSrc).toContain('Ayatrisya is thinking...');
  });
});
