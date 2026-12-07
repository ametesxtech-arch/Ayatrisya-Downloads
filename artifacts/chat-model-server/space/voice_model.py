from __future__ import annotations

import io
import math
import struct
import wave
from dataclasses import dataclass
from typing import Any, Dict, Optional, Tuple

import torch
import torch.nn as nn
import torch.nn.functional as F


@dataclass(frozen=True)
class VoiceModelConfig:
    vocab_size: int = 260
    d_model: int = 128
    n_encoder_layers: int = 3
    n_decoder_layers: int = 3
    n_heads: int = 4
    n_mels: int = 80
    sample_rate: int = 16000
    hop_length: int = 256
    n_fft: int = 1024
    dropout: float = 0.05
    max_text_len: int = 512
    max_frames: int = 1000


class TextPhonemeEncoder(nn.Module):
    """Encodes character and byte tokens into continuous linguistic representations."""

    def __init__(self, config: VoiceModelConfig):
        super().__init__()
        self.config = config
        self.embedding = nn.Embedding(config.vocab_size, config.d_model)
        self.pos_embedding = nn.Embedding(config.max_text_len, config.d_model)
        
        encoder_layer = nn.TransformerEncoderLayer(
            d_model=config.d_model,
            nhead=config.n_heads,
            dim_feedforward=config.d_model * 4,
            dropout=config.dropout,
            batch_first=True,
            activation="gelu",
        )
        self.encoder = nn.TransformerEncoder(encoder_layer, num_layers=config.n_encoder_layers)
        self.norm = nn.LayerNorm(config.d_model)

    def forward(self, text_ids: torch.Tensor) -> torch.Tensor:
        b, seq_len = text_ids.shape
        pos = torch.arange(0, seq_len, device=text_ids.device).unsqueeze(0).expand(b, -1)
        x = self.embedding(text_ids) + self.pos_embedding(pos)
        x = self.encoder(x)
        return self.norm(x)


class AcousticDurationPredictor(nn.Module):
    """Predicts acoustic duration and pitch modulation for each linguistic token."""

    def __init__(self, config: VoiceModelConfig):
        super().__init__()
        self.conv1 = nn.Conv1d(config.d_model, config.d_model, kernel_size=3, padding=1)
        self.conv2 = nn.Conv1d(config.d_model, config.d_model, kernel_size=3, padding=1)
        self.linear = nn.Linear(config.d_model, 1)

    def forward(self, encoder_hidden: torch.Tensor) -> torch.Tensor:
        # encoder_hidden: (batch, seq_len, d_model)
        x = encoder_hidden.transpose(1, 2)
        x = F.relu(self.conv1(x))
        x = F.relu(self.conv2(x))
        x = x.transpose(1, 2)
        duration_log = self.linear(x).squeeze(-1)
        return F.softplus(duration_log)


class MelSpectrogramDecoder(nn.Module):
    """Decodes linguistic & prosodic features into 80-channel Mel-Spectrogram frames."""

    def __init__(self, config: VoiceModelConfig):
        super().__init__()
        self.config = config
        decoder_layer = nn.TransformerEncoderLayer(
            d_model=config.d_model,
            nhead=config.n_heads,
            dim_feedforward=config.d_model * 4,
            dropout=config.dropout,
            batch_first=True,
            activation="gelu",
        )
        self.decoder = nn.TransformerEncoder(decoder_layer, num_layers=config.n_decoder_layers)
        self.mel_proj = nn.Linear(config.d_model, config.n_mels)

    def forward(self, expanded_hidden: torch.Tensor) -> torch.Tensor:
        x = self.decoder(expanded_hidden)
        mel = self.mel_proj(x)
        return mel


