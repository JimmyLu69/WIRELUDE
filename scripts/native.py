"""Local WIRELUDE client, OSC bridge and optional offline VST3 effects.

The editor and OSC APIs use only the Python standard library. Importing this
module never loads an audio plugin, scans a directory or opens a port.
"""
from __future__ import annotations

import argparse
from contextlib import closing
from http.client import HTTPConnection, HTTPException
import json
import math
import os
from pathlib import Path
import re
import socket
import struct
import sys
import time
import wave

LOOPBACK = "127.0.0.1"
ADDRESS = re.compile(r"/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*")
TRACK_CONTROLS = {
    "volume", "pan", "cutoff", "resonance", "attack", "release", "lfoRate", "lfoDepth", "delay",
}
PLAYBACK = {"play", "stop", "preview", "original"}


class StudioError(RuntimeError):
    """Studio denied an action, returned invalid data or was unavailable."""


class Conflict(StudioError):
    """A stale revision or a pending proposal requires a fresh decision."""


def _port(value: int | str) -> int:
    port = int(value)
    if not 1 <= port <= 65535:
        raise ValueError("Port must be between 1 and 65535")
    return port


class Studio:
    def __init__(self, port: int | None = None, timeout: float = 5):
        self.port = _port(os.getenv("WIRELUDE_PORT", "4317") if port is None else port)
        self.timeout = timeout
        self._specs = None

    def _request(self, path: str, data: dict | None = None) -> dict:
        body = None if data is None else json.dumps(data, allow_nan=False).encode()
        try:
            with closing(HTTPConnection(LOOPBACK, self.port, timeout=self.timeout)) as client:
                client.request("GET" if body is None else "POST", "/api/" + path, body,
                               {"Content-Type": "application/json"})
                response = client.getresponse()
                result = json.loads(response.read())
                if not isinstance(result, dict):
                    raise StudioError("Unexpected response from studio")
                if response.status != 200:
                    error = Conflict if response.status == 409 else StudioError
                    raise error(result.get("error", "HTTP %d" % response.status))
                return result
        except (OSError, HTTPException, json.JSONDecodeError) as exc:
            raise StudioError(f"Check the WIRELUDE server on {LOOPBACK}:{self.port}: {exc}") from exc

    def read(self) -> dict:
        return self._request("session")

    def modules(self) -> dict:
        if self._specs is None:
            self._specs = self._request("modules")
        return self._specs

    def playback(self, command: str, step: int | None = None) -> dict:
        if command not in PLAYBACK:
            raise ValueError("Unknown transport command")
        body = {"command": command}
        if step is not None:
            body["step"] = step
        return self._request("playback", body)

    def action(self, revision: int, kind: str, *, edits: list | None = None, label: str | None = None) -> dict:
        if kind not in {"apply", "propose", "accept", "reject", "undo", "redo"}:
            raise ValueError("Unknown studio action")
        body = {"type": kind, "revision": revision, "author": "Python"}
        if edits is not None:
            body["edits"] = edits
        if label is not None:
            body["label"] = label
        return self._request("action", body)

    def propose(self, revision: int, edits: list[dict], label: str = "Python proposal") -> dict:
        return self.action(revision, "propose", edits=edits, label=label)

    def propose_pattern(self, revision: int, track: str, start: int, end: int, notes: list[dict]) -> dict:
        """Replace onsets in [start, end), with absolute sixteenth-note positions."""
        edit = {"op": "replace", "track": track, "from": start, "to": end, "notes": notes}
        return self.propose(revision, [edit], f"{track} · steps {start}–{end-1}")

    def propose_patch(self, revision: int, patch: dict | None) -> dict:
        return self.propose(revision, [{"op": "patch", "value": patch}], "Python patch")


def _osc_string(value: str) -> bytes:
    raw = value.encode("ascii") + b"\0"
    return raw + b"\0" * (-len(raw) % 4)


def pack_osc(address: str, value: float | int) -> bytes:
    """OSC 1.0 subset: one literal address and one big-endian int32 or float32."""
    if not ADDRESS.fullmatch(address) or len(address) > 252 or not math.isfinite(value):
        raise ValueError("Invalid OSC address or value")
    tag = "i" if type(value) is int else "f"
    return _osc_string(address) + _osc_string("," + tag) + struct.pack(">" + tag, value)


