"""What the user's lights.py says, written down so the phone's copy (Phone/Hands/CyncLogic.swift) can be checked
against it without bulbs, an iPhone or the user's own setup.

    "/Users/krishchavan/bluetooth lights/.venv/bin/python" -I tools/cync-vectors.py [LIGHTS_DIR] > vectors.json

LIGHTS_DIR defaults to ~/bluetooth lights. lights.py is imported from there by path, read-only. Its config is a
MADE-UP one written to a temporary folder (two homes, every kind of light): the user's own
~/.config/cync-lights/config.json is never opened. Bluetooth is never touched either: before lights.py is imported,
`bleak` is replaced by a made-up radio (below) whose bulbs answer as a Telink mesh does, with the real crypto, so
whole command lines run through lights.py's own code and what they print is written down.

The vectors (one JSON object on stdout):
  crypto     AES, the mesh secret, login packets, session keys, commands and notifications with fixed nonces/seq
  pure       every pure function: select, capable, kinds, describe, changes, summarize, state_report, list, ...
  argv       what lights.py's argparse makes of a command line, or the error it prints
  runs       whole command lines against the made-up radio: exit code, stdout, stderr
tools/cync-logic-check.swift reads them and checks the Swift against every one.
"""
from __future__ import annotations

import asyncio
import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import types
from pathlib import Path

LIGHTS_DIR = Path(sys.argv[1] if len(sys.argv) > 1 else Path.home() / "bluetooth lights")
SCRATCH = Path(tempfile.mkdtemp(prefix="cync-vectors-"))
# Never the user's config: lights.py reads this at import, and each run below points it at a made-up file.
os.environ["CYNC_LIGHTS_CONFIG"] = str(SCRATCH / "none.json")


# ---------------------------------------------------------------------------
# A made-up radio in place of bleak
# ---------------------------------------------------------------------------

class BleakError(Exception):
    pass


WORLD: dict = {}


class FakeDevice:
    def __init__(self, address: str):
        self.address = address


class FakeAdv:
    def __init__(self, advert: dict):
        blob = bytes.fromhex(advert["blob"])
        # As bleak on macOS hands it over: the first two bytes are the company id, the rest its data.
        self.manufacturer_data = {int.from_bytes(blob[0:2], "little"): blob[2:]} if blob else {}
        self.local_name = advert.get("name")
        self.rssi = advert["rssi"]


class FakeScanner:
    def __init__(self, detection_callback):
        self.callback = detection_callback

    async def start(self):
        if WORLD.get("radio") == "off":
            raise BleakError("Bluetooth device is turned off")
        for advert in WORLD["adverts"]:
            self.callback(FakeDevice(advert["id"]), FakeAdv(advert))

    async def stop(self):
        pass


class FakeClient:
    """One bulb as the made-up mesh has it: login, status reports, commands, all with the Telink crypto."""

    def __init__(self, device, timeout=None, disconnected_callback=None):
        self.advert = next(a for a in WORLD["adverts"] if a["id"] == device.address)
        self.mesh = WORLD["meshes"][self.advert["mesh"]]
        self.mac4 = bytes.fromhex(self.advert["mac4"])
        self.connected = False
        self.callback = None
        self.sk = None
        self.reply = b""
        self.counter = 0

    @property
    def is_connected(self):
        return self.connected

    async def connect(self):
        how = self.advert.get("connect", "ok")
        if how == "timeout":
            raise TimeoutError()
        if how.startswith("fail:"):
            raise BleakError(how[5:])
        self.connected = True

    async def disconnect(self):
        self.connected = False

    async def start_notify(self, uuid, callback):
        assert uuid == L.STATUS_CHAR
        self.callback = callback
        if self.advert.get("noCCCD"):
            raise BleakError("fake: no descriptor to subscribe with")

    async def read_gatt_char(self, uuid):
        assert uuid == L.LOGIN_CHAR
        return bytearray(self.reply)

    async def write_gatt_char(self, uuid, data, response):
        assert response is True
        data = bytes(data)
        if uuid == L.LOGIN_CHAR:
            how = self.advert.get("login", "ok")
            if how == "refuse":
                self.reply = b"\x0e" + bytes(16)
            elif how == "garbage":
                self.reply = b"\x0d\x01\x02"
            else:
                bulb_nonce = bytes(range(0xA0, 0xA8))
                self.sk = L.session_key(self.mesh["name"], self.mesh["key"], data[1:9], bulb_nonce)
                self.reply = b"\x0d" + bulb_nonce + bytes(8)
        elif uuid == L.STATUS_CHAR:
            if data == b"\x01":
                self.report([n for n in self.mesh["nodes"] if not n.get("silent")])
        elif uuid == L.COMMAND_CHAR:
            self.command(data)

    def command(self, packet: bytes):
        p = bytearray(packet)
        stream = L._aes(self.sk, b"\x00" + self.mac4 + b"\x01" + p[0:3] + bytes(7))
        for i in range(15):
            p[5 + i] ^= stream[i]
        dest, opcode, params = int.from_bytes(p[5:7], "little"), p[7], bytes(p[10:20])
        if opcode == L.OP_STATUS:
            self.report([n for n in self.mesh["nodes"] if not n.get("silent")])
            return
        told = []
        for node in self.mesh["nodes"]:
            if dest not in (L.BROADCAST, node["node"]) or node.get("silent"):
                continue
            if node["online"] and not node.get("deaf"):
                change(node, opcode, params)
            if not node.get("deaf"):
                told.append(node)
        self.report(told)

    def report(self, nodes: list):
        for i in range(0, len(nodes), 2):
            plain = bytearray(20)
            self.counter += 1
            plain[0:2] = (self.counter & 0xFFFF).to_bytes(2, "little")
            plain[7] = L.OP_STATUS
            plain[8:10] = L.VENDOR_ID.to_bytes(2, "little")
            for slot, node in zip((10, 14), nodes[i:i + 2]):
                plain[slot:slot + 4] = bytes([node["node"], 1 if node["online"] else 0,
                                              node["level"] | (0x80 if node["rgb"] else 0), node["color"]])
            stream = L._aes(self.sk, b"\x00" + self.mac4[:3] + plain[0:5] + bytes(7))
            for j in range(7, 20):
                plain[j] ^= stream[j - 7]
            if self.callback is not None:
                self.callback(None, bytearray(plain))


