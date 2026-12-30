"""Microphone recording and speech-to-text for Voice Buffy."""

from __future__ import annotations

import threading
import time
from array import array
from math import sqrt


class SpeechInputError(Exception):
    """The microphone could not record. The message is safe to show."""


class SpeechToTextError(Exception):
    """Speech was recorded but could not be turned into text."""


def _rms(data: bytes) -> float:
    """Loudness of one 16-bit mono audio chunk."""
    if not data:
        return 0.0
    if len(data) % 2:
        data = data[:-1]
    samples = array("h")
    samples.frombytes(data)
    if not samples:
        return 0.0
    return sqrt(sum(sample * sample for sample in samples) / len(samples))


class Recorder:
    """Record from the default microphone until told to stop."""

    RATE = 16000
    CHANNELS = 1
    CHUNK = 1024  # 64 ms at 16 kHz

    # Used by the Buffy Link patch when Buffy asks VoiceBuffy to listen.
    # That recording stops by itself after the user speaks and goes quiet.
    VOICE_RMS = 350.0
    WAIT_FOR_SPEECH_SECONDS = 8.0
    SILENCE_SECONDS = 1.4

    def record(
        self,
        stop_event: threading.Event,
        cancel_event: threading.Event,
        max_seconds: float = 30.0,
    ) -> tuple[bytes | None, float]:
        """Return (PCM bytes, seconds). Return (None, 0.0) if cancelled."""
        try:
            import pyaudio
        except ImportError as exc:
            raise SpeechInputError(
                "Microphone support is not installed. Run VoiceBuffy-Setup.exe again, then restart the app."
            ) from exc

        audio = pyaudio.PyAudio()
        stream = None
        try:
            try:
                stream = audio.open(
                    format=pyaudio.paInt16,
                    channels=self.CHANNELS,
                    rate=self.RATE,
                    input=True,
                    frames_per_buffer=self.CHUNK,
                )
                stream.start_stream()
            except Exception as exc:
                raise SpeechInputError(
                    "I cannot open the microphone. Check that it is plugged in, set as the "
                    "default input device, and allowed in Windows microphone privacy settings."
                ) from exc

            # The bridge sets this flag when Buffy starts the listening (hands-free).
            auto_silence = bool(getattr(stop_event, "auto_silence", False))
            frames: list[bytes] = []
            started = time.monotonic()
            speech_seen = False
            last_voice = started
            while not cancel_event.is_set():
                now = time.monotonic()
                if stop_event.is_set() or now - started >= max_seconds:
                    break
                try:
                    data = stream.read(self.CHUNK, exception_on_overflow=False)
                except Exception as exc:
                    raise SpeechInputError(
                        "The microphone stopped working. Check the connection and try again."
                    ) from exc
                if data:
                    frames.append(data)
                if auto_silence:
                    if _rms(data) >= self.VOICE_RMS:
                        speech_seen = True
                        last_voice = now
                    elif speech_seen and now - last_voice >= self.SILENCE_SECONDS:
                        break
                    elif not speech_seen and now - started >= self.WAIT_FOR_SPEECH_SECONDS:
                        break

            if cancel_event.is_set():
                return None, 0.0

            pcm = b"".join(frames)
            seconds = len(pcm) / float(self.RATE * 2 * self.CHANNELS)
            return pcm, seconds
        finally:
            if stream is not None:
                try:
                    if stream.is_active():
                        stream.stop_stream()
                except Exception:
                    pass
                try:
                    stream.close()
                except Exception:
                    pass
            try:
                audio.terminate()
            except Exception:
                pass


def transcribe(audio_bytes: bytes, language: str = "en-US") -> str:
    """Turn 16 kHz mono PCM speech into text with Google's speech service.

    Google Web Speech needs an internet connection and a free API key is not
    needed. SpeechRecognition supplies a generic key that Google may change.
    """
    try:
        import speech_recognition as sr
    except ImportError as exc:
        raise SpeechToTextError(
            "Speech-to-text support is not installed. Run VoiceBuffy-Setup.exe again, then restart the app."
        ) from exc

    recognizer = sr.Recognizer()
    recognizer.operation_timeout = 25
    audio = sr.AudioData(audio_bytes, Recorder.RATE, 2)
    try:
        text = recognizer.recognize_google(audio, language=language or "en-US")
    except sr.UnknownValueError as exc:
        raise SpeechToTextError(
            "I did not catch any words. Hold Space, wait for 'Listening...', and speak clearly."
        ) from exc
    except sr.RequestError as exc:
        raise SpeechToTextError(
            "Speech-to-text failed. Check your internet connection and try again."
        ) from exc
    except Exception as exc:
        raise SpeechToTextError(f"Speech-to-text stopped with an error: {exc}") from exc

    text = " ".join(str(text).split())
    if not text:
        raise SpeechToTextError(
            "I did not catch any words. Hold Space, wait for 'Listening...', and speak clearly."
        )
    return text
