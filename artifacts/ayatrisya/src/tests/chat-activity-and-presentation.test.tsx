import React from 'react';
// @ts-ignore
globalThis.React = React;
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ActivityIndicator,
  ACTIVITY_STATE_LABELS,
  type ActivityMachineSnapshot,
} from '@/components/chat/ActivityIndicator';

describe('Chat Activity State Machine & Compact ActivityIndicator', () => {
  it('A & E: renders idle as null and transitions to compact queued/thinking/generating/completed states without stale active cards', () => {
    const idleHtml = renderToStaticMarkup(
      <ActivityIndicator snapshot={{ state: 'idle', detail: '', history: [] }} />,
    );
    expect(idleHtml).toBe('');

    const queuedHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'queued',
          detail: 'Request queued',
          history: [{ state: 'queued', detail: 'Request queued', timestamp: 1000 }],
        }}
      />,
    );
    expect(queuedHtml).toContain('data-activity-state="queued"');
    expect(queuedHtml).toContain('Queued');

    const thinkingHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'thinking',
          detail: 'Reasoning started',
          history: [{ state: 'thinking', detail: 'Reasoning started', timestamp: 1200 }],
        }}
      />,
    );
    expect(thinkingHtml).toContain('data-activity-state="thinking"');
    expect(thinkingHtml).toContain('Thinking');
    expect(thinkingHtml).toContain('activity-neural-link');

    const generatingHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'generating',
          detail: 'Writing response',
          history: [{ state: 'generating', detail: 'Writing response', timestamp: 1500 }],
        }}
      />,
    );
    expect(generatingHtml).toContain('data-activity-state="generating"');
    expect(generatingHtml).toContain('Writing response');
    expect(generatingHtml).toContain('chat-activity-cursor');

    const completedHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'completed',
          detail: 'Response generated',
          history: [
            { state: 'thinking', detail: 'Reasoning started', timestamp: 1200 },
            { state: 'completed', detail: 'Response generated', timestamp: 1900 },
          ],
        }}
      />,
    );
    expect(completedHtml).toContain('data-activity-state="completed"');
    expect(completedHtml).toContain('chat-activity-completed');
    expect(completedHtml).not.toContain('activity-neural-link');
    expect(completedHtml).not.toContain('chat-activity-cursor');
  });

  it('B & C: renders distinct web search animation and real backend source count only when provided', () => {
    const searchingHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'searching',
          detail: 'Web search started',
          history: [{ state: 'searching', detail: 'Web search started', timestamp: 1000 }],
        }}
      />,
    );
    expect(searchingHtml).toContain('Searching the web');
    expect(searchingHtml).toContain('activity-glyph-searching');
    expect(searchingHtml).toContain('activity-search-beam');

    const readingWithCountHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'reading_sources',
          detail: '4 sources retrieved',
          sourceCount: 4,
          history: [
            { state: 'searching', detail: 'Web search started', timestamp: 1000 },
            { state: 'reading_sources', detail: '4 sources retrieved', sourceCount: 4, timestamp: 1200 },
          ],
        }}
      />,
    );
    expect(readingWithCountHtml).toContain('Reading sources · 4 sources');
    expect(readingWithCountHtml).toContain('activity-glyph-reading');
    expect(readingWithCountHtml).toContain('activity-doc-scan');

    const readingWithoutCountHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'reading_sources',
          detail: 'Processing references',
          history: [{ state: 'reading_sources', detail: 'Processing references', timestamp: 1200 }],
        }}
      />,
    );
    expect(readingWithoutCountHtml).toContain('Reading sources');
    expect(readingWithoutCountHtml).not.toContain('· ');
  });

  it('synthesizing and building states render distinct glyphs and real file counts', () => {
    const synthHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'synthesizing',
          detail: 'Sources analyzed',
          history: [{ state: 'synthesizing', detail: 'Sources analyzed', timestamp: 1000 }],
        }}
      />,
    );
    expect(synthHtml).toContain('Synthesizing response');
    expect(synthHtml).toContain('activity-glyph-synthesizing');

    const buildHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'building',
          detail: 'Opening generated file in Canvas IDE',
          fileCount: 2,
          history: [{ state: 'building', detail: 'Opening generated file in Canvas IDE', fileCount: 2, timestamp: 1000 }],
        }}
      />,
    );
    expect(buildHtml).toContain('Building your project · 2 files');
    expect(buildHtml).toContain('activity-glyph-building');
  });

  it('H: failed and cancelled states stop active animations and expose retry when failed', () => {
    const failedHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'failed',
          detail: 'Upstream connection failed',
          history: [{ state: 'failed', detail: 'Upstream connection failed', timestamp: 1000 }],
        }}
        onRetry={() => {}}
      />,
    );
    expect(failedHtml).toContain('data-activity-state="failed"');
    expect(failedHtml).toContain('button-activity-retry');
    expect(failedHtml).not.toContain('activity-search-beam');
    expect(failedHtml).not.toContain('activity-neural-link');

    const cancelledHtml = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'cancelled',
          detail: 'Generation stopped by user',
          history: [{ state: 'cancelled', detail: 'Generation stopped by user', timestamp: 1000 }],
        }}
      />,
    );
    expect(cancelledHtml).toContain('data-activity-state="cancelled"');
    expect(cancelledHtml).toContain('Cancelled');
  });

  it('J: respects reduced-motion mode and animationIntensity="none"', () => {
    const snap: ActivityMachineSnapshot = {
      state: 'searching',
      detail: 'Web search started',
      history: [{ state: 'searching', detail: 'Web search started', timestamp: 1000 }],
    };
    const html = renderToStaticMarkup(
      <ActivityIndicator snapshot={snap} reducedMotion={true} animationIntensity="none" />,
    );
    expect(html).toContain('is-reduced-motion');
    expect(html).not.toContain('activity-search-beam');
  });

  it('provides accessible screen-reader live region and complete label map for all 11 states', () => {
    const states: Array<keyof typeof ACTIVITY_STATE_LABELS> = [
      'idle',
      'queued',
      'thinking',
      'searching',
      'reading_sources',
      'synthesizing',
      'generating',
      'building',
      'completed',
      'failed',
      'cancelled',
    ];
    for (const s of states) {
      expect(typeof ACTIVITY_STATE_LABELS[s]).toBe('string');
      expect(ACTIVITY_STATE_LABELS[s].length).toBeGreaterThan(0);
    }
    const html = renderToStaticMarkup(
      <ActivityIndicator
        snapshot={{
          state: 'thinking',
          detail: 'Reasoning started',
          history: [{ state: 'thinking', detail: 'Reasoning started', timestamp: 1000 }],
        }}
      />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('data-testid="button-activity-history-toggle"');
  });
});