def change(node: dict, opcode: int, params: bytes) -> None:
    """What a made-up bulb does with a command (the Swift check's made-up bulbs do the same)."""
    if opcode == L.OP_POWER:
        if params[0]:
            node["level"] = node["level"] or node.get("prev", 100)
        else:
            if node["level"]:
                node["prev"] = node["level"]
            node["level"] = 0
    elif opcode == L.OP_BRIGHTNESS:
        node["level"] = params[0] & 0x7F
        node["prev"] = node["level"]
    elif opcode == L.OP_COLOR and params[0] == 0x05:
        node["rgb"], node["color"] = False, params[1]
    elif opcode == L.OP_COLOR and params[0] == 0x04:
        node["rgb"], node["color"] = True, (params[1] >> 5) << 5 | (params[2] >> 5) << 2 | params[3] >> 6


bleak = types.ModuleType("bleak")
bleak.BleakClient, bleak.BleakScanner = FakeClient, FakeScanner
bleak_exc = types.ModuleType("bleak.exc")
bleak_exc.BleakError = BleakError
bleak.exc = bleak_exc
sys.modules["bleak"], sys.modules["bleak.exc"] = bleak, bleak_exc

spec = importlib.util.spec_from_file_location("lights", LIGHTS_DIR / "lights.py")
L = importlib.util.module_from_spec(spec)
sys.modules["lights"] = L
spec.loader.exec_module(L)
assert L.BleakScanner is FakeScanner and L.BleakClient is FakeClient


# ---------------------------------------------------------------------------
# A made-up setup: two homes, every kind of light
# ---------------------------------------------------------------------------

CONFIG = {"version": 1, "homes": [
    {"name": "Maple House", "mesh_name": "A1B2C3D4E5F6", "mesh_key": "made-up-key-1", "lights": [
        {"name": "Bedside Main", "node": 11, "mac": "AABBCC102030", "type": 137},
        {"name": "Bedside Secondary", "node": 12, "mac": "AABBCC102031", "type": 137},
        {"name": "Desk Lamp", "node": 13, "mac": "AABBCC102032", "type": 19},
        {"name": "Porch", "node": 14, "mac": "AABBCC102033", "type": 38},
        {"name": "Hall Dimmer", "node": 15, "mac": "AABBCC102034", "type": 1},
        {"name": "Mystery", "node": 16, "mac": "AABBCC102035", "type": None},
        {"name": "Odd One", "node": 17, "mac": "AABBCC102036", "type": 250},
    ], "rooms": [
        {"name": "Bedroom", "nodes": [11, 12]},
        {"name": "Office", "nodes": [13, 15]},
        {"name": "Desk Lamp", "nodes": [13, 16]},
    ]},
    {"name": "The Dorm", "mesh_name": "0F0E0D0C0B0A", "mesh_key": "made-up-key-2", "lights": [
        {"name": "Dorm Lamp", "node": 21, "mac": "112233445566", "type": 146},
        {"name": "Desk Strip", "node": 22, "mac": "112233445599", "type": 30},
        {"name": "Zoë’s Lamp", "node": 23, "mac": "1122334455A0", "type": 5},
    ], "rooms": [
        {"name": "Dorm Room", "nodes": [21, 22, 23]},
        {"name": "Zoë’s Corner", "nodes": [23]},
    ]},
]}
CONFIG_TEXT = json.dumps(CONFIG, indent=2, ensure_ascii=False)


def homes_of(text: str) -> list:
    path = SCRATCH / "config.json"
    path.write_text(text)
    L.CONFIG_PATH = path
    return L.load_homes()


HOMES = homes_of(CONFIG_TEXT)
LIGHTS = [light for home in HOMES for light in home.lights]


def light_ref(home, light) -> list:
    return [home.name, light.name]


def hx(data: bytes) -> str:
    return bytes(data).hex()


def captured(fn):
    """fn() with stdout and stderr caught: (result or {"error": message}, out, err)."""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            result = fn()
        except L.UserError as exc:
            result = {"error": str(exc)}
    return result, out.getvalue(), err.getvalue()


# ---------------------------------------------------------------------------
# Crypto, with fixed inputs
# ---------------------------------------------------------------------------