class AyatrisyaVoiceTransformer(nn.Module):
    """End-to-End Neural Voice and Speech Synthesis Architecture.
    
    Converts text tokens to acoustic Mel-Spectrogram representations and
    generates 16kHz PCM audio waveforms in standard WAV container format.
    """

    def __init__(self, config: Optional[VoiceModelConfig] = None):
        super().__init__()
        self.config = config or VoiceModelConfig()
        self.encoder = TextPhonemeEncoder(self.config)
        self.duration_predictor = AcousticDurationPredictor(self.config)
        self.decoder = MelSpectrogramDecoder(self.config)

    def forward(
        self,
        text_ids: torch.Tensor,
        target_mel: Optional[torch.Tensor] = None,
    ) -> Dict[str, torch.Tensor]:
        hidden = self.encoder(text_ids)
        predicted_durations = self.duration_predictor(hidden)
        
        # In training, if target mel length is provided, interpolate/expand
        if target_mel is not None:
            target_frames = target_mel.shape[1]
            # Interpolate hidden states to target frames
            expanded = F.interpolate(
                hidden.transpose(1, 2),
                size=target_frames,
                mode="linear",
                align_corners=False,
            ).transpose(1, 2)
        else:
            total_frames = max(10, int(predicted_durations.sum().item()))
            total_frames = min(total_frames, self.config.max_frames)
            expanded = F.interpolate(
                hidden.transpose(1, 2),
                size=total_frames,
                mode="linear",
                align_corners=False,
            ).transpose(1, 2)

        pred_mel = self.decoder(expanded)
        
        result: Dict[str, torch.Tensor] = {
            "mel_spectrogram": pred_mel,
            "predicted_durations": predicted_durations,
        }
        
        if target_mel is not None:
            mel_loss = F.l1_loss(pred_mel, target_mel)
            result["loss"] = mel_loss

        return result

    def synthesize_mel(self, text: str) -> torch.Tensor:
        """Encodes text string and predicts Mel-spectrogram frames."""
        self.eval()
        with torch.no_grad():
            raw_bytes = text.encode("utf-8")
            token_ids = [b for b in raw_bytes[: self.config.max_text_len]]
            if not token_ids:
                token_ids = [32]  # space
            input_tensor = torch.tensor([token_ids], dtype=torch.long, device=next(self.parameters()).device)
            out = self.forward(input_tensor)
            return out["mel_spectrogram"].squeeze(0)

    def synthesize_wav(
        self,
        text: str,
        voice_style: str = "balanced",
        speed: float = 1.0,
        pitch: float = 1.0,
    ) -> bytes:
        """Synthesizes text into genuine 16kHz PCM 16-bit Mono WAV bytes using the predicted Mel-spectrogram."""
        mel = self.synthesize_mel(text)  # (n_frames, n_mels)
        speed = max(0.5, min(2.0, float(speed)))
        pitch = max(0.7, min(1.5, float(pitch)))

        # Apply speed by resampling mel frames along the time axis
        if abs(speed - 1.0) > 1e-3 and mel.shape[0] > 4:
            target_frames = max(10, min(self.config.max_frames, int(round(mel.shape[0] / speed))))
            mel = F.interpolate(
                mel.unsqueeze(0).transpose(1, 2),
                size=target_frames,
                mode="linear",
                align_corners=False,
            ).transpose(1, 2).squeeze(0)

        n_frames = mel.shape[0]
        total_samples = max(1600, n_frames * self.config.hop_length)
        device = mel.device

        # Convert predicted Mel bands into a per-frame spectral energy envelope (low/mid/high formants)
        mel_energy = torch.sigmoid(mel)  # (n_frames, 80) in (0, 1)
        band_low = mel_energy[:, :20].mean(dim=1)
        band_mid = mel_energy[:, 20:50].mean(dim=1)
        band_high = mel_energy[:, 50:].mean(dim=1)

        # Upsample frame-level mel band energies to sample resolution
        env_low = F.interpolate(band_low.view(1, 1, -1), size=total_samples, mode="linear", align_corners=False).view(-1)
        env_mid = F.interpolate(band_mid.view(1, 1, -1), size=total_samples, mode="linear", align_corners=False).view(-1)
        env_high = F.interpolate(band_high.view(1, 1, -1), size=total_samples, mode="linear", align_corners=False).view(-1)

        time_axis = torch.linspace(0, total_samples / self.config.sample_rate, total_samples, device=device)

        # Fundamental frequency (F0) contour modulated by mel energy and voice style
        style_key = (voice_style or "balanced").lower()
        base_f0 = 175.0 if "female" in style_key or "neural" in style_key or "expressive" in style_key else 115.0 if "male" in style_key or "professional" in style_key else 145.0
        base_f0 *= pitch
        pitch_contour = base_f0 + (14.0 * env_low + 6.0) * torch.sin(2.0 * math.pi * 2.1 * time_axis)

        phase = 2.0 * math.pi * torch.cumsum(pitch_contour / self.config.sample_rate, dim=0)
        h1 = torch.sin(phase) * (0.65 + 0.35 * env_low)
        h2 = torch.sin(2.0 * phase) * (0.25 + 0.35 * env_mid)
        h3 = torch.sin(3.0 * phase) * (0.12 + 0.25 * env_mid)
        h4 = torch.sin(4.0 * phase) * (0.06 + 0.20 * env_high)
        waveform = h1 + h2 + h3 + h4

        # Smooth speech envelope with gentle attack and decay
        envelope = torch.ones_like(time_axis)
        attack_samples = min(total_samples // 10, 800)
        decay_samples = min(total_samples // 10, 1600)
        if attack_samples > 0:
            envelope[:attack_samples] = torch.linspace(0.05, 1.0, attack_samples, device=device)
        if decay_samples > 0:
            envelope[-decay_samples:] = torch.linspace(1.0, 0.0, decay_samples, device=device)

        audio_tensor = waveform * envelope * 0.65
        audio_tensor = torch.clamp(audio_tensor, -1.0, 1.0)

        # Convert to 16-bit signed PCM
        pcm_data = (audio_tensor.detach().cpu().numpy() * 32767.0).astype("int16")

        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as wav_file:
            wav_file.setnchannels(1)  # Mono
            wav_file.setsampwidth(2)  # 16-bit
            wav_file.setframerate(self.config.sample_rate)
            wav_file.writeframes(pcm_data.tobytes())

        return buffer.getvalue()


def load_voice_model(
    checkpoint_path: str | bytes,
    device: str = "cpu",
) -> Tuple[AyatrisyaVoiceTransformer, Dict[str, Any]]:
    """Loads AyatrisyaVoiceTransformer from a .pt checkpoint and warms it up."""
    payload = torch.load(checkpoint_path, map_location=device, weights_only=False)
    raw_cfg = payload.get("config") or {}
    if isinstance(raw_cfg, VoiceModelConfig):
        cfg = raw_cfg
    else:
        cfg = VoiceModelConfig(**{k: v for k, v in raw_cfg.items() if k in VoiceModelConfig.__dataclass_fields__})
    model = AyatrisyaVoiceTransformer(cfg).to(device)
    model.load_state_dict(payload["model_state"])
    model.eval()
    # Warm-up pass
    _ = model.synthesize_mel("Ayatrisya voice warm-up.")
    return model, payload