def unpack_osc(packet: bytes) -> tuple[str, int | float]:
    address = packet.split(b"\0", 1)[0].decode("ascii")
    prefix = _osc_string(address)
    if (not ADDRESS.fullmatch(address) or len(address) > 252 or not packet.startswith(prefix)
            or len(packet) != len(prefix) + 8 or packet[-8:-4] not in (b",i\0\0", b",f\0\0")):
        raise ValueError("Expected an OSC address and one int32 or float32")
    value = struct.unpack(">i" if packet[-7] == ord("i") else ">f", packet[-4:])[0]
    if not math.isfinite(value):
        raise ValueError("Expected a finite OSC value")
    return address, value


def send_osc(port: int, address: str, value: float | int) -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        udp.sendto(pack_osc(address, value), (LOOPBACK, _port(port)))


def _cc_position(spec: dict, value: float) -> float:
    start, end, step = spec["min"], spec["max"], spec["step"]
    ticks = math.floor(value / 127 * (end - start) / step + .5)
    return max(start, min(end, round(start + ticks * step, 6)))


def values(project: dict) -> dict[str, float]:
    """The committed editor controls as OSC values in their native units."""
    result = {}
    for track in project["tracks"]:
        for key in sorted(TRACK_CONTROLS):
            result[f'/wirelude/track/{track["id"]}/{key}'] = track[key]
    for node in (project.get("patch") or {}).get("nodes", []):
        for key, number in node["params"].items():
            result[f'/wirelude/module/{node["id"]}/{key}'] = number
    return result


def osc_control(studio: Studio, address: str, value: float, *, apply: bool = False) -> dict:
    """One command, one revision. Never discard another editor's draft implicitly."""
    parts = address.split("/")
    if len(parts) < 3 or parts[:2] != ["", "wirelude"] or not math.isfinite(value):
        raise ValueError("Unknown WIRELUDE message")
    route = parts[2]
    if route in PLAYBACK and len(parts) == 3:
        return studio.playback(route, None if route == "stop" else int(value))

    state = studio.read()
    if state["draft"] is not None:
        raise Conflict("A proposal is pending. Accept or reject it in the studio first.")
    project = state["project"]
    nodes = (project.get("patch") or {}).get("nodes", [])
    edits = []
    if route == "cc" and len(parts) == 4:
        number = int(parts[3])
        if not 0 <= number <= 127 or not 0 <= value <= 127:
            raise ValueError("CC number and value must be between 0 and 127")
        found = False
        for node in nodes:
            changes = {}
            for key, cc in node.get("cc", {}).items():
                if cc == number:
                    found = True
                    spec = studio.modules()[node["kind"]]["params"][key]
                    scaled = _cc_position(spec, value)
                    if node["params"][key] != scaled:
                        changes[key] = scaled
            if changes:
                edits.append({"op": "module", "id": node["id"], "set": changes})
        if not found:
            raise ValueError(f"CC {number} has no learned mapping in this patch")
    elif route in ("module", "track") and len(parts) == 5:
        target, key = parts[3:]
        current = values(project)
        if address not in current:
            raise ValueError("Unknown module, track or control")
        if not math.isclose(current[address], value, rel_tol=1e-7, abs_tol=1e-8):
            field = "id" if route == "module" else "track"
            edits.append({"op": route, field: target, "set": {key: value}})
    else:
        raise ValueError("Unsupported OSC route")
    if not edits:
        return {"revision": state["revision"], "changed": False}
    result = studio.action(state["revision"], "apply" if apply else "propose", edits=edits, label="OSC " + address)
    return {"revision": result["revision"], "applied": apply, "edits": edits}


def _print(data: dict):
    print(json.dumps(data, allow_nan=False), flush=True)


def player_messages(packet: bytes, depth: int = 0):
    """Flatten OSC bundles in wire order. Player messages act immediately."""
    if not packet.startswith(b"#bundle\0"):
        address, value = unpack_osc(packet)
        if address not in ("/wheel/z", "/wheel/x", "/Fader/x"):
            raise ValueError("Expected a sample player wheel or fader address")
        yield address, value
        return
    if len(packet) < 20 or depth >= 8:
        raise ValueError("Invalid OSC bundle")
    cursor = 16
    while cursor < len(packet):
        size = int.from_bytes(packet[cursor:cursor+4], "big")
        cursor += 4
        if not size or size % 4 or cursor + size > len(packet):
            raise ValueError("Invalid OSC element")
        yield from player_messages(packet[cursor:cursor+size], depth + 1)
        cursor += size