def crypto() -> dict:
    keys = [bytes(16), bytes(range(16)), bytes.fromhex("00112233445566778899aabbccddeeff"), b"made-up-key-1\0\0\0"]
    blocks = [bytes(16), bytes(range(16, 32)), b"Jester lights!!!"]
    names = [("A1B2C3D4E5F6", "made-up-key-1"), ("0F0E0D0C0B0A", "made-up-key-2"), ("", ""),
             ("a-very-long-mesh-name-past-16", "key"), ("Zoë", "ключ"), ("x" * 16, "y" * 17)]
    nonces = [bytes(8), bytes(range(1, 9)), bytes.fromhex("f0e1d2c3b4a59687")]
    sks = [L.session_key(n, k, nonces[1], bytes(range(0xA0, 0xA8))) for n, k in names[:2]] + [bytes(range(16))]
    mac4s = [bytes.fromhex("302010cc"), bytes.fromhex("665544332211"[:8]), bytes(4)]
    commands = []
    for sk in sks:
        for mac4 in mac4s:
            for seq, dest, opcode, params in ((1, 0xFFFF, L.OP_POWER, b"\x01"), (0x123456, 13, L.OP_BRIGHTNESS, b"\x1e"),
                                              (0xFFFFFF, 11, L.OP_COLOR, b"\x04\x8c\x00\xff"), (7, 22, L.OP_COLOR, b"\x05\x32"),
                                              (99, 0xFFFF, L.OP_STATUS, b"\x10"), (5, 0, 0, b""), (42, 300, 0x12, bytes(range(10)))):
                commands.append({"sk": hx(sk), "mac4": hx(mac4), "seq": seq, "dest": dest, "opcode": opcode,
                                 "params": hx(params), "out": hx(L.encrypt_command(sk, mac4, seq, dest, opcode, params))})
    notes = []
    datas = [bytes(20), bytes(range(20)), bytes(range(18)), bytes(range(25)), bytes(range(5)), bytes.fromhex("ff" * 23)]
    for sk in sks:
        for mac4 in mac4s:
            for data in datas:
                notes.append({"sk": hx(sk), "mac4": hx(mac4), "data": hx(data),
                              "out": hx(L.decrypt_notification(sk, mac4, data)),
                              "decodes": L._decodes(sk, mac4, data) if len(data) >= 10 else None})
    # Real-looking reports: encrypted by the made-up bulbs, so _decodes is true for the right mac4 only.
    reports = []
    for sk in sks[:2]:
        for mac4 in mac4s[:2]:
            client = FakeClient.__new__(FakeClient)
            client.sk, client.mac4, client.counter = sk, mac4, 0
            sent = []
            client.callback = lambda _c, raw: sent.append(bytes(raw))
            client.report([{"node": 11, "online": True, "level": 50, "rgb": False, "color": 20},
                           {"node": 12, "online": False, "level": 0, "rgb": True, "color": 0xE3}])
            for raw in sent:
                for guess in mac4s:
                    reports.append({"sk": hx(sk), "mac4": hx(guess), "data": hx(raw),
                                    "out": hx(L.decrypt_notification(sk, guess, raw)),
                                    "decodes": L._decodes(sk, guess, raw)})
    return {
        "aes": [{"key": hx(k), "block": hx(b), "out": hx(L._aes(k, b))} for k in keys for b in blocks],
        "meshSecret": [{"name": n, "key": k, "out": hx(L._mesh_secret(n, k))} for n, k in names],
        "login": [{"name": n, "key": k, "nonce": hx(o), "out": hx(L.login_request(n, k, o))} for n, k in names for o in nonces],
        "session": [{"name": n, "key": k, "ours": hx(o), "bulb": hx(b), "out": hx(L.session_key(n, k, o, b))}
                    for n, k in names for o in nonces for b in (bytes(8), bytes(range(0xA0, 0xA8)))],
        "encrypt": commands,
        "decrypt": notes + reports,
    }


# ---------------------------------------------------------------------------
# Pure functions
# ---------------------------------------------------------------------------

def state_of(entry):
    return None if entry is None else L.State(*entry)


SAMPLE_STATES = [
    (True, 0, False, 0), (True, 1, False, 0), (True, 50, False, 33), (True, 100, False, 100), (True, 30, False, 34),
    (True, 70, True, 0xE0), (True, 40, True, 0x1C), (True, 40, True, 0x03), (True, 99, True, 0xFF),
    (True, 98, True, 0x83), (True, 2, True, 0x00), (True, 51, False, 66), (True, 49, False, 67),
    (False, 0, False, 0), (False, 80, True, 0xE0), (True, 32, False, 47), (True, 28, False, 53),
    (True, 100, True, 0xE3), (True, 3, False, 3), (True, 7, False, 0),
]


def recognise_cases() -> list:
    def blob(cid: int, data: bytes) -> bytes:
        return cid.to_bytes(2, "little") + data
    cases = [
        (blob(0x0211, bytes.fromhex("302010cc") + b"\x00\x01"), "A1B2C3D4E5F6", -60),   # Bedside Main, mac4 exact
        (blob(0x0211, b"\x09" + bytes.fromhex("332010cc")), "", -70),                    # Porch, inside the data
        (blob(0x0211, bytes.fromhex("362010cc")), None, -80),                          # Odd One
        (blob(0x0211, bytes.fromhex("372010cc")), None, -50),                          # one past Odd One: Wi-Fi delta
        (blob(0x0211, bytes.fromhex("2f2010cc")), None, -50),                          # one before Bedside Main
        (blob(0x0211, bytes.fromhex("01020304")), "a1b2c3d4e5f6", -65),                # mesh name only (upper-cased)
        (blob(0x0211, bytes.fromhex("01020304")), "0F0E0D0C0B0A", -65),                # the Dorm's mesh name
        (blob(0x0211, bytes.fromhex("01020304")), "Somebody Else", -40),               # nobody's
        (b"", None, -90),                                                              # no manufacturer data
        (blob(0x004C, bytes.fromhex("665544332211")), None, -55),                     # Dorm Lamp in an Apple-ish blob
        (blob(0x4455, bytes.fromhex("332211")), None, -55),                           # spans the company id
        (blob(0x0211, bytes.fromhex("a0554433")), "0F0E0D0C0B0A", -66),              # Zoë’s Lamp
        (blob(0x0211, bytes.fromhex("a1554433")), None, -66),                         # Zoë’s Lamp + 1 ...
        (blob(0x0211, bytes.fromhex("9a554433")), None, -66),                         # ... and Desk Strip + 1
        (blob(0x0211, bytes.fromhex("312010")), None, -61),                            # too short to hold 4 bytes
    ]
    out = []
    for raw, name, rssi in cases:
        adv = FakeAdv({"blob": raw.hex(), "name": name, "rssi": rssi})
        for index, home in enumerate(HOMES):
            bulb = L.recognise(home, FakeDevice("dev"), adv)
            out.append({"home": index, "blob": hx(raw), "name": name, "rssi": rssi,
                        "out": None if bulb is None else {"light": bulb.light.name if bulb.light else None,
                                                          "mac4": hx(bulb.mac4) if bulb.mac4 else None,
                                                          "label": bulb.label, "advertised": bulb.advertised_name,
                                                          "blob": hx(bulb.blob)}})
    return out


