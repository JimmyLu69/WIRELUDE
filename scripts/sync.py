"""External timing sources for WIRELUDE's opt-in external sync mode."""
from __future__ import annotations

import argparse
import asyncio
from collections import deque
from contextlib import contextmanager
import json
import math
import queue
import sys
import threading
import time

if __package__:
    from .native import Studio, StudioError
else:
    from native import Studio, StudioError

CLOCK, START, CONTINUE, STOP, POSITION = 0xF8, 0xFA, 0xFB, 0xFC, 0xF2
PPQ = 24


def tempo(bpm: float) -> float:
    if not math.isfinite(bpm) or not 60 <= bpm <= 180:
        raise ValueError(f"External sync requires 60–180 BPM, received {bpm:g}")
    return bpm


class Broadcast:
    """Do network I/O off the MIDI thread. No project edits, no event-log writes."""

    def __init__(self, studio: Studio, source: str, offset_ms: float = 0):
        self.studio = studio
        self.source = source
        self.offset_ms = offset_ms
        self.outbox = queue.SimpleQueue()
        self.worker = threading.Thread(target=self._send, daemon=True)
        self.error = None
        self.last = None

    def _send(self):
        try:
            while (packet := self.outbox.get()) is not None:
                answer = self.studio._request("sync", packet)
                print(json.dumps({**packet, "listeners": answer["listeners"]}), flush=True)
        except Exception as error:
            self.error = error

    def __enter__(self):
        self.worker.start()
        return self

    def check(self):
        if self.error:
            raise self.error

    def __call__(self, bpm: float, beat: float, running: bool, when: float):
        self.check()
        # Convert the sampled monotonic instant to the browser's epoch clock.
        at = (time.time() + when - time.perf_counter()) * 1000 - self.offset_ms
        self.last = {"source": self.source, "bpm": tempo(bpm), "beat": max(0, beat),
                     "at": at, "running": running}
        self.outbox.put(self.last)

    def __exit__(self, exc_type, *_):
        if self.last and self.last["running"]:
            self.outbox.put({**self.last, "running": False, "at": 1000 * time.time()})
        self.outbox.put(None)
        self.worker.join(3)
        if not exc_type:
            self.check()


def wait_until(deadline: float):
    # Use absolute deadlines so normal wake-up jitter does not accumulate.
    while True:
        remaining = deadline - time.perf_counter()
        if remaining <= 0:
            return
        if remaining > .0007:
            time.sleep(remaining - .0005)


def master(bpm, beats, post, output=None, *, now=time.perf_counter, wait=wait_until):
    """Steady local master. If selected, the same timeline sends MIDI at 24 PPQ."""
    seconds = 60 / tempo(bpm)
    start = now()
    tick = 0
    try:
        if output:
            output.send_message([START])
        while beats is None or tick < beats * PPQ:
            deadline = start + tick * seconds / PPQ
            wait(deadline)
            if now() - deadline > .25:
                raise RuntimeError("Master clock stalled. Stopped instead of sending a burst of late ticks.")
            if output:
                output.send_message([CLOCK])
            if tick % 12 == 0:
                post(bpm, tick / PPQ, True, deadline)
            tick += 1 if output else 12
        wait(start + beats * seconds)
    finally:
        if output:
            output.send_message([STOP])
        instant = now()
        post(bpm, (instant - start) / seconds, False, instant)


class MidiFollower:
    """Interpret transport, 14-bit Song Position, and a window of F8 timestamps."""

    def __init__(self, initial_bpm, post, clock_only=False):
        self.bpm = tempo(initial_bpm)
        self.post = post
        self.times = deque(maxlen=PPQ + 1)
        self.clock_only = clock_only
        self.armed = clock_only
        self.running = False
        self.ticks = 0
        self.next_update = 0

    def stop(self, now):
        self.armed = self.running = False
        self.post(self.bpm, self.ticks / PPQ, False, now)

    def timeout(self, now):
        if self.running and self.times and now - self.times[-1] > .55:
            self.stop(now)
            self.times.clear()
            self.armed = self.clock_only

    def feed(self, message, now):
        if not message:
            return
        status = message[0]
        if status == POSITION and len(message) == 3:
            self.ticks = ((message[1] & 127) + ((message[2] & 127) << 7)) * 6
            self.next_update = 0
        elif status == STOP:
            self.stop(now)
        elif status in (START, CONTINUE):
            if status == START:
                self.ticks = 0
            self.armed = True
            self.next_update = 0
        elif status == CLOCK:
            if self.times and now - self.times[-1] > .3:
                self.times.clear()
            self.times.append(now)
            if len(self.times) == PPQ + 1:
                elapsed = now - self.times[0]
                if elapsed > .01:
                    # A one-quarter window rejects per-packet jitter. Permit small
                    # timing errors at the outer edges of the supported range.
                    measured = 60 / elapsed
                    if not 57 <= measured <= 185:
                        raise ValueError(f"MIDI clock outside supported tempo range ({measured:.1f})")
                    if abs(measured - self.bpm) > .45:
                        self.bpm = max(60, min(180, round(measured, 1)))
            if self.armed:
                self.running = True
                if now >= self.next_update:
                    self.post(self.bpm, self.ticks / PPQ, True, now)
                    self.next_update = now + .33
                self.ticks += 1