def listen(studio: Studio, port: int, *, apply: bool = False, once: bool = False, sample_player: str | None = None):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        udp.bind((LOOPBACK, _port(port)))
        _print({"listening": udp.getsockname(), "apply": apply})
        while True:
            packet, _ = udp.recvfrom(65535)
            try:
                if sample_player is not None:
                    messages = list(player_messages(packet))
                    if len(messages) > 128:
                        raise ValueError("Too many player messages")
                    for address, value in messages:
                        _print(studio._request("playback", {"command": "samplePlayer", "id": sample_player,
                                                            "address": address, "value": value}))
                else:
                    _print(osc_control(studio, *unpack_osc(packet), apply=apply))
            except (StudioError, ValueError) as error:
                if once:
                    raise
                _print({"error": str(error)})
            if once:
                break


def watch(studio: Studio, port: int, *, once: bool = False):
    previous = {}
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        while True:
            state = studio.read()
            current = values(state["project"])
            sent = 0
            for address, value in current.items():
                if previous.get(address) != value:
                    udp.sendto(pack_osc(address, float(value)), (LOOPBACK, _port(port)))
                    sent += 1
            if sent:
                _print({"revision": state["revision"], "sent": sent})
            if once:
                break
            previous = current
            time.sleep(.25)


def load_vst3(path: Path, name: str | None = None, *, instrument: bool | None = False):
    """The only function that imports a host and loads native code."""
    if (not path.is_absolute() or path.as_posix().startswith("//")
            or path.suffix.lower() != ".vst3" or not path.exists()):
        raise ValueError("Supply an existing absolute path to one trusted local .vst3 file or bundle")
    try:
        from pedalboard import load_plugin
    except ImportError as error:
        raise RuntimeError("Use the optional native environment described in docs/native.md") from error
    plugin = load_plugin(str(path), **({"plugin_name": name} if name else {}))
    if instrument is False and not plugin.is_effect:
        raise ValueError("An audio effect is required. Use --instrument in scripts/plugin.py for instruments.")
    if instrument is True and not plugin.is_instrument:
        raise ValueError("A MIDI instrument is required. Use --plugin for audio effects.")
    return plugin


def set_vst_params(plugin, settings: list[str]):
    for pair in settings:
        key, sep, text = pair.partition("=")
        if not sep or key not in plugin.parameters:
            raise ValueError(f"Unknown VST3 parameter {key!r}. Inspect it with vst-info.")
        value = float(text)
        if not 0 <= value <= 1:
            raise ValueError("Each raw VST3 parameter must be between 0 and 1")
        plugin.parameters[key].raw_value = value