def rank_cases() -> list:
    """find_bulbs' order: bulbs whose MAC is known first, then the strongest; equal ones keep the order heard."""
    lists = [
        [("a", -70, True), ("b", -60, True), ("c", -50, False), ("d", -60, True), ("e", -60, False)],
        [("a", -80, False), ("b", -80, False), ("c", -80, False)],
        [("x", -40, True)],
        [],
        [("p", -90, True), ("q", -30, False), ("r", -90, True), ("s", -91, True), ("t", -30, False)],
    ]
    out = []
    for bulbs in lists:
        made = [L.Bulb(FakeDevice(i), rssi, "", b"", LIGHTS[0] if known else None, b"\x01\x02\x03\x04" if known else None)
                for i, rssi, known in bulbs]
        ranked = sorted(made, key=lambda b: (b.mac4 is not None, b.rssi), reverse=True)
        out.append({"bulbs": [{"id": i, "rssi": r, "known": k} for i, r, k in bulbs],
                    "out": [b.device.address for b in ranked]})
    return out


def pick_cases() -> list:
    """_pick_mac4: which 4 MAC bytes decrypt the first reports, from the advertisement."""
    sk = L.session_key("A1B2C3D4E5F6", "made-up-key-1", bytes(range(1, 9)), bytes(range(0xA0, 0xA8)))
    true = bytes.fromhex("302010cc")

    def reports_for(mac4: bytes, count: int) -> list:
        client = FakeClient.__new__(FakeClient)
        client.sk, client.mac4, client.counter = sk, mac4, 0
        sent = []
        client.callback = lambda _c, raw: sent.append(bytes(raw))
        client.report([{"node": n, "online": True, "level": 10 * n % 100, "rgb": False, "color": n}
                       for n in range(11, 11 + 2 * count)])
        return sent

    cases = [
        (true, b"\x11\x02" + true + b"\x00", reports_for(true, 2)),        # the known one checks out
        (None, b"\x11\x02\x99" + true + b"\x00", reports_for(true, 3)),    # found inside the advert
        (bytes.fromhex("01020304"), b"\x11\x02" + true, reports_for(true, 1)),  # known is wrong; the advert's right
        (true, b"\x11\x02\x00", []),                                        # nothing to check: the known one
        (None, b"\x11\x02", []),                                            # nothing at all
        (true, b"\x11\x02" + bytes.fromhex("01020304"), reports_for(bytes.fromhex("0a0b0c0d"), 2)),  # nothing fits
        (None, b"\x11", reports_for(true, 1)),                              # advert too short to hold 4 bytes
    ]
    out = []
    for known, blob, raws in cases:
        link = L.MeshLink(HOMES[0], [])
        link.sk = sk
        link._raw = list(raws)
        bulb = L.Bulb(FakeDevice("x"), -50, "", blob, None, known)
        picked = link._pick_mac4(bulb)
        out.append({"sk": hx(sk), "known": hx(known) if known else None, "blob": hx(blob),
                    "raws": [hx(r) for r in raws], "out": hx(picked) if picked else None})
    return out


def select_cases() -> list:
    words = [[], ["all"], ["ALL"], ["all", "lamp"], ["lamp"], ["Desk Lamp"], ["desk", "lamp"], ["desk"], ["bedroom"],
             ["Bedroom"], ["office", "porch"], ["porch", "office", "porch"], ["dorm"], ["zoë’s"], ["ZOË’S LAMP"],
             ["nothing"], ["porch", "nothing"], [""], ["  porch  "], ["main"], ["bedside", "main"], ["Odd One"],
             ["corner"], ["Zoë’s Corner", "Dorm Room"], ["o"], ["desk", "nothing"], ["e"], ["dorm", "room"]]
    out = []
    for w in words:
        result, printed, _ = captured(lambda: L.select(HOMES, w))
        out.append({"words": w, "out": result if isinstance(result, dict) else [light_ref(h, l) for h, l in result]})
    return out


def capable_cases() -> list:
    sets = {"dimmable": L._DIMMABLE, "white": L._WHITE_TEMP, "rgb": L._RGB}
    whats = {"dimmable": "brightness", "white": "white temperature", "rgb": "color"}
    out = []
    for w in [[], ["porch"], ["office"], ["desk"], ["lamp"], ["porch", "mystery"], ["odd"], ["hall"], ["dorm"]]:
        for name, feature in sets.items():
            targets = L.select(HOMES, w)
            result, printed, _ = captured(lambda: L.capable(targets, feature, whats[name]))
            out.append({"words": w, "feature": name, "what": whats[name], "printed": printed,
                        "out": result if isinstance(result, dict) else [light_ref(h, l) for h, l in result]})
    return out


