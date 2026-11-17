import React from 'react';
// @ts-ignore
globalThis.React = React;
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CodingPage } from '../pages/workspace/Coding';
import { Workspace } from '../components/WorkspaceShell';

// Mock localStorage
const store = new Map<string, string>();
const mockLocalStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => store.set(key, String(value)),
  removeItem: (key: string) => store.delete(key),
  clear: () => store.clear(),
  get length() { return store.size; },
  key: (index: number) => Array.from(store.keys())[index] ?? null,
};
vi.stubGlobal('localStorage', mockLocalStorage);

const mockWindow = {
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
  innerWidth: 1440,
  innerHeight: 900,
  visualViewport: { height: 900 },
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
};
vi.stubGlobal('window', mockWindow);

vi.mock('../desktop/use-runtime', () => ({
  useDesktopRuntime: () => ({
    runtime: null,
    desktop: null,
    isNative: false,
    checking: false,
    refresh: vi.fn(),
  }),
}));

vi.mock('../pwa/use-browser-companion', () => ({
  useBrowserCompanion: () => ({
    api: null,
    connected: false,
    checking: false,
  }),
}));

vi.mock('../hooks/use-prefs', () => ({
  usePrefs: () => ({
    prefs: {
      model: 'v1-fast',
      mode: 'standard',
      theme: 'Dark',
      sidebarCollapsed: false,
      workspaceMode: 'standard',
      recentCommands: [],
      enterToSend: true,
      historyPinnedFirst: true,
      wallpaper: 'none',
      homeSections: { projects: true, conversations: true, items: true },
      homeDensity: 'comfortable',
    },
    save: vi.fn(),
  }),
  useCaps: () => ({
    caps: [{ id: 'v1-fast', available: true, name: 'Ayatrisya Fast' }],
  }),
}));

vi.mock('@/integrations/firebase/AuthProvider', () => ({
  useAuth: () => ({
    user: { uid: 'u1', email: 'user@example.com', displayName: 'Ayatrisya User' },
    guest: false,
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

const mockData: any = [];
mockData.conversations = 0;
mockData.projects = 0;
mockData.items = 0;
mockData.attachments = 0;
mockData.persistent = true;

vi.mock('@/storage/hooks', () => ({
  useLocalQuery: () => ({
    data: mockData,
    loading: false,
  }),
}));

vi.mock('@/storage/repository', () => ({
  repository: {
    listConversations: vi.fn().mockResolvedValue([]),
    stats: vi.fn().mockResolvedValue({ totalNotes: 0, totalFiles: 0, totalConversations: 0 }),
    listProjects: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../ai/client', () => ({
  modelClient: {
    send: vi.fn(),
  },
}));

describe('Coding Workspace — Web-Only Desktop Guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders "This is only for desktop. Please download desktop to use Coding." when accessed in the web browser', () => {
    const notify = vi.fn();
    const html = renderToStaticMarkup(<CodingPage notify={notify} />);

    // Verify presence of clear desktop requirement message
    expect(html).toContain('This is only for desktop');
    expect(html).toContain('Please download desktop to use Coding.');
    expect(html).toContain('Desktop Only');

    // Verify presence of download action
    expect(html).toContain('href="/desktop"');
    expect(html).toContain('Download Desktop');

    // Verify presence of Canvas Web IDE alternative
    expect(html).toContain('Open Canvas Web IDE Instead');
    expect(html).toContain('coding-web-only-notice');
  });

  it('displays Desktop badge and hint on Coding link in Workspace navigation when running in web mode', () => {
    const html = renderToStaticMarkup(<Workspace />);
    expect(html).toContain('href="/workspace/coding"');
    expect(html).toContain('title="This is only for desktop. Please download desktop to use Coding."');
    expect(html).toContain('Desktop');
  });
});
