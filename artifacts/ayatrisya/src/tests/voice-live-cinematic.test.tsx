import React from 'react';
// @ts-ignore
globalThis.React = React;
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { VoiceOrbCanvas, type VoiceOrbState } from '@/components/voice/VoiceOrbCanvas';
import { createMicAnalyser, playVoiceCue } from '@/components/voice/voice-audio-fx';
import { AudioChunkPlayer, cleanTextForSpeech } from '@/components/voice/voice-utils';
import { SpeechToSpeechModal } from '@/components/voice/SpeechToSpeechModal';
import { VoiceStudioModal } from '@/components/voice/VoiceStudioModal';

vi.mock('@/hooks/use-prefs', () => ({
  usePrefs: () => ({
    prefs: {
      model: 'v1-fast',
      mode: 'Normal',
      reducedMotion: false,
      personalization: { enabled: false, useMemory: false },
    },
  }),
}));

describe('Ayatrisya Live Voice — Cinematic Orb, Audio Controller & Modal', () => {
  it('renders VoiceOrbCanvas across all lifecycle states and reducedMotion mode', () => {
    const states: VoiceOrbState[] = [
      'idle',
      'listening',
      'transcribing',
      'thinking',
      'generating_speech',
      'speaking',
      'reconnecting',
      'error',
    ];
    for (const s of states) {
      const html = renderToStaticMarkup(
        <VoiceOrbCanvas state={s} size={220} getAmplitude={() => 0.4} reducedMotion={s === 'idle'} />,
      );
      expect(html).toContain(`data-agent-state="${s}"`);
      expect(html).toContain('<canvas');
    }
  });

  it('renders SpeechToSpeechModal with live transcript, controls, and zero leaked pipeline/model names', () => {
    const html = renderToStaticMarkup(
      <SpeechToSpeechModal
        conversationId="conv-voice-1"
        history={[
          { role: 'user', content: 'Hello Ayatrisya' },
          { role: 'assistant', content: 'Hi! **How** can I help you today?' },
        ]}
        onNewMessage={async () => undefined}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('Ayatrisya Live Voice');
    expect(html).toContain('sts-live-transcript');
    expect(html).toContain('Hello Ayatrisya');
    expect(html).toContain('Hi! How can I help you today?');
    expect(html).toContain('Continuous turns');
    expect(html).toContain('Switch to Text');
    expect(html).toContain('button-sts-mute');
    expect(html).toContain('button-open-voice-studio');
    expect(html).not.toContain('Pipeline: STT');
    expect(html).not.toContain('gemini');
  });

  it('renders VoiceStudioModal with test phrase input and custom profile section', () => {
    const html = renderToStaticMarkup(<VoiceStudioModal onClose={() => undefined} />);
    expect(html).toContain('Ayatrisya Voice Studio');
    expect(html).toContain('voice-studio-modal');
    expect(html).toContain('button-new-voice-profile');
  });

  it('AudioChunkPlayer manages queue, rate, and barge-in stop cleanly', () => {
    const player = new AudioChunkPlayer();
    player.setRate(1.25);
    expect(player.isPlaying()).toBe(false);
    expect(player.hasPending()).toBe(false);
    player.stop();
    player.dispose();
  });

  it('handles silent AudioContext fallback and cleanTextForSpeech safely', () => {
    const handle = createMicAnalyser({} as MediaStream);
    expect(handle.getAmplitude()).toBe(0);
    handle.cleanup();
    expect(() => playVoiceCue('start', false)).not.toThrow();
    expect(cleanTextForSpeech('## Hello `world` [click](https://example.com)')).toBe('Hello world click');
  });
});