def change_cases() -> list:
    made = [("power", True), ("power", False), ("brightness", 0), ("brightness", 1), ("brightness", 30),
            ("brightness", 100), ("white", 0), ("white", 34), ("white", 100), ("color", (255, 0, 0)),
            ("color", (140, 0, 255)), ("color", (0, 0, 0)), ("color", (1, 2, 3))]
    out = []
    for kind, value in made:
        fn = {"power": L.power, "brightness": L.brightness, "white": L.white, "color": L.color}[kind]
        packets, wanted, label = fn(value)
        out.append({"kind": kind, "value": list(value) if isinstance(value, tuple) else value,
                    "packets": [[op, hx(params)] for op, params in packets(LIGHTS[0])], "label": label,
                    "wanted": [wanted(L.State(*s)) for s in SAMPLE_STATES]})
    return out


def percent_cases() -> list:
    texts = ["0", "100", "50", "101", "-1", "-0", "+5", " 7 ", "50%", "50%%", "%", "", "abc", "5.5", "1_0", "1__0",
             "_1", "1_", "٥", "５０", "007", "99999999999999999999999", "1e2", "0x10", "\t42\n", "4 2", "'", "a'b",
             "a\"b", "a'b\"c", "tab\there", "back\\slash", "nul\x00", "é", "​5", "5 ", " ", "😀",
             "\x7f", "\x85", "1" * 4301]
    out = []
    for t in texts:
        try:
            out.append({"text": t, "out": L._percent(t)})
        except Exception as exc:
            out.append({"text": t, "error": str(exc)})
    return out


def color_cases() -> list:
    texts = ["red", "RED", " Purple ", "pink", "#ff8800", "ff8800", "#FF8800", "##ff8800", "#ff880", "255,136,0",
             " 255 , 136 , 0 ", "256,0,0", "-1,0,0", "1,2", "1,2,3,4", "a,b,c", "", "chartreuse", "#gg0000",
             "１,２,３", "1_0,2,3", "+1,+2,+3", "0x10,0,0", "it's", "\"q\"", "١٢٣,0,0"]
    out = []
    for t in texts:
        try:
            out.append({"text": t, "out": list(L._color(t))})
        except Exception as exc:
            out.append({"text": t, "error": str(exc)})
    return out


def summarize_cases() -> list:
    by_name = {l.name: l for l in LIGHTS}
    sets = [
        [("Bedside Main", (True, 50, False, 20))],
        [("Bedside Main", (True, 0, False, 20))],
        [("Bedside Main", (False, 0, False, 0))],
        [("Bedside Main", None)],
        [("Bedside Main", (True, 50, False, 20)), ("Bedside Secondary", (True, 51, False, 21))],
        [("Bedside Main", (True, 50, False, 20)), ("Bedside Secondary", (True, 0, False, 21))],
        [("Bedside Main", (True, 0, False, 20)), ("Bedside Secondary", (True, 0, False, 21))],
        [("Bedside Main", (True, 50, True, 0xE0)), ("Bedside Secondary", (True, 60, True, 0xE3))],
        [("Bedside Main", (True, 50, True, 0xE0)), ("Bedside Secondary", (True, 60, True, 0x1C))],
        [("Bedside Main", (True, 50, True, 0xE0)), ("Bedside Secondary", (True, 60, False, 50))],
        [("Bedside Main", (True, 1, False, 0)), ("Bedside Secondary", (True, 2, False, 1)), ("Desk Lamp", (True, 2, False, 2))],
        [("Bedside Main", (True, 1, False, 0)), ("Bedside Secondary", (True, 2, False, 1)), ("Desk Lamp", (True, 3, False, 2)),
         ("Porch", (True, 4, False, 3))],
        [("Bedside Main", (True, 25, False, 0)), ("Porch", (False, 0, False, 0)), ("Hall Dimmer", None),
         ("Mystery", (True, 0, False, 0))],
        [("Bedside Main", (False, 0, False, 0)), ("Porch", (False, 0, False, 0)), ("Hall Dimmer", None)],
        [("Bedside Main", None), ("Porch", None)],
        [("Bedside Main", (True, 0, False, 0)), ("Porch", (False, 0, False, 0)), ("Hall Dimmer", None), ("Mystery", None)],
        [("Zoë’s Lamp", (True, 33, False, 33)), ("Dorm Lamp", (True, 67, False, 67))],
        [("Zoë’s Lamp", (True, 33, False, 33))],
        [("Dorm Lamp", (True, 45, True, 0x8F)), ("Desk Strip", None), ("Zoë’s Lamp", (False, 0, False, 0))],
        [("Dorm Lamp", (True, 45, True, 0x8F)), ("Desk Strip", (True, 46, True, 0x8F)), ("Zoë’s Lamp", (True, 47, True, 0x8F))],
    ]
    subjects = ["the lights at Maple House", "the Bedroom lights", "ébauche lights", "lights"]
    out = []
    for entries in sets:
        for subject in subjects[:2] if len(entries) > 1 else subjects[:1]:
            pairs = [(by_name[n], state_of(s)) for n, s in entries]
            out.append({"entries": [[n, s] for n, s in entries], "subject": subject,
                        "out": json.dumps(L.summarize(pairs, subject), ensure_ascii=False)})
    for subject in subjects[2:]:
        pairs = [(by_name["Porch"], state_of((True, 10, False, 0))), (by_name["Hall Dimmer"], state_of((True, 0, False, 0)))]
        out.append({"entries": [["Porch", (True, 10, False, 0)], ["Hall Dimmer", (True, 0, False, 0)]],
                    "subject": subject, "out": json.dumps(L.summarize(pairs, subject), ensure_ascii=False)})
    return out