def midi_driver():
    try:
        import rtmidi
    except ImportError as error:
        raise RuntimeError("Install python-rtmidi as described in docs/sync.md") from error
    return rtmidi


@contextmanager
def midi_port(which, *, output=False):
    midi = midi_driver()
    device = midi.MidiOut() if output else midi.MidiIn()
    ports = device.get_ports()
    if which.isdecimal() and int(which) < len(ports):
        index = int(which)
    elif ports.count(which) == 1:
        index = ports.index(which)
    else:
        raise ValueError("Select an existing port index or unique exact name from the ports command.")
    try:
        device.open_port(index)
        yield device
    finally:
        device.close_port()


def receive(which, bpm, post, clock_only=False):
    events = queue.SimpleQueue()
    follower = MidiFollower(bpm, post, clock_only)
    with midi_port(which) as device:
        device.ignore_types(sysex=True, timing=False, active_sense=True)
        device.set_callback(lambda event, _: events.put((event[0], time.perf_counter())))
        try:
            while True:
                post.check()
                try:
                    message, when = events.get(timeout=.1)
                    follower.feed(message, when)
                except queue.Empty:
                    follower.timeout(time.perf_counter())
        finally:
            device.cancel_callback()


async def follow_link(bpm, post, *, quantum=4, local=False, transport=False, seconds=None):
    """Read Link tempo and phase. Never set remote tempo, playback or song position."""
    try:
        import aalink
    except ImportError as error:
        raise RuntimeError("Install aalink as described in docs/sync.md") from error
    link = aalink.Link(tempo(bpm))
    link.quantum = quantum
    link.start_stop_sync_enabled = transport
    start = time.perf_counter()
    last_state = None
    next_update = 0
    try:
        link.enabled = not local
        while seconds is None or time.perf_counter() - start < seconds:
            now = time.perf_counter()
            playing = bool(link.playing) if transport else True
            state = (playing, round(link.tempo, 2), link.num_peers)
            if now >= next_update or state != last_state:
                if last_state is None or last_state[2] != state[2]:
                    print(json.dumps({"linkPeers": state[2], "network": not local}), flush=True)
                beat = link.beat
                post(state[1], beat if beat >= 0 else beat % quantum, playing, now)
                next_update = now + .4
                last_state = state
            await asyncio.sleep(.02)
    finally:
        link.enabled = False


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--port", type=int, help="Studio HTTP port. Defaults to WIRELUDE_PORT or 4317.")
    cli.add_argument("--offset-ms", type=float, default=0, help="Positive values advance browser playback")
    commands = cli.add_subparsers(dest="source", required=True)
    commands.add_parser("ports", help="List available MIDI inputs and outputs")
    for source in ("master", "midi", "link"):
        parser = commands.add_parser(source)
        parser.add_argument("--bpm", type=float, help="Initial BPM. Defaults to the committed project.")
        if source == "master":
            parser.add_argument("--beats", type=int, help="Optional number of quarter notes")
            parser.add_argument("--midi-out", help="Send Start, Clock and Stop on the selected MIDI output")
        if source == "midi":
            parser.add_argument("--midi-in", required=True, help="MIDI input name or index")
            parser.add_argument("--clock-only", action="store_true", help="Start on the first clock without FA")
        if source == "link":
            parser.add_argument("--quantum", type=int, default=4, choices=range(1, 13))
            parser.add_argument("--transport", action="store_true", help="Follow Link start and stop messages")
            parser.add_argument("--local", action="store_true", help="Run the native beat clock without discovery")
            parser.add_argument("--seconds", type=float, help="Stop after this many seconds")
    args = cli.parse_args()
    if args.source == "ports":
        driver = midi_driver()
        print(json.dumps({"inputs": driver.MidiIn().get_ports(), "outputs": driver.MidiOut().get_ports()}))
        return
    if not -1000 <= args.offset_ms <= 1000:
        cli.error("offset-ms must be between -1000 and 1000")
    studio = Studio(args.port, timeout=1)
    state = studio.read()
    bpm = tempo(args.bpm if args.bpm is not None else state["project"]["bpm"])
    with Broadcast(studio, args.source, args.offset_ms) as post:
        if args.source == "master":
            if args.beats is not None and args.beats < 1:
                cli.error("beats must be positive")
            if args.midi_out is not None:
                with midi_port(args.midi_out, output=True) as device:
                    master(bpm, args.beats, post, device)
            else:
                master(bpm, args.beats, post)
        if args.source == "midi":
            receive(args.midi_in, bpm, post, args.clock_only)
        if args.source == "link":
            if args.seconds is not None and (not math.isfinite(args.seconds) or args.seconds <= 0):
                cli.error("seconds must be positive")
            if args.transport and args.local:
                cli.error("Link transport requires network peers")
            asyncio.run(follow_link(bpm, post, quantum=args.quantum, local=args.local, transport=args.transport,
                                    seconds=args.seconds))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, RuntimeError, StudioError) as exc:
        print(f"WIRELUDE: {exc}", file=sys.stderr)
        sys.exit(1)
