"""Trusted local VST3 effects and instruments. The caller must choose one mode explicitly."""
from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
import secrets
import sys
import threading
import subprocess
import time

if __package__:
    from .native import LOOPBACK, _port, load_vst3, set_vst_params
else:
    from native import LOOPBACK, _port, load_vst3, set_vst_params

FRAMES = 512
BLOCK_SIZE = 2 * FRAMES * 4


def decode_notes(packet, rate: float) -> list[tuple[bytes, float]]:
    """Accept a bounded, time-ordered list of channel note events, never arbitrary MIDI."""
    if not isinstance(packet, str):
        raise ValueError("Expected a MIDI block as JSON text")
    try:
        rows = json.loads(packet)
    except RecursionError as exc:
        raise ValueError("Invalid nesting") from exc
    if not isinstance(rows, list) or len(rows) > 128:
        raise ValueError("Expected up to 128 note events")
    notes = []
    previous = 0
    for row in rows:
        if not isinstance(row, list) or len(row) != 4 or any(type(v) is not int for v in row):
            raise ValueError("Each note must have four integers")
        offset, status, pitch, velocity = row
        if not (previous <= offset < FRAMES and 128 <= status <= 159
                and 0 <= pitch <= 127 and 0 <= velocity <= 127):
            raise ValueError("Invalid note type, value or frame order")
        previous = offset
        notes.append((bytes((status, pitch, velocity)), offset / rate))
    return notes


class TestInstrument:
    """Monophonic sine test tone. Last held note wins, including across MIDI channels."""

    def process(self, *, midi_messages, duration, sample_rate, num_channels, buffer_size, reset):
        import numpy as np

        if reset:
            self.held = {}
            self.phase = 0.0
        audio = np.zeros((num_channels, buffer_size), dtype=np.float32)
        cursor = 0

        def render(end):
            nonlocal cursor
            if self.held and cursor < end:
                key = next(reversed(self.held))
                step = math.tau * (440 * 2 ** ((key[1] - 69) / 12)) / sample_rate
                phase = self.phase + step * np.arange(end - cursor)
                audio[:, cursor:end] = np.cos(phase) * (0.2 * self.held[key] / 127)
                self.phase = (self.phase + step * (end - cursor)) % math.tau
            cursor = end

        for (status, pitch, velocity), seconds in midi_messages:
            render(round(seconds * sample_rate))
            key = (status & 15, pitch)
            self.held.pop(key, None)
            if status >= 144 and velocity:
                self.held[key] = velocity
                self.phase = 0.0
        render(buffer_size)
        return audio


def host(effect, label: str, studio_port: int, *, instrument=False, controls=()):
    import numpy as np
    from websockets.exceptions import ConnectionClosed
    from websockets.sync.server import serve

    token = secrets.token_urlsafe(24)
    lock = threading.Lock()
    if len(controls) > 24:
        raise ValueError("Choose at most 24 live controls")
    exposed = {}
    for key in controls:
        if not key or len(key) > 96 or key not in effect.parameters:
            raise ValueError(f"Invalid live parameter {key!r}. Check vst-info.")
        exposed[key] = effect.parameters[key]

    def receive(ws):
        acquired = False
        try:
            if ws.request.path != "/audio":
                ws.close(1008, "Use /audio")
                return
            request = ws.recv(timeout=5)
            if not isinstance(request, str):
                raise ValueError("Expected handshake")
            hello = json.loads(request)
            if not isinstance(hello, dict) or set(hello) != {"token", "rate"}:
                raise ValueError("Invalid handshake")
            if not isinstance(hello["token"], str) or not secrets.compare_digest(hello["token"], token):
                ws.close(1008, "Invalid code")
                return
            rate = hello["rate"]
            if type(rate) not in (float, int) or not 8000 <= rate <= 192000:
                raise ValueError("Unsupported sample rate")
            acquired = lock.acquire(blocking=False)
            if not acquired:
                ws.close(1013, "Effect in use")
                return
            reply = {"ready": True, "frames": FRAMES, "effect": label}
            if instrument:
                reply["instrument"] = True
            if exposed:
                reply["controls"] = {key: float(v.raw_value) for key, v in exposed.items()}
            ws.send(json.dumps(reply))
            reset = True
            for packet in ws:
                if exposed and isinstance(packet, str) and packet.startswith("{"):
                    control = json.loads(packet)
                    if not isinstance(control, dict) or set(control) != {"control", "value"}:
                        raise ValueError("Invalid parameter request")
                    key, value = control["control"], control["value"]
                    if (not isinstance(key, str) or key not in exposed or
                            type(value) not in (float, int) or not 0 <= value <= 1):
                        raise ValueError("Parameter unavailable or outside 0..1")
                    exposed[key].raw_value = value
                    ws.send(json.dumps({"control": key, "value": float(exposed[key].raw_value)}))
                    continue
                if instrument:
                    result = effect.process(midi_messages=decode_notes(packet, rate),
                                            duration=FRAMES / rate, sample_rate=rate, num_channels=2,
                                            buffer_size=FRAMES, reset=reset)
                else:
                    if not isinstance(packet, bytes) or len(packet) != BLOCK_SIZE:
                        raise ValueError("Expected stereo Float32 block")
                    audio = np.frombuffer(packet, dtype="<f4").reshape((FRAMES, 2)).T.copy()
                    if not np.isfinite(audio).all():
                        raise ValueError("Non-finite input")
                    result = effect.process(audio, rate, buffer_size=FRAMES, reset=reset)
                reset = False
                if result.ndim != 2 or result.shape[0] != 2 or not np.isfinite(result).all():
                    ws.close(1011, "Effect requires stereo I/O and finite output")
                    return
                # Some VSTs consume a block before emitting their latency-compensated samples.
                if result.shape[1] < FRAMES:
                    result = np.pad(result, ((0, 0), (FRAMES - result.shape[1], 0)))
                data = np.clip(result[:, :FRAMES].T, -1, 1).astype("<f4", copy=False)
                ws.send(data.tobytes())
        except ConnectionClosed:
            pass
        except (TimeoutError, TypeError, ValueError) as exc:
            ws.close(1008, "Invalid audio bridge message")
            print(f"Rejected message: {exc}", file=sys.stderr)
        except Exception as exc:
            ws.close(1011, "Effect processing failed")
            print(f"Effect error: {exc}", file=sys.stderr)
        finally:
            if acquired:
                lock.release()

    origins = [f"http://127.0.0.1:{studio_port}", f"http://localhost:{studio_port}"]
    with serve(receive, LOOPBACK, 0, origins=origins, compression=None, max_size=BLOCK_SIZE, max_queue=6,
               open_timeout=5, close_timeout=1, server_header=None) as server:
        port = server.socket.getsockname()[1]
        print(json.dumps({"code": f"{port}.{token}", "effect": label, "origins": origins}), flush=True)
        server.serve_forever()