def report_cases() -> list:
    """state_report on made-up looks: which homes were heard, and what each node said."""
    looks = [
        {},
        {0: {11: (True, 50, False, 20), 12: (True, 50, False, 22), 13: (True, 0, False, 0), 14: (False, 0, False, 0),
             15: (True, 80, False, 90), 16: (True, 10, True, 0xE0)}},
        {1: {21: (True, 45, True, 0x8F), 22: (True, 45, True, 0x8F), 23: (True, 100, False, 0)}},
        {0: {}, 1: {21: (False, 0, False, 0)}},
        {0: {n: (True, 0, False, 0) for n in range(11, 18)}, 1: {n: (True, 60, False, 50) for n in (21, 22, 23)}},
        {0: {11: (True, 50, True, 0x03)}, 1: {}},
    ]
    out = []
    for look in looks:
        seen = {HOMES[i]: {node: L.State(*s) for node, s in states.items()} for i, states in look.items()}
        out.append({"seen": {str(i): {str(n): s for n, s in states.items()} for i, states in look.items()},
                    "out": json.dumps(L.state_report(HOMES, seen), ensure_ascii=False)})
    return out


def load_cases() -> list:
    texts = [
        CONFIG_TEXT,
        json.dumps({"version": 1, "homes": []}),
        json.dumps({"version": 1, "homes": [{"name": "Empty", "mesh_name": "", "mesh_key": "k", "lights": []}]}),
        json.dumps({"version": 1, "homes": [{"name": "H", "mesh_name": "", "mesh_key": "k",
                                             "lights": [{"name": "L", "node": "7", "mac": "00000000000A"}]}]}),
        json.dumps({"version": 1, "homes": [{"name": "H", "mesh_name": "", "mesh_key": "k",
                                             "lights": [{"name": "L", "node": 7.9, "mac": "00000000000A", "type": 6}],
                                             "rooms": [{"name": "R", "nodes": ["7", 8]}]}]}),
        json.dumps({"version": 1}),
        json.dumps({"version": 1, "homes": [{"name": "H", "mesh_name": "", "lights": []}]}),
        json.dumps({"version": 1, "homes": [{"name": "H", "mesh_name": "", "mesh_key": "k",
                                             "lights": [{"name": "L", "mac": "00000000000A"}]}]}),
        json.dumps({"version": 1, "homes": [{"name": "H", "mesh_name": "", "mesh_key": "k",
                                             "lights": [{"name": "L", "node": 1, "mac": "00000000000A"}],
                                             "rooms": [{"nodes": [1]}]}]}),
    ]
    out = []
    for text in texts:
        result, _, _ = captured(lambda: homes_of(text))
        if isinstance(result, dict):
            out.append({"text": text, "error": result["error"].replace(str(L.CONFIG_PATH), "{path}")})
        else:
            out.append({"text": text, "out": [{"name": h.name, "mesh": h.mesh_name, "key": h.mesh_key,
                                               "lights": [[l.name, l.node, l.mac, l.type] for l in h.lights],
                                               "rooms": [[n, nodes] for n, nodes in h.rooms]} for h in result]})
    return out


def pure() -> dict:
    types_ = [None, 1, 5, 6, 12, 19, 30, 38, 47, 131, 137, 146, 157, 172, 250, 0, 2, 4, 168]
    return {
        "kinds": [{"type": t, "kind": L.Light("x", 1, "0", t).kind(),
                   "can": [L.Light("x", 1, "0", t).can(f) for f in (L._DIMMABLE, L._WHITE_TEMP, L._RGB)]}
                  for t in types_ + list(range(0, 256, 3))],
        "states": [{"state": list(s), "on": L.State(*s).on, "describe": L.State(*s).describe()} for s in SAMPLE_STATES]
                  + [{"state": [True, lv, rgb, c], "on": L.State(True, lv, rgb, c).on,
                      "describe": L.State(True, lv, rgb, c).describe()} for lv in (5,) for rgb in (True,) for c in range(256)],
        "warmth": [{"value": v, "out": L.warmth(v)} for v in range(0, 128)],
        "colorName": [{"packed": p, "out": L.color_name(p)} for p in range(256)],
        "names": [{"names": n, "out": L._names(n)} for n in (["a"], ["a", "b"], ["a", "b", "c"], ["Zoë’s Lamp", "Porch"])],
        "recognise": recognise_cases(),
        "rank": rank_cases(),
        "pick": pick_cases(),
        "select": select_cases(),
        "capable": capable_cases(),
        "changes": change_cases(),
        "sampleStates": [list(s) for s in SAMPLE_STATES],
        "percent": percent_cases(),
        "color": color_cases(),
        "summarize": summarize_cases(),
        "report": report_cases(),
        "load": load_cases(),
        "list": captured(lambda: L.list_lights(HOMES))[1],
    }


# ---------------------------------------------------------------------------
# Command lines through argparse
# ---------------------------------------------------------------------------

SUPPORTED = {"on", "off", "toggle", "brightness", "dim", "temp", "color", "status", "list"}