def render_wav(plugin, source: Path, destination: Path, tail: float = 0) -> dict:
    """Stream 16-bit PCM in blocks, preserving plugin state and optional effect tails."""
    import numpy as np

    if not 0 <= tail <= 30 or destination.suffix.lower() != ".wav":
        raise ValueError("Expected a new .wav destination and 0–30 tail seconds")
    with wave.open(str(source), "rb") as src:
        channels, rate, total = src.getnchannels(), src.getframerate(), src.getnframes()
        if src.getsampwidth() != 2 or channels not in (1, 2) or total < 2:
            raise ValueError("Expected a non-empty mono or stereo PCM16 WAV")
        target = total + round(rate * tail)
        written = consumed = clipped = 0
        # Open exclusively before creating Wave_write. Never truncate an existing file.
        out = destination.open("xb")
        try:
            with out, wave.open(out, "wb") as dst:
                dst.setparams((channels, 2, rate, 0, "NONE", ""))
                while written < target:
                    if consumed >= target + rate * 2:
                        raise RuntimeError("Plugin returned too little audio after flushing")
                    frames = 8192
                    raw = src.readframes(frames)
                    data = np.zeros((channels, frames), np.float32)
                    count = len(raw) // (2 * channels)
                    if count == 0 and consumed < total:
                        raise ValueError("Truncated WAV")
                    if count:
                        samples = np.frombuffer(raw, dtype="<i2").reshape((-1, channels))
                        data[:, :count] = samples.T / 32768
                    result = plugin.process(data, rate, reset=consumed == 0)
                    consumed += frames
                    if result.ndim == 1:
                        result = result.reshape((1, -1))
                    if result.shape[0] != channels or not np.isfinite(result).all():
                        raise RuntimeError("Plugin changed channel count or produced non-finite output")
                    result = result[:, :target - written]
                    clipped += int(np.count_nonzero(np.abs(result) > 1))
                    pcm = np.rint(result.T * 32768).clip(-32768, 32767).astype("<i2")
                    dst.writeframesraw(pcm.tobytes())
                    written += result.shape[1]
        except BaseException:
            destination.unlink(missing_ok=True)
            raise
    return {"path": str(destination), "frames": written, "sampleRate": rate, "channels": channels,
            "clippedSamples": clipped}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--port", type=_port, help="Local studio HTTP port. Defaults to WIRELUDE_PORT or 4317.")
    commands = cli.add_subparsers(dest="command", required=True)
    commands.add_parser("read")
    commands.add_parser("modules")
    propose = commands.add_parser("propose", help="Submit a JSON edit array as a draft.")
    propose.add_argument("revision", type=int)
    propose.add_argument("edits", type=Path)
    play = commands.add_parser("playback")
    play.add_argument("mode", choices=sorted(PLAYBACK))
    play.add_argument("--step", type=int)
    send = commands.add_parser("osc-send")
    send.add_argument("to", type=_port)
    send.add_argument("address")
    send.add_argument("value", type=float)
    send.add_argument("--int", dest="integer", action="store_true")
    receive = commands.add_parser("osc-listen")
    receive.add_argument("udp", type=_port)
    receive.add_argument("--apply", action="store_true", help="Commit controls immediately instead of proposing.")
    receive.add_argument("--once", action="store_true")
    receive.add_argument("--sample-player", metavar="ID", help="Route only wheel and fader OSC to this playing node. No project edits.")
    mirror = commands.add_parser("osc-watch")
    mirror.add_argument("to", type=_port)
    mirror.add_argument("--once", action="store_true")
    for label in ("vst-info", "vst-render"):
        effect = commands.add_parser(label, help="Inspect a trusted VST3 or process a WAV with an effect.")
        effect.add_argument("plugin", type=Path)
        effect.add_argument("--name", help="Plugin name if this bundle contains multiple plugins")
        if label == "vst-render":
            effect.add_argument("source", type=Path)
            effect.add_argument("destination", type=Path)
            effect.add_argument("--set", action="append", default=[], metavar="PARAM=RAW_VALUE")
            effect.add_argument("--tail", type=float, default=0)
    args = cli.parse_args()
    kind = args.command
    if kind == "osc-send":
        if args.integer and not args.value.is_integer():
            cli.error("--int expects a whole number")
        send_osc(args.to, args.address, int(args.value) if args.integer else args.value)
        return
    if kind in ("vst-info", "vst-render"):
        plugin = load_vst3(args.plugin, args.name, instrument=None if kind == "vst-info" else False)
        if kind == "vst-info":
            _print({k: v.raw_value for k, v in plugin.parameters.items()})
        else:
            set_vst_params(plugin, args.set)
            _print(render_wav(plugin, args.source, args.destination, args.tail))
        return
    studio = Studio(args.port)
    if kind == "read":
        _print(studio.read())
    elif kind == "modules":
        _print(studio.modules())
    elif kind == "propose":
        _print(studio.propose(args.revision, json.loads(args.edits.read_text("utf-8-sig"))))
    elif kind == "playback":
        _print(studio.playback(args.mode, args.step))
    elif kind == "osc-listen":
        listen(studio, args.udp, apply=args.apply, once=args.once, sample_player=args.sample_player)
    elif kind == "osc-watch":
        watch(studio, args.to, once=args.once)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, RuntimeError, OverflowError, struct.error, wave.Error, EOFError) as exc:
        print(f"WIRELUDE: {exc}", file=sys.stderr)
        sys.exit(1)