def supervise(args, run=subprocess.run, pause=time.sleep):
    """Each load is a new host process. A new pairing code is required after a crash."""
    for attempt in range(3):
        result = run([sys.executable, str(Path(__file__).resolve()), *args])
        if result.returncode in (0, 1, 2, 130, -2):
            return result.returncode
        if attempt < 2:
            print("Plugin process exited unexpectedly. Re-pair with the fresh host.", file=sys.stderr)
            pause(2 ** attempt)
    return result.returncode


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--plugin", type=Path, help="Absolute path to a single trusted VST3 audio effect")
    mode.add_argument("--instrument", type=Path, help="Absolute path to a single trusted VST3 instrument")
    mode.add_argument("--test-instrument", action="store_true", help="Built-in sine test instrument")
    mode.add_argument("--gain-db", type=float, help="Pedalboard gain for a local loop test, -60 to 6 dB")
    parser.add_argument("--name", help="For a bundle containing multiple plugins")
    parser.add_argument("--set", action="append", default=[], metavar="PARAM=RAW_VALUE")
    parser.add_argument("--control", action="append", default=[], metavar="PARAM",
                        help="Expose one normalized VST3 control to the paired studio. Repeat for more.")
    parser.add_argument("--studio-port", type=_port, default=os.getenv("WIRELUDE_PORT", "4317"))
    parser.add_argument("--supervise", action="store_true", help="Restart a crashed host up to twice")
    args = parser.parse_args()
    if args.supervise:
        sys.exit(supervise([arg for arg in sys.argv[1:] if arg != "--supervise"]))
    instrument = args.instrument is not None or args.test_instrument
    path = args.instrument or args.plugin
    if args.control and not path:
        parser.error("--control requires --plugin or --instrument")
    if path is not None:
        effect = load_vst3(path, args.name, instrument=instrument)
        set_vst_params(effect, args.set)
        label = args.name or path.stem
    elif args.test_instrument:
        if args.name or args.set:
            parser.error("Test instrument takes no VST3 parameters")
        effect = TestInstrument()
        label = "Test instrument"
    else:
        if args.name or args.set or not math.isfinite(args.gain_db) or not -60 <= args.gain_db <= 6:
            parser.error("Gain accepts -60 to 6 dB and no VST3 parameters")
        from pedalboard import Gain
        effect = Gain(gain_db=args.gain_db)
        label = f"Gain {args.gain_db:g} dB"
    host(effect, label, args.studio_port, instrument=instrument, controls=args.control)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except ImportError as exc:
        sys.exit(f"Install the optional dependencies in docs/plugin.md: {exc}")
    except (OSError, RuntimeError, ValueError) as exc:
        sys.exit(f"WIRELUDE: {exc}")