def argv_cases() -> list:
    lines = [
        ["on"], ["off"], ["toggle"], ["on", "Bedside"], ["off", "Krish’s Bedroom"], ["on", ""], ["on", "a", "b"],
        ["brightness", "30", "desk", "--quick"], ["brightness", "30", "--quick", "desk"], ["brightness", "--quick", "30", "desk"],
        ["on", "--quick", "a", "b"], ["on", "a", "--quick", "b"], ["brightness", "abc"], ["brightness"], ["brightness", "-5"],
        ["brightness", "101"], ["on", "-x"], ["temp", "50%", "a"], ["temp", "0"], ["temp"], ["color", "purple", "Brown"],
        ["color", "chartreuse", "a"], ["color"], ["color", "#ff8800"], ["color", "1,2,3", "a", "b"], ["on", "--q"],
        ["status", "--j"], ["status", "--json"], ["status"], ["list"], ["on", "--", "-v"], ["-v", "on", "a"],
        ["on", "-v", "a"], ["on", "--verb"], ["on", "--quick=1"], ["on", "--qu=1"], ["on", "--quick="], ["on", "-v=1"],
        ["brightness", "٥"], ["brightness", " 5 "], ["brightness", "1_0"], ["on", "-h"], ["on", "--help"], ["on", "-5"],
        ["on", "-vv"], ["on", "-vq"], ["on", "-vh"], ["on", "a", "--", "--quick"], ["on", "--", "a", "--", "b"],
        ["brightness", "--", "5"], ["brightness", "5", "--", "-desk"], ["status", "x"], ["status", "--json", "x", "y"],
        ["list", "--json"], ["on", "--=x"], ["on", "---x"], ["on", "- 5"], ["on", "-"], ["on", "-.5"], ["on", "-٣"],
        ["dim", "20", "desk"], ["dim", "x"], ["brightness", "0"], ["brightness", "50", "-v", "desk", "--quick"],
        ["brightness", "50", "desk", "-v", "lamp"], ["temp", "abc", "--quick"], ["temp", "--quick"], ["color", "red", "--q", "x"],
        ["on", "--quick", "--quick"], ["on", "a", "-q"], ["toggle", "--quick", "x"], ["status", "-v", "--json"],
        ["setup"], ["scan"], ["serve"], ["serve", "--idle", "60"], ["frobnicate"], [], ["--verbose", "off"], ["--v", "off"],
        ["-x", "on"], ["--", "on"], ["brightness", "abc", "-h"], ["brightness", "-h", "abc"], ["on", "a b", "-c d"],
        ["brightness", "5", "6", "7"], ["temp", "-0"], ["color", "-1,0,0"], ["on", "--json"], ["status", "--quick"],
        ["brightness", "50", "--json"],
    ]
    out = []
    for argv in lines:
        rest = list(argv)
        while rest and rest[0] in ("-v", "--v", "--ve", "--ver", "--verb", "--verbo", "--verbos", "--verbose"):
            rest = rest[1:]
        e, o = io.StringIO(), io.StringIO()
        with contextlib.redirect_stderr(e), contextlib.redirect_stdout(o):
            try:
                ns = L.build_parser().parse_args(argv)
                result = {"command": ns.command, "which": getattr(ns, "which", None) or [],
                          "quick": getattr(ns, "quick", False), "json": getattr(ns, "json", False)}
                for key in ("level", "value"):
                    if hasattr(ns, key):
                        result["number"] = getattr(ns, key)
                if hasattr(ns, "rgb"):
                    result["rgb"] = list(ns.rgb)
            except SystemExit as exc:
                result = {"code": exc.code, "err": e.getvalue(), "out": o.getvalue()}
        if not rest or rest[0] not in SUPPORTED or rest[0].startswith("-") or result.get("code") == 0:
            result = "needsMac"
        out.append({"argv": argv, "out": result})
    return out


# ---------------------------------------------------------------------------
# Whole command lines against the made-up radio
# ---------------------------------------------------------------------------

def adverts_for(homes: list[int], skip=(), extra=None) -> list:
    """Every bulb of the given homes advertising its MAC bytes, nearest first by a made-up signal."""
    adverts = []
    for index in homes:
        home = CONFIG["homes"][index]
        for at, light in enumerate(home["lights"]):
            if light["name"] in skip:
                continue
            mac4 = (int(light["mac"], 16) & 0xFFFFFFFF).to_bytes(4, "little")
            adverts.append({"id": f"{index}-{light['node']}", "mesh": index, "mac4": mac4.hex(),
                            "blob": (b"\x11\x02" + mac4 + b"\x00\x05").hex(), "name": home["mesh_name"] or None,
                            "rssi": -40 - 7 * at})
    return adverts + (extra or [])


def meshes(states: dict | None = None, **flags) -> list:
    """The two homes' meshes: every node online at 100% warm white unless `states` says otherwise."""
    out = []
    for index, home in enumerate(CONFIG["homes"]):
        nodes = []
        for light in home["lights"]:
            node = {"node": light["node"], "online": True, "level": 100, "rgb": False, "color": 0}
            node.update((states or {}).get(light["name"], {}))
            for flag, names in flags.items():
                if light["name"] in names:
                    node[flag] = True
            nodes.append(node)
        out.append({"name": home["mesh_name"], "key": home["mesh_key"], "nodes": nodes})
    return out


