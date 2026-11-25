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
  matchMedia: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
  innerWidth: 1920,
  innerHeight: 1080,
  visualViewport: { height: 1080 },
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
    user: { uid: 'u1', email: 'user@example.com', displayName: 'Ayatrisya User', emailVerified: true },
    guest: false,
    loading: false,
    configured: true,
    signOut: vi.fn(),
  }),
}));

vi.mock('wouter', () => ({
  useLocation: () => ['/workspace', vi.fn()],
  Link: ({ children, href, className, ...rest }: any) => (
    <a href={href} className={className} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@/ai/client', () => ({
  modelClient: {
    sendChat: vi.fn().mockResolvedValue({ text: 'Response from Ayatrisya AI' }),
    generateResponse: vi.fn().mockResolvedValue('AI response'),
  },
}));

describe('Ayatrisya Adaptive Responsive Layout & Fluid Width Architecture', () => {
  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
  });

  it('defines container-query fluid column and ultrawide prose line-length rules in index.css', () => {
    const cssPath = resolve(__dirname, '../index.css');
    const css = readFileSync(cssPath, 'utf8');

    expect(css).toContain('container-type:inline-size;');
    expect(css).toContain('container-name:chat-workspace;');
    expect(css).toContain('.chat-fluid-column');
    expect(css).toContain('clamp(280px,90cqi,1180px)');
    expect(css).toContain('clamp(280px,95cqi,1380px)');
    expect(css).toContain('@container chat-workspace (max-width: 640px)');
    expect(css).toContain('@container chat-workspace (min-width: 960px)');
    expect(css).toContain('max-width:78ch');
    expect(css).toContain('@media (max-height: 640px)');
  });

  it('renders ChatPage with fluid column classes and without fixed 820px/1060px width caps', () => {
    const html = renderToStaticMarkup(
      <ChatPage path="/workspace" goto={vi.fn()} notify={vi.fn()} />
    );

    expect(html).toContain('chat-page');
    expect(html).toContain('data-studio="false"');
    expect(html).toContain('chat-fluid-column');
    expect(html).not.toContain('max-w-[820px]');
    expect(html).not.toContain('max-w-[1060px]');
  });

  it('keeps Canvas workspace.css responsive across collapsed sidebars and short viewports', () => {
    const canvasCssPath = resolve(
      __dirname,
      '../../../Ayatrisya canvas/artifacts/ayatrisya-canvas-app/src/workspace.css'
    );
    const canvasCss = readFileSync(canvasCssPath, 'utf8');

    expect(canvasCss).toContain('.workspace-body[data-sidebar-collapsed="true"]');
    expect(canvasCss).toContain('minmax(280px, var(--canvas-agent-panel-percent, 34%))');
    expect(canvasCss).toContain('@media (max-height: 640px)');
  });
});