def runs() -> list:
    dorm_by_name = json.loads(CONFIG_TEXT)
    dorm_by_name["homes"][1]["mesh_name"] = ""
    plans = [
        ("all on, one home heard", ["on"], adverts_for([0]), meshes(), {}),
        ("all off", ["off"], adverts_for([0]), meshes(), {}),
        ("named light in both homes, one heard", ["on", "lamp"], adverts_for([0]), meshes(), {}),
        ("a room", ["off", "Bedroom"], adverts_for([0]), meshes(), {}),
        ("empty aim", ["off", ""], adverts_for([0]), meshes(), {}),
        ("brightness quick", ["brightness", "40", "Desk Lamp", "--quick"], adverts_for([0]), meshes(), {}),
        ("brightness, some can't", ["brightness", "30"], adverts_for([0]), meshes(), {}),
        ("brightness 0 is off", ["brightness", "0", "porch"], adverts_for([0]), meshes(), {}),
        ("dim alias", ["dim", "20", "office"], adverts_for([0]), meshes(), {}),
        ("temp, some can't", ["temp", "30"], adverts_for([0]), meshes(), {}),
        ("temp on on/off only", ["temp", "50", "porch"], adverts_for([0]), meshes(), {}),
        ("color with a deaf bulb", ["color", "purple", "bedroom"], adverts_for([0]), meshes(deaf=["Bedside Secondary"]), {}),
        ("color quick", ["color", "#ff8800", "bedroom", "--quick"], adverts_for([0]), meshes(), {}),
        ("an offline bulb", ["on", "bedside"], adverts_for([0]),
         meshes({"Bedside Secondary": {"online": False, "level": 0}}), {}),
        ("both homes heard", ["off", "lamp"], adverts_for([0, 1]), meshes(), {}),
        ("both homes, all", ["on"], adverts_for([0, 1]), meshes(), {}),
        ("toggle with one on", ["toggle", "bedroom"], adverts_for([0]),
         meshes({"Bedside Main": {"level": 0}, "Bedside Secondary": {"level": 60}}), {}),
        ("toggle with all off", ["toggle", "bedroom"], adverts_for([0]),
         meshes({"Bedside Main": {"level": 0}, "Bedside Secondary": {"level": 0}}), {}),
        ("status", ["status"], adverts_for([0]),
         meshes({"Bedside Main": {"rgb": True, "color": 0xE0, "level": 40}, "Porch": {"online": False, "level": 0}},
                silent=["Odd One"]), {}),
        ("status, both homes", ["status"], adverts_for([0, 1]), meshes(), {}),
        ("status --json", ["status", "--json"], adverts_for([1]),
         meshes({"Dorm Lamp": {"rgb": True, "color": 0x8F, "level": 45}}, silent=["Desk Strip"]), {}),
        ("status --json, both", ["status", "--json"], adverts_for([0, 1]), meshes({"Porch": {"level": 0}}), {}),
        ("status --json, nothing heard", ["status", "--json"], [], meshes(), {"scanTimeout": 3.0, "retry": True}),
        ("on, nothing heard", ["on", "dorm"], [], meshes(), {"scanTimeout": 3.0, "retry": True}),
        ("off, other bulbs heard", ["off"], [{"id": "stranger", "mesh": 0, "mac4": "01020304", "blob": "1102ffffffff",
                                              "name": "NOTOURS", "rssi": -30}], meshes(), {"scanTimeout": 3.0, "retry": True}),
        ("login refused", ["on"], [dict(a, login="refuse") for a in adverts_for([0])], meshes(), {}),
        ("first two bulbs fail", ["off", "porch"],
         [dict(a, connect="fail:radio said no") if i == 0 else dict(a, login="garbage") if i == 1 else a
          for i, a in enumerate(adverts_for([0]))], meshes(), {}),
        ("three bulbs fail", ["off", "porch"],
         [dict(a, connect="timeout") if i == 0 else dict(a, connect="fail:radio said no") if i == 1
          else dict(a, login="garbage") for i, a in enumerate(adverts_for([0]))], meshes(), {}),
        ("no descriptor to subscribe", ["on", "desk lamp"], [dict(a, noCCCD=True) for a in adverts_for([0])], meshes(), {}),
        ("by mesh name only", ["on", "dorm"],
         [{"id": "dorm-x", "mesh": 1, "mac4": "66554433", "blob": "11020099665544330000", "name": "0F0E0D0C0B0A",
           "rssi": -50}], meshes(), {"config": json.dumps(dorm_by_name, ensure_ascii=False)}),
        ("Wi-Fi MAC one off", ["on", "zoë"],
         [{"id": "z", "mesh": 1, "mac4": "a1554433", "blob": "1102a1554433", "name": None, "rssi": -50}], meshes(), {}),
        ("no such light", ["on", "garage"], adverts_for([0]), meshes(), {}),
        ("list", ["list"], [], meshes(), {}),
        ("bluetooth off", ["on"], adverts_for([0]), meshes(), {"radio": "off"}),
        ("a silent bulb", ["on", "office"], adverts_for([0]), meshes(silent=["Hall Dimmer"]), {}),
    ]
    out = []
    for title, argv, adverts, mesh_list, extra in plans:
        WORLD.clear()
        WORLD.update({"adverts": adverts, "meshes": json.loads(json.dumps(mesh_list)), "radio": extra.get("radio", "on")})
        config_text = extra.get("config", CONFIG_TEXT)
        path = SCRATCH / "config.json"
        path.write_text(config_text)
        L.CONFIG_PATH = path
        L.SCAN_TIMEOUT = extra.get("scanTimeout", 8.0)
        o, e = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(o), contextlib.redirect_stderr(e):
            code = L.main(argv)
        L.SCAN_TIMEOUT = 8.0
        out.append({"title": title, "argv": argv, "config": config_text, "adverts": adverts, "meshes": mesh_list,
                    "radio": extra.get("radio", "on"), "scanTimeout": extra.get("scanTimeout", 8.0),
                    "out": {"code": code, "out": o.getvalue(), "err": e.getvalue(), "retry": extra.get("retry", False)}})
    return out


def main() -> None:
    vectors = {"source": "lights.py", "crypto": crypto(), "config": CONFIG_TEXT, "pure": pure(), "argv": argv_cases(),
               "runs": runs()}
    json.dump(vectors, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
